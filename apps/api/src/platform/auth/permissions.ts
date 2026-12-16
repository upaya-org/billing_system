import { SetMetadata } from '@nestjs/common';

export const PERMISSION_KEY = 'cfp:permission';
export const PUBLIC_KEY = 'cfp:public';

/**
 * Every route declares the permission it needs (security 3.1, deny by default).
 * A route with neither @RequirePermission nor @Public is refused by the guard.
 * Permission names are `module.object.action`, e.g. `ledger.journals.post`.
 */
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION_KEY, permission);

/** Reviewed allow-list only: health checks. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
