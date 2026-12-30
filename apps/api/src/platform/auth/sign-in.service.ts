import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../config';
import { audit } from '../audit/audit';
import { systemContext } from '../context';
import { DatabaseService, Tx } from '../database/database.service';
import { AppError } from '../http/errors';
import { Mailer } from '../mail/mailer';
import { hashPassword, passwordProblem, verifyPassword } from './passwords';
import { SessionStore } from './sessions';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const MFA_MINUTES = 10;
const MFA_TRIES = 5;
const LINK_HOURS = { Invite: 48, Reset: 1 } as const;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type LinkPurpose = keyof typeof LINK_HOURS;
type Client = { ip?: string; userAgent?: string };
export type SignInResult =
  | { status: 'signedIn'; session: { id: string; maxAgeSeconds: number } }
  | { status: 'mfaRequired'; challenge: string; sentTo: string };

const bad = () => new AppError(401, 'INVALID_CREDENTIALS', 'wrong email or password; after 5 wrong tries the account is locked for 15 minutes');
const sha256 = (value: string) => createHash('sha256').update(value).digest();
const token = () => randomBytes(32).toString('base64url');

/** "a***@example.com": enough to recognise the mailbox, not to harvest it. */
export function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}***@${domain}`;
}

/**
 * Sign-in without an identity provider (QA plan item 4). Passwords are scrypt hashes in
 * iam.credential; email 2FA codes, invite and reset links are random values kept in
 * iam.auth_token as sha256 only, single use and short-lived. 2FA applies when the company
 * switch (cfg.company.mfa_email) is on or the user's credential requires it.
 *
 * ponytail: lockout is per account only; add a per-IP limit at the proxy if password spraying shows up.
 */
@Injectable()
export class SignInService {
  private readonly logger = new Logger(SignInService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly database: DatabaseService,
    private readonly sessions: SessionStore,
    private readonly mailer: Mailer,
  ) {}

  async login(email: string, password: string, client: Client): Promise<SignInResult> {
    const mail = await this.database.tx(this.ctx('signin:password'), async (trx) => {
      const { rows } = await sql<{
        id: string; display_name: string; email: string; password_hash: string | null; failed_count: number;
        locked: boolean; mfa: boolean;
      }>`
        SELECT p.id, p.display_name, p.email, c.password_hash, c.failed_count,
               coalesce(c.locked_until > now(), false) AS locked,
               (coalesce(c.mfa_required, false) OR co.mfa_email) AS mfa
          FROM iam.principal p
          JOIN cfg.company co ON co.tenant_id = p.tenant_id
          LEFT JOIN iam.credential c ON (c.tenant_id, c.principal_id) = (p.tenant_id, p.id)
         WHERE p.kind = 'User' AND p.active AND lower(p.email) = lower(${email})
         FOR UPDATE OF p`.execute(trx);
      const u = rows[0];
      const ok = await verifyPassword(password, u?.password_hash ?? null);
      if (!u || u.locked) throw bad();
      if (!ok) {
        const lock = u.failed_count + 1 >= MAX_FAILURES;
        await sql`UPDATE iam.credential
                     SET failed_count = ${lock ? 0 : u.failed_count + 1},
                         locked_until = ${lock ? sql`now() + make_interval(mins => ${LOCK_MINUTES})` : sql`locked_until`}
                   WHERE principal_id = ${u.id}::uuid`.execute(trx);
        if (lock) await audit(trx, 'Entry', 'signin.locked', 'principal', u.id, null, { failures: MAX_FAILURES });
        return { failed: true as const };
      }
      await sql`UPDATE iam.credential SET failed_count = 0, locked_until = NULL WHERE principal_id = ${u.id}::uuid AND failed_count > 0`.execute(trx);
      if (!u.mfa) return { user: u };
      const challenge = token();
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await sql`INSERT INTO iam.auth_token (id_hash, tenant_id, principal_id, purpose, code_hash, expires_at)
                VALUES (${sha256(challenge)}, ${this.config.tenantId}::uuid, ${u.id}::uuid, 'Mfa', ${sha256(code)},
                        now() + make_interval(mins => ${MFA_MINUTES}))`.execute(trx);
      return { user: u, challenge, code };
    });
    // The failure counter is committed before the error goes back.
    if ('failed' in mail) throw bad();
    if (!('challenge' in mail) || !mail.challenge) return { status: 'signedIn', session: await this.open(mail.user.id, mail.user.display_name, client, false) };
    await this.mailer.send({
      to: mail.user.email,
      subject: `Your Upaya sign-in code: ${mail.code}`,
      text: `Your sign-in code is ${mail.code}.\n\nIt works once, for ${MFA_MINUTES} minutes. If you did not try to sign in, change your password and tell your administrator.`,
    });
    return { status: 'mfaRequired', challenge: mail.challenge, sentTo: maskEmail(mail.user.email) };
  }

  async verifyCode(challenge: string, code: string, client: Client) {
    if (!TOKEN.test(challenge) || !/^[0-9]{6}$/.test(code)) throw new AppError(401, 'INVALID_CODE', 'the code is wrong or has expired; sign in again for a new one');
    const result = await this.database.tx(this.ctx('signin:mfa'), async (trx) => {
      const { rows } = await sql<{ principal_id: string; code_hash: Buffer; attempts: number; display_name: string }>`
        SELECT t.principal_id, t.code_hash, t.attempts, p.display_name
          FROM iam.auth_token t JOIN iam.principal p ON (p.tenant_id, p.id) = (t.tenant_id, t.principal_id) AND p.active
         WHERE t.id_hash = ${sha256(challenge)} AND t.purpose = 'Mfa' AND t.used_at IS NULL AND t.expires_at > now()
           AND t.attempts < ${MFA_TRIES}
         FOR UPDATE OF t`.execute(trx);
      const t = rows[0];
      if (!t) return null;
      if (!timingSafeEqual(t.code_hash, sha256(code))) {
        await sql`UPDATE iam.auth_token SET attempts = attempts + 1 WHERE id_hash = ${sha256(challenge)}`.execute(trx);
        return null;
      }
      await sql`UPDATE iam.auth_token SET used_at = now() WHERE id_hash = ${sha256(challenge)}`.execute(trx);
      return t;
    });
    if (!result) throw new AppError(401, 'INVALID_CODE', 'the code is wrong or has expired; sign in again for a new one');
    return this.open(result.principal_id, result.display_name, client, true);
  }

  /**
   * Always succeeds, and the email goes out after the answer, so neither the answer nor its timing
   * tells whether the email has an account. At most one reset email a minute per account.
   */
  async forgot(email: string): Promise<void> {
    const found = await this.database.tx(this.ctx('signin:forgot'), async (trx) => {
      const { rows } = await sql<{ id: string; email: string; display_name: string; recent: boolean }>`
        SELECT p.id, p.email, p.display_name,
               EXISTS (SELECT 1 FROM iam.auth_token t WHERE t.principal_id = p.id AND t.purpose = 'Reset'
                          AND t.created_at > now() - interval '1 minute') AS recent
          FROM iam.principal p WHERE p.kind = 'User' AND p.active AND lower(p.email) = lower(${email})`.execute(trx);
      const u = rows[0];
      return u && !u.recent ? { ...u, link: await this.createLink(trx, u.id, 'Reset') } : null;
    });
    if (found) {
      void this.sendLink(found.email, found.display_name, 'Reset', found.link).catch((e: unknown) =>
        this.logger.error(`reset email to ${maskEmail(found.email)} failed: ${(e as Error).message}`),
      );
    }
  }

  /** Tells the old address that the sign-in email changed, so a takeover by an admin does not go unseen. */
  async sendEmailChanged(oldEmail: string, name: string, newEmail: string): Promise<void> {
    await this.mailer.send({
      to: oldEmail,
      subject: 'Your Upaya Billing sign-in email was changed',
      text: `Hello ${name},\n\nAn administrator changed the email you sign in with to ${maskEmail(newEmail)}. If you did not ask for this, tell your administrator or manager now.`,
    });
  }

  /** An invite or reset link sets the password; it then works no more, nor do other open links. Sessions end. */
  async setPassword(link: string, password: string): Promise<void> {
    if (!TOKEN.test(link)) throw linkInvalid();
    await this.database.tx(this.ctx('signin:set-password'), async (trx) => {
      const { rows } = await sql<{ principal_id: string; email: string }>`
        SELECT t.principal_id, p.email
          FROM iam.auth_token t JOIN iam.principal p ON (p.tenant_id, p.id) = (t.tenant_id, t.principal_id) AND p.active
         WHERE t.id_hash = ${sha256(link)} AND t.purpose IN ('Invite','Reset') AND t.used_at IS NULL AND t.expires_at > now()
         FOR UPDATE OF t`.execute(trx);
      const t = rows[0];
      if (!t) throw linkInvalid();
      const problem = passwordProblem(password, t.email);
      if (problem) throw new AppError(400, 'VALIDATION_FAILED', problem, [{ path: 'password', message: problem }]);
      const hash = await hashPassword(password);
      await sql`INSERT INTO iam.credential (tenant_id, principal_id, password_hash, password_set_at, created_by)
                VALUES (${this.config.tenantId}::uuid, ${t.principal_id}::uuid, ${hash}, now(), ${t.principal_id}::uuid)
                ON CONFLICT (tenant_id, principal_id) DO UPDATE
                  SET password_hash = EXCLUDED.password_hash, password_set_at = now(), failed_count = 0, locked_until = NULL,
                      updated_by = EXCLUDED.created_by`.execute(trx);
      await sql`UPDATE iam.auth_token SET used_at = now()
                 WHERE principal_id = ${t.principal_id}::uuid AND purpose IN ('Invite','Reset') AND used_at IS NULL`.execute(trx);
      await SessionStore.revokeAll(trx, t.principal_id);
      await audit(trx, 'Entry', 'password.set', 'principal', t.principal_id, null, null);
    });
  }

  /** A new invite link for a user (Users screen, create-admin script). Inside the caller's transaction; send after commit. */
  async createLink(trx: Tx, principalId: string, purpose: LinkPurpose): Promise<string> {
    const link = token();
    await sql`INSERT INTO iam.auth_token (id_hash, tenant_id, principal_id, purpose, expires_at)
              VALUES (${sha256(link)}, ${this.config.tenantId}::uuid, ${principalId}::uuid, ${purpose},
                      now() + make_interval(hours => ${LINK_HOURS[purpose]}))`.execute(trx);
    return link;
  }

  linkUrl(link: string): string {
    return `${this.config.bff?.webOrigin ?? 'http://localhost:5173'}/set-password?token=${link}`;
  }

  async sendLink(email: string, name: string, purpose: LinkPurpose, link: string): Promise<void> {
    const url = this.linkUrl(link);
    await this.mailer.send(
      purpose === 'Invite'
        ? {
            to: email,
            subject: 'You have been invited to Upaya Billing',
            text: `Hello ${name},\n\nAn account has been created for you. Set your password here:\n${url}\n\nThe link works once, for ${LINK_HOURS.Invite} hours.`,
          }
        : {
            to: email,
            subject: 'Reset your Upaya Billing password',
            text: `Hello ${name},\n\nSet a new password here:\n${url}\n\nThe link works once, for ${LINK_HOURS.Reset} hour. If you did not ask for it, ignore this email.`,
          },
    );
  }

  private open(principalId: string, displayName: string, client: Client, mfa: boolean) {
    return this.sessions.create({ principalId, displayName, mfa, ...client });
  }

  private ctx(what: string) {
    return systemContext(this.config.tenantId, what);
  }
}

function linkInvalid() {
  return new AppError(400, 'LINK_INVALID', 'this link has expired or was already used; ask for a new one');
}
