import { z } from 'zod';

/**
 * Environment configuration, validated once at start-up. A missing or malformed
 * value stops the process instead of failing later on a request.
 */
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TENANT_ID: z.uuid(),
    DATABASE_URL: z.string().min(1),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
    AUTH_ISSUER: z.url(),
    AUTH_AUDIENCE: z.string().min(1),
    AUTH_JWKS_URI: z.url().optional(),
    AUTH_DEV_SHARED_SECRET: z.string().min(32).optional(),
    AUTH_DISABLED: z.enum(['true', 'false']).default('false'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.AUTH_DEV_SHARED_SECRET), {
    message: 'AUTH_DEV_SHARED_SECRET must not be set in production',
    path: ['AUTH_DEV_SHARED_SECRET'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.AUTH_DISABLED === 'true'), {
    message: 'AUTH_DISABLED must not be true in production',
    path: ['AUTH_DISABLED'],
  });

export type AppConfig = {
  env: 'development' | 'test' | 'production';
  port: number;
  tenantId: string;
  database: { url: string; poolMax: number };
  auth: { issuer: string; audience: string; jwksUri: string; devSharedSecret?: string; disabled: boolean };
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
    worker: { concurrency: env.WORKER_CONCURRENCY },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
