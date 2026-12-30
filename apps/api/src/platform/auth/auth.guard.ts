import { CanActivate, ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../config';
import { DEV_PRINCIPAL_ID, RequestContext } from '../context';
import { AppError } from '../http/errors';
import { ApiKeyVerifier } from './api-keys';
import { readCookie, safeEqual } from './cookies';
import { ALL_PERMISSIONS } from './permission-catalog';
import { PERMISSION_KEY, PUBLIC_KEY } from './permissions';
import { PrincipalDirectory } from './principals';
import { SessionStore } from './sessions';
import { TokenVerifier } from './token-verifier';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORRELATION_ID = /^[A-Za-z0-9_\-.:]{8,100}$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

interface IncomingRequest {
  method: string;
  ip?: string;
  headers: Record<string, string | undefined>;
  ctx?: RequestContext;
}

/**
 * Global guard (security 2 and 3.1):
 *  1. Deny by default: the route must carry @RequirePermission or @Public.
 *  2. Identify the caller: a browser session cookie (password sign-in, /auth), an API key
 *     (Bearer upk_...), or outside production a development token. With a cookie, every
 *     write must carry the session's X-CSRF-Token.
 *  3. Permissions come from the caller's roles in the database (iam.permissions_of);
 *     development tokens carry theirs.
 *  4. Require the route's permission and attach the RequestContext.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly tokens: TokenVerifier,
    private readonly sessions: SessionStore,
    private readonly principals: PrincipalDirectory,
    private readonly apiKeys: ApiKeyVerifier,
  ) {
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

    const request = context.switchToHttp().getRequest<IncomingRequest>();
    const incoming = request.headers['x-correlation-id'];
    const correlationId = incoming && CORRELATION_ID.test(incoming) ? incoming : randomUUID();

    if (this.config.auth.disabled) {
      await this.principals.ensure(this.config.tenantId, DEV_PRINCIPAL_ID, 'Developer', 'User');
      request.ctx = { tenantId: this.config.tenantId, principalId: DEV_PRINCIPAL_ID, permissions: new Set(ALL_PERMISSIONS), correlationId };
      return true;
    }

    const caller = request.headers.authorization ? await this.fromBearer(request.headers.authorization, request.ip) : await this.fromSession(request);
    if (!caller.permissions.has(required)) {
      throw new AppError(403, 'FORBIDDEN', `this action needs the ${required} permission`);
    }
    request.ctx = { tenantId: this.config.tenantId, principalId: caller.principalId, permissions: caller.permissions, correlationId };
    return true;
  }

  private async fromBearer(header: string, ip: string | undefined) {
    const match = header.match(/^Bearer (\S+)$/);
    if (!match?.[1]) throw new AppError(401, 'UNAUTHENTICATED', 'a bearer token is required');
    if (ApiKeyVerifier.looksLikeKey(match[1])) return this.apiKeys.verify(match[1], ip);
    if (!this.tokens.enabled) throw new AppError(401, 'UNAUTHENTICATED', 'the API key is not valid');
    const claims = await this.tokens.verify(match[1]);
    if (claims.tenant_id !== undefined && claims.tenant_id !== this.config.tenantId) {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token was issued for another tenant');
    }
    if (!claims.sub || !UUID.test(claims.sub)) {
      throw new AppError(401, 'UNAUTHENTICATED', 'the token has no valid subject');
    }
    const principalId = claims.sub.toLowerCase();
    await this.principals.ensure(this.config.tenantId, principalId, this.tokens.displayName(claims), 'User', claims.email);
    return { principalId, permissions: this.tokens.permissionsFrom(claims) };
  }

  private async fromSession(request: IncomingRequest) {
    if (!this.sessions.enabled) throw new AppError(401, 'UNAUTHENTICATED', 'browser sign-in is not configured (SESSION_SECRET, PUBLIC_ORIGIN)');
    const id = readCookie(request.headers.cookie, this.sessions.cookie);
    const session = await this.sessions.resolve(id);
    if (!session || !id) throw new AppError(401, 'UNAUTHENTICATED', 'not signed in, or the session has expired');
    if (!SAFE_METHODS.has(request.method.toUpperCase())) {
      const csrf = request.headers['x-csrf-token'];
      if (typeof csrf !== 'string' || !safeEqual(csrf, session.csrfToken)) {
        throw new AppError(403, 'CSRF_TOKEN_INVALID', 'the X-CSRF-Token header is missing or wrong');
      }
    }
    return { principalId: session.principalId, permissions: session.permissions };
  }
}
