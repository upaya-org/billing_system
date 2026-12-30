import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Every environment variable the backend reads, in one place, validated once at start-up.
 * A missing or malformed value stops the process instead of failing later on a request.
 *
 * Values come from the process environment first (Docker, systemd, the shell), then from the
 * file ENV_FILE names, else `.env` in the current folder. A value already in the environment is
 * never replaced by the file, so `node dist/src/<anything>.js` works with or without a `.env`.
 */
const envFile = resolve(process.env.ENV_FILE ?? '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
else if (process.env.ENV_FILE) throw new Error(`ENV_FILE ${envFile} does not exist`);
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3010),
    TENANT_ID: z.uuid(),
    DATABASE_URL: z.string().min(1),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
    // Development tokens only (scripts, e2e): HS256 signed with AUTH_DEV_SHARED_SECRET, never in production.
    AUTH_ISSUER: z.string().min(1).default('http://localhost/dev-issuer'),
    AUTH_AUDIENCE: z.string().min(1).default('cfp-api'),
    AUTH_DEV_SHARED_SECRET: z.string().min(32).optional(),
    AUTH_DISABLED: z.enum(['true', 'false']).default('false'),
    /** Public URL the browser reaches the API (/auth, /bff) on, e.g. https://books.example.com. */
    PUBLIC_ORIGIN: z.url().optional(),
    /**
     * Origin of the web app when it is served from another host than the API, e.g. https://qa-ubs.upaya.com.np.
     * Enables CORS (with credentials) for that origin only, and sign-in returns the browser there.
     * Both hosts must share a registrable domain, so the SameSite=Lax session cookie is sent.
     */
    WEB_ORIGIN: z.url().optional(),
    /** 32+ random characters: derives CSRF tokens. With PUBLIC_ORIGIN, turns on browser sign-in. */
    SESSION_SECRET: z.string().min(32).optional(),
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(24).default(12),
    /** Email (2FA codes, invites, password resets): ses sends through AWS SES v2; log prints to the API log. */
    MAIL_TRANSPORT: z.enum(['ses', 'log']).default('log'),
    MAIL_FROM: z.string().min(3).max(200).optional(), // e.g. "Upaya Billing <no-reply@example.com>", a verified SES identity
    AWS_REGION: z.string().min(1).optional(),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.AUTH_DEV_SHARED_SECRET), {
    message: 'AUTH_DEV_SHARED_SECRET must not be set in production',
    path: ['AUTH_DEV_SHARED_SECRET'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.AUTH_DISABLED === 'true'), {
    message: 'AUTH_DISABLED must not be true in production',
    path: ['AUTH_DISABLED'],
  })
  .refine((env) => !env.SESSION_SECRET || env.PUBLIC_ORIGIN, {
    message: 'SESSION_SECRET needs PUBLIC_ORIGIN',
    path: ['PUBLIC_ORIGIN'],
  })
  .refine((env) => env.MAIL_TRANSPORT !== 'ses' || (env.MAIL_FROM && env.AWS_REGION), {
    message: 'MAIL_TRANSPORT=ses needs MAIL_FROM and AWS_REGION',
    path: ['MAIL_TRANSPORT'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.SESSION_SECRET && env.MAIL_TRANSPORT !== 'ses'), {
    message: 'production sign-in sends email: set MAIL_TRANSPORT=ses',
    path: ['MAIL_TRANSPORT'],
  })
  .refine((env) => !env.WEB_ORIGIN || new URL(env.WEB_ORIGIN).origin === env.WEB_ORIGIN.replace(/\/$/, ''), {
    message: 'WEB_ORIGIN must be an origin only, such as https://app.example.com',
    path: ['WEB_ORIGIN'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.WEB_ORIGIN && !env.WEB_ORIGIN.startsWith('https://')), {
    message: 'WEB_ORIGIN must be https in production',
    path: ['WEB_ORIGIN'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.PUBLIC_ORIGIN && !env.PUBLIC_ORIGIN.startsWith('https://')), {
    message: 'PUBLIC_ORIGIN must be https in production',
    path: ['PUBLIC_ORIGIN'],
  });

export type AppConfig = {
  env: 'development' | 'test' | 'production';
  port: number;
  tenantId: string;
  database: { url: string; poolMax: number };
  auth: { issuer: string; audience: string; devSharedSecret?: string; disabled: boolean };
  mail: { transport: 'ses' | 'log'; from: string; region?: string };
  /** Cross-origin web app allowed by CORS; unset when the web app and API share one origin. */
  webOrigin?: string;
  /** Present when browser sessions are configured. */
  bff?: {
    publicOrigin: string;
    /** The web app: WEB_ORIGIN, else PUBLIC_ORIGIN. Email links point here. */
    webOrigin: string;
    sessionSecret: string;
    idleMinutes: number;
    absoluteHours: number;
    /** Secure cookies with the __Host- prefix; off only for plain-http local development. */
    secureCookies: boolean;
  };
  worker: { concurrency: number };
};

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const env = EnvSchema.parse(source);
  return {
    env: env.NODE_ENV,
    port: env.PORT,
    tenantId: env.TENANT_ID,
    database: { url: env.DATABASE_URL, poolMax: env.DATABASE_POOL_MAX },
    auth: {
      issuer: env.AUTH_ISSUER,
      audience: env.AUTH_AUDIENCE,
      devSharedSecret: env.AUTH_DEV_SHARED_SECRET,
      disabled: env.AUTH_DISABLED === 'true' && env.NODE_ENV !== 'production',
    },
    mail: { transport: env.MAIL_TRANSPORT, from: env.MAIL_FROM ?? 'Upaya Billing <no-reply@localhost>', region: env.AWS_REGION },
    webOrigin: env.WEB_ORIGIN?.replace(/\/$/, ''),
    bff:
      env.PUBLIC_ORIGIN && env.SESSION_SECRET
        ? {
            publicOrigin: env.PUBLIC_ORIGIN.replace(/\/$/, ''),
            webOrigin: (env.WEB_ORIGIN ?? env.PUBLIC_ORIGIN).replace(/\/$/, ''),
            sessionSecret: env.SESSION_SECRET,
            idleMinutes: env.SESSION_IDLE_MINUTES,
            absoluteHours: env.SESSION_ABSOLUTE_HOURS,
            secureCookies: env.PUBLIC_ORIGIN.startsWith('https://'),
          }
        : undefined,
    worker: { concurrency: env.WORKER_CONCURRENCY },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

/** Schema owner login, for `npm run migrate` only (the API and worker never get it). */
export function migrationDatabaseUrl(): string {
  return z.string({ error: 'MIGRATION_DATABASE_URL is not set' }).min(1).parse(process.env.MIGRATION_DATABASE_URL);
}

/** users:create-admin only: sets this password directly instead of emailing a link (test servers). */
export function adminPassword(): string | undefined {
  return process.env.ADMIN_PASSWORD || undefined;
}
