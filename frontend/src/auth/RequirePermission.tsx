import type { ReactNode } from 'react';
import { useAuth } from './AuthProvider';
import type { Permission } from './permissions';

/** Route guard: shows a plain "not allowed" screen instead of a page whose calls would all 403. */
export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (can(permission)) return <>{children}</>;
  return (
    <div className="card">
      <h1>Not available</h1>
      <p>
        This screen needs the <code>{permission}</code> permission. Ask your administrator if you need it.
      </p>
    </div>
  );
}
