import { Inject, Injectable, Logger } from '@nestjs/common';
import { JWTPayload, jwtVerify } from 'jose';
import { APP_CONFIG, AppConfig } from '../../config';
import { AppError } from '../http/errors';

export const PERMISSION_NAME = /^[a-z_]+(\.[a-z_]+){2}$/;

export interface DevClaims extends JWTPayload {
  tenant_id?: string;
  name?: string;
  email?: string;
  realm_access?: { roles?: string[] };
}

/**
 * Development tokens only (scripts, e2e, frontend/scripts/dev-token.mjs): HS256 signed with
 * AUTH_DEV_SHARED_SECRET, permissions listed in realm_access.roles. Off in production, and
 * off when the secret is unset. People sign in with a password (SignInService); integrations
 * use API keys (ApiKeyService).
 */
@Injectable()
export class TokenVerifier {
  private readonly logger = new Logger(TokenVerifier.name);
  private readonly devKey?: Uint8Array;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (config.auth.devSharedSecret && config.env !== 'production') {
      this.devKey = new TextEncoder().encode(config.auth.devSharedSecret);
      this.logger.warn('development token verification (HS256 shared secret) is ON; never use this in production');
    }
  }

  get enabled(): boolean {
    return this.devKey !== undefined;
  }

  async verify(token: string): Promise<DevClaims> {
    if (!this.devKey || !/^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/.test(token)) {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token is not valid');
    }
    try {
      const { payload } = await jwtVerify<DevClaims>(token, this.devKey, {
        issuer: this.config.auth.issuer,
        audience: this.config.auth.audience,
        clockTolerance: 30,
        algorithms: ['HS256'],
      });
      return payload;
    } catch (e) {
      const err = e as { code?: string; claim?: string; message?: string };
      this.logger.warn(`token rejected: ${err.code ?? 'error'}${err.claim ? ` (claim ${err.claim})` : ''}: ${err.message ?? ''}`);
      throw new AppError(401, 'UNAUTHENTICATED', 'the token is not valid');
    }
  }

  permissionsFrom(claims: DevClaims): Set<string> {
    return new Set((claims.realm_access?.roles ?? []).filter((r) => PERMISSION_NAME.test(r)));
  }

  displayName(claims: DevClaims): string {
    return (claims.name ?? claims.sub ?? 'Unknown').slice(0, 200);
  }
}
