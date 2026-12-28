import { z } from 'zod';

/**
 * Environment configuration, validated once at start-up. A missing or malformed
 * value stops the process instead of failing later on a request.
 */
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3010),
    TENANT_ID: z.uuid(),
    DATABASE_URL: z.string().min(1),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
    AUTH_ISSUER: z.url(),
    AUTH_AUDIENCE: z.string().min(1),
    AUTH_JWKS_URI: z.url().optional(),
    AUTH_DEV_SHARED_SECRET: z.string().min(32).optional(),
    AUTH_DISABLED: z.enum(['true', 'false']).default('false'),
    // Backend-for-frontend (security 2.3): the API is a confidential OIDC client of the realm.
    // Leave AUTH_CLIENT_ID unset to run without browser sessions (bearer tokens only).
    AUTH_CLIENT_ID: z.string().min(1).optional(),
    AUTH_CLIENT_SECRET: z.string().min(16).optional(),
    /** Public URL the browser reaches /bff on, e.g. https://books.example.com. The callback is <url>/bff/callback. */
    PUBLIC_ORIGIN: z.url().optional(),
    /**
     * Origin of the web app when it is served from another host than the API, e.g. https://qa-ubs.upaya.com.np.
     * Enables CORS (with credentials) for that origin only, and sign-in returns the browser there.
     * Both hosts must share a registrable domain, so the SameSite=Lax session cookie is sent.
     */
    WEB_ORIGIN: z.url().optional(),
    /** 32+ random characters: signs the login cookie, derives CSRF tokens, encrypts stored tokens. */
    SESSION_SECRET: z.string().min(32).optional(),
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(24).default(12),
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
  .refine((env) => !env.AUTH_CLIENT_ID || (env.AUTH_CLIENT_SECRET && env.PUBLIC_ORIGIN && env.SESSION_SECRET), {
    message: 'AUTH_CLIENT_ID needs AUTH_CLIENT_SECRET, PUBLIC_ORIGIN and SESSION_SECRET',
    path: ['AUTH_CLIENT_ID'],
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
  auth: { issuer: string; audience: string; jwksUri: string; devSharedSecret?: string; disabled: boolean };
  /** Cross-origin web app allowed by CORS; unset when the web app and API share one origin. */
  webOrigin?: string;
  /** Present when browser sessions are configured. */
  bff?: {
    clientId: string;
    clientSecret: string;
    publicOrigin: string;
    redirectUri: string;
    /** Where the browser goes after sign-in: WEB_ORIGIN, else PUBLIC_ORIGIN. */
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
      // Keycloak publishes its keys here.
      jwksUri: env.AUTH_JWKS_URI ?? `${env.AUTH_ISSUER.replace(/\/$/, '')}/protocol/openid-connect/certs`,
      devSharedSecret: env.AUTH_DEV_SHARED_SECRET,
      disabled: env.AUTH_DISABLED === 'true' && env.NODE_ENV !== 'production',
    },
    webOrigin: env.WEB_ORIGIN?.replace(/\/$/, ''),
    bff:
      env.AUTH_CLIENT_ID && env.AUTH_CLIENT_SECRET && env.PUBLIC_ORIGIN && env.SESSION_SECRET
        ? {
            clientId: env.AUTH_CLIENT_ID,
            clientSecret: env.AUTH_CLIENT_SECRET,
            publicOrigin: env.PUBLIC_ORIGIN.replace(/\/$/, ''),
            redirectUri: `${env.PUBLIC_ORIGIN.replace(/\/$/, '')}/bff/callback`,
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
