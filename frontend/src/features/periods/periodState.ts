import type { PeriodState } from '../../api/types';
import { P, type Permission } from '../../auth/permissions';

export const periodTone = (s: PeriodState) => (s === 'Open' ? 'good' : s === 'SoftClosed' ? 'warn' : 'bad');

export interface Transition {
  to: PeriodState;
  label: string;
  permission: Permission;
  needsReason: boolean;
}

/**
 * Allowed moves (openapi /periods/{id}/state). The database also checks order rules:
 * hard close needs every earlier period Closed; reopen needs no later period Closed.
 */
export function transitionsFrom(state: PeriodState): Transition[] {
  switch (state) {
    case 'Open':
      return [{ to: 'SoftClosed', label: 'Soft close', permission: P.PeriodsSoftClose, needsReason: false }];
    case 'SoftClosed':
      return [
        { to: 'Open', label: 'Reopen to Open', permission: P.PeriodsSoftClose, needsReason: false },
        { to: 'Closed', label: 'Hard close', permission: P.PeriodsHardClose, needsReason: false },
      ];
    case 'Closed':
      return [{ to: 'SoftClosed', label: 'Reopen', permission: P.PeriodsReopen, needsReason: true }];
  }
}
