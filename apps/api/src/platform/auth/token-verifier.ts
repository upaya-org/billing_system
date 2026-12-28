import { Inject, Injectable, Logger } from '@nestjs/common';
import { createRemoteJWKSet, JWTPayload, jwtVerify } from 'jose';
import { APP_CONFIG, AppConfig } from '../../config';
import { AppError } from '../http/errors';

export const PERMISSION_NAME = /^[a-z_]+(\.[a-z_]+){2}$/;

export interface KeycloakClaims extends JWTPayload {
  tenant_id?: string;
  azp?: string;
  nonce?: string;
  name?: string;
  preferred_username?: string;
  email?: string;
  realm_access?: { roles?: string[] };
  resource_access?: Record<string, { roles?: string[] }>;
}

/**
 * Verifies tokens issued by the customer's Keycloak realm (issuer, audience, signature,
 * expiry). Outside production, HS256 tokens signed with AUTH_DEV_SHARED_SECRET are
 * accepted instead, for local work without a realm.
 */
@Injectable()
export class TokenVerifier {
  private readonly logger = new Logger(TokenVerifier.name);
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private readonly devKey?: Uint8Array;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.jwks = createRemoteJWKSet(new URL(config.auth.jwksUri), { cooldownDuration: 30_000, cacheMaxAge: 600_000 });
    if (config.auth.devSharedSecret && config.env !== 'production') {
      this.devKey = new TextEncoder().encode(config.auth.devSharedSecret);
      this.logger.warn('development token verification (HS256 shared secret) is ON; never use this in production');
    }
  }

  /** Access token from an Authorization header, or the token itself. */
  async verify(token: string, audience = this.config.auth.audience): Promise<KeycloakClaims> {
    if (!/^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/.test(token)) {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token is not valid');
    }
    const options = { issuer: this.config.auth.issuer, audience, clockTolerance: 30 };
    try {
      const { payload } = this.devKey
        ? await jwtVerify<KeycloakClaims>(token, this.devKey, { ...options, algorithms: ['HS256'] })
        : await jwtVerify<KeycloakClaims>(token, this.jwks, { ...options, algorithms: ['RS256', 'PS256', 'ES256'] });
      return payload;
    } catch (e) {
      // The reason only (jose code, failed claim), never the token. Tells issuer/audience misconfig from expiry.
      const err = e as { code?: string; claim?: string; message?: string };
      this.logger.warn(`token rejected: ${err.code ?? 'error'}${err.claim ? ` (claim ${err.claim})` : ''}: ${err.message ?? ''}`);
      throw new AppError(401, 'UNAUTHENTICATED', 'the token is not valid');
    }
  }

  /** Realm roles plus the API client's roles that look like permission names. */
  permissionsFrom(claims: KeycloakClaims): Set<string> {
    const roles = [
      ...(claims.realm_access?.roles ?? []),
      ...(claims.resource_access?.[this.config.auth.audience]?.roles ?? []),
    ];
    return new Set(roles.filter((r) => PERMISSION_NAME.test(r)));
  }

  displayName(claims: KeycloakClaims): string {
    return (claims.name ?? claims.preferred_username ?? claims.sub ?? 'Unknown').slice(0, 200);
  }
}
