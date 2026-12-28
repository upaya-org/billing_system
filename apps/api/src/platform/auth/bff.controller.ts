import { Controller, Get, HttpCode, Inject, Logger, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_CONFIG, AppConfig } from '../../config';
import { AppError } from '../http/errors';
import { cookieName, readCookie, safeEqual, serializeCookie, sign, unsign } from './cookies';
import { LoginState, OidcClient } from './oidc';
import { Public } from './permissions';
import { PrincipalDirectory } from './principals';
import { SessionStore } from './sessions';
import { TokenVerifier } from './token-verifier';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same-origin paths only: "/vouchers?x=1", never "//evil.example" or "https://...". */
export function safeReturnTo(value: unknown): string {
  return typeof value === 'string' && /^\/(?![/\\])[\x21-\x7e]{0,500}$/.test(value) ? value : '/';
}

/**
 * Backend-for-frontend (security 2.3). The browser never sees a token: it signs in
 * through /bff/login, the API completes the code flow at /bff/callback and keeps a
 * server-side session; the SPA then reads /bff/session for the user, permissions and
 * the CSRF token it must send on writes.
 *
 * These routes are @Public because they establish or end the session themselves.
 */
@Controller('bff')
export class BffController {
  private readonly logger = new Logger(BffController.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly oidc: OidcClient,
    private readonly sessions: SessionStore,
    private readonly tokens: TokenVerifier,
    private readonly principals: PrincipalDirectory,
  ) {}

  @Get('login')
  @Public()
  async login(@Query('returnTo') returnTo: unknown, @Res() reply: FastifyReply) {
    const login = this.oidc.newLogin(safeReturnTo(returnTo));
    const url = await this.oidc.authorizationUrl(login);
    reply
      .header('set-cookie', serializeCookie(this.loginCookie, sign(this.secret, 'login', login), { secure: this.secure, maxAgeSeconds: 600 }))
      .header('cache-control', 'no-store')
      .redirect(url, 302);
  }

  @Get('callback')
  @Public()
  async callback(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>, @Res() reply: FastifyReply) {
    const login = unsign<LoginState>(this.secret, 'login', readCookie(request.headers.cookie, this.loginCookie));
    const clearLogin = serializeCookie(this.loginCookie, '', { secure: this.secure, maxAgeSeconds: 0 });
    const failed = `${this.config.bff!.webOrigin}/login?error=signin_failed`;
    if (typeof query.error === 'string' || !login || login.exp < Date.now() || typeof query.state !== 'string' || !safeEqual(query.state, login.state)) {
      reply.header('set-cookie', clearLogin).header('cache-control', 'no-store').redirect(failed, 302);
      return;
    }
    let session: { id: string; maxAgeSeconds: number };
    try {
      if (typeof query.code !== 'string' || query.code.length > 4096) throw new AppError(400, 'VALIDATION_FAILED', 'the sign-in response has no code');

      const { accessToken, idToken } = await this.oidc.exchange(query.code, login.verifier);
      const id = await this.tokens.verify(idToken, this.config.bff!.clientId);
      if (id.nonce !== login.nonce) throw new AppError(401, 'UNAUTHENTICATED', 'the sign-in response does not match this browser');
      const access = await this.tokens.verify(accessToken);
      if (access.sub !== id.sub || !access.sub || !UUID.test(access.sub)) throw new AppError(401, 'UNAUTHENTICATED', 'the token has no valid subject');
      if (access.tenant_id !== undefined && access.tenant_id !== this.config.tenantId) {
        throw new AppError(401, 'UNAUTHENTICATED', 'the token was issued for another tenant');
      }

      const principalId = access.sub.toLowerCase();
      const displayName = this.tokens.displayName(id);
      await this.principals.ensure(this.config.tenantId, principalId, displayName, 'User', id.email);
      session = await this.sessions.create({
        principalId,
        displayName,
        permissions: this.tokens.permissionsFrom(access),
        ip: request.ip,
        userAgent: request.headers['user-agent'],
      });
    } catch (error) {
      // Back to the app's sign-in page with a plain message, not a JSON page on the API host.
      this.logger.warn(`sign-in failed: ${(error as Error).message}`);
      reply.header('set-cookie', clearLogin).header('cache-control', 'no-store').redirect(failed, 302);
      return;
    }
    reply
      .header('set-cookie', [
        clearLogin,
        serializeCookie(this.sessions.cookie, session.id, { secure: this.secure, maxAgeSeconds: session.maxAgeSeconds }),
      ])
      .header('cache-control', 'no-store')
      .redirect(`${this.config.bff!.webOrigin}${login.returnTo}`, 302);
  }

  @Get('session')
  @Public()
  async session(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    if (!this.sessions.enabled) throw new AppError(401, 'UNAUTHENTICATED', 'browser sign-in is not configured');
    const s = await this.sessions.resolve(readCookie(request.headers.cookie, this.sessions.cookie));
    if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'not signed in');
    return {
      user: { id: s.principalId, name: s.displayName },
      permissions: [...s.permissions].sort(),
      csrfToken: s.csrfToken,
      expiresAt: s.absoluteExpiresAt.toISOString(),
      idleExpiresAt: s.idleExpiresAt.toISOString(),
    };
  }

  /**
   * Ends the app session whether or not one existed, and returns where to send the browser to end
   * the Keycloak session too (logoutUrl, null when not available). Needs the CSRF token, so
   * another site cannot sign a user out.
   */
  @Post('logout')
  @Public()
  @HttpCode(200)
  async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const id = readCookie(request.headers.cookie, this.sessions.cookie);
    if (id && this.sessions.enabled) {
      const csrf = request.headers['x-csrf-token'];
      if (typeof csrf !== 'string' || !safeEqual(csrf, this.sessions.csrfToken(id))) {
        throw new AppError(403, 'CSRF_TOKEN_INVALID', 'the X-CSRF-Token header is missing or wrong');
      }
      await this.sessions.revoke(id);
    }
    reply.header('set-cookie', serializeCookie(this.sessions.cookie, '', { secure: this.secure, maxAgeSeconds: 0 }));
    // Keycloak unreachable must not block the app sign-out, which already happened.
    const logoutUrl = this.config.bff ? await this.oidc.logoutUrl().catch(() => null) : null;
    return { logoutUrl };
  }

  private get secret() {
    if (!this.config.bff) throw new AppError(404, 'NOT_FOUND', 'browser sign-in is not configured');
    return this.config.bff.sessionSecret;
  }

  private get secure() {
    return this.config.bff?.secureCookies ?? true;
  }

  private get loginCookie() {
    return cookieName('cfp_login', this.secure);
  }
}
