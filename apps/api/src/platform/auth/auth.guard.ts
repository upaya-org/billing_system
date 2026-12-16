import { CanActivate, ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, JWTPayload, jwtVerify } from 'jose';
import { APP_CONFIG, AppConfig } from '../../config';
import { RequestContext } from '../context';
import { AppError } from '../http/errors';
import { LedgerPermission } from '../../modules/ledger/domain/ledger-permissions';
import { PERMISSION_KEY, PUBLIC_KEY } from './permissions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_NAME = /^[a-z_]+(\.[a-z_]+){2}$/;
const CORRELATION_ID = /^[A-Za-z0-9_\-.:]{8,100}$/;

interface KeycloakClaims extends JWTPayload {
  tenant_id?: string;
  azp?: string;
  realm_access?: { roles?: string[] };
  resource_access?: Record<string, { roles?: string[] }>;
}

/**
 * Global guard (security 2 and 3.1):
 *  1. Deny by default: the route must carry @RequirePermission or @Public.
 *  2. Verify the bearer token against the customer's Keycloak realm (issuer,
 *     audience, signature, expiry). API clients and users are handled alike.
 *  3. Check the token belongs to this deployment's tenant.
 *  4. Collect permissions from realm and client roles. Keycloak composite roles map
 *     business roles (Accountant, Cashier, ...) to these permission names.
 *  5. Require the route's permission and attach the RequestContext.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private readonly devKey?: Uint8Array;

  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.jwks = createRemoteJWKSet(new URL(config.auth.jwksUri), { cooldownDuration: 30_000, cacheMaxAge: 600_000 });
    if (config.auth.devSharedSecret && config.env !== 'production') {
      this.devKey = new TextEncoder().encode(config.auth.devSharedSecret);
      this.logger.warn('development token verification (HS256 shared secret) is ON; never use this in production');
    }
    if (config.auth.disabled) this.logger.warn('AUTH_DISABLED: every request runs as a dev user with all permissions; never use this in production');
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const required = this.reflector.getAllAndOverride<string>(PERMISSION_KEY, targets);
    if (!required) {
      // A route without a declared permission is a coding error; refuse it.
      this.logger.error(`route ${context.getClass().name}.${context.getHandler().name} has no @RequirePermission`);
      throw new AppError(403, 'FORBIDDEN', 'this route is not available');
    }

    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; ctx?: RequestContext }>();
    if (this.config.auth.disabled) {
      request.ctx = {
        tenantId: this.config.tenantId,
        principalId: '00000000-0000-4000-8000-000000000001',
        permissions: new Set(Object.values(LedgerPermission)),
        correlationId: randomUUID(),
      };
      return true;
    }
    const claims = await this.verify(request.headers.authorization);

    if (claims.tenant_id !== undefined && claims.tenant_id !== this.config.tenantId) {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token was issued for another tenant');
    }
    if (!claims.sub || !UUID.test(claims.sub)) {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token has no valid subject');
    }

    const permissions = this.permissionsFrom(claims);
    if (!permissions.has(required)) {
      throw new AppError(403, 'FORBIDDEN', `this action needs the ${required} permission`);
    }

    const incoming = request.headers['x-correlation-id'];
    request.ctx = {
      tenantId: this.config.tenantId,
      principalId: claims.sub.toLowerCase(),
      permissions,
      correlationId: incoming && CORRELATION_ID.test(incoming) ? incoming : randomUUID(),
    };
    return true;
  }

  private async verify(header: string | undefined): Promise<KeycloakClaims> {
    const match = header?.match(/^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/);
    if (!match?.[1]) throw new AppError(401, 'UNAUTHENTICATED', 'a bearer token is required');
    const options = { issuer: this.config.auth.issuer, audience: this.config.auth.audience, clockTolerance: 30 };
    try {
      const { payload } = this.devKey
        ? await jwtVerify<KeycloakClaims>(match[1], this.devKey, { ...options, algorithms: ['HS256'] })
        : await jwtVerify<KeycloakClaims>(match[1], this.jwks, { ...options, algorithms: ['RS256', 'PS256', 'ES256'] });
      return payload;
    } catch {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token is not valid');
    }
  }

  private permissionsFrom(claims: KeycloakClaims): Set<string> {
    const roles = [
      ...(claims.realm_access?.roles ?? []),
      ...(claims.resource_access?.[this.config.auth.audience]?.roles ?? []),
    ];
    return new Set(roles.filter((r) => PERMISSION_NAME.test(r)));
  }
}
