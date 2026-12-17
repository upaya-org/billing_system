import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Who is acting, for which tenant, with which permissions. Built by the auth guard
 * from a verified access token and passed explicitly to every service call.
 * The database receives the same values as transaction settings, which drive
 * row-level security and the permission checks inside ledger functions.
 */
export interface RequestContext {
  readonly tenantId: string;
  readonly principalId: string;
  readonly permissions: ReadonlySet<string>;
  readonly correlationId: string;
}

/** Context for background jobs. Jobs act as the system principal of the tenant. */
export const SYSTEM_PRINCIPAL_ID = '00000000-0000-7000-8000-000000000000';

/** The development user when AUTH_DISABLED is set (never in production). */
export const DEV_PRINCIPAL_ID = '00000000-0000-4000-8000-000000000001';

export function systemContext(tenantId: string, correlationId: string, permissions: string[] = []): RequestContext {
  return { tenantId, principalId: SYSTEM_PRINCIPAL_ID, permissions: new Set(permissions), correlationId };
}

/** Controller parameter decorator: `@Ctx() ctx: RequestContext`. */
export const Ctx = createParamDecorator((_data: unknown, host: ExecutionContext): RequestContext => {
  const request = host.switchToHttp().getRequest<{ ctx?: RequestContext }>();
  if (!request.ctx) {
    // Only reachable on a route marked @Public(), which must not ask for a context.
    throw new Error('request context requested on a public route');
  }
  return request.ctx;
});
