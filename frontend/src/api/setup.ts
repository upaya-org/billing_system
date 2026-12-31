import { api } from './client';
import type { Uuid } from './types';

/** /v1/setup (tech plan phase 6): the 13-step guide's status and its answers. */
export type StepState = 'Done' | 'Current' | 'Locked' | 'Later';
export interface SetupStep {
  step: number;
  key: string;
  title: string;
  state: StepState;
  /** What the step still needs, in words (cfg.setup_steps). */
  missing: string[];
}
export interface OpeningApproval {
  requestId: Uuid;
  documentId: Uuid;
  type: 'OPENING_BALANCE' | 'OPENING_RECEIVABLE' | 'OPENING_PAYABLE';
  documentDate: string;
  total: string;
  requestedBy: string | null;
}
export interface SetupStatus {
  complete: boolean;
  completedAt: string | null;
  /** The first step not done; null once all are done (or Later). */
  current: number | null;
  canSetup: boolean;
  country: string | null;
  companyName: string | null;
  worksAlone: boolean;
  balancesAnswer: 'No' | 'Yes' | 'Migrated' | 'Later' | null;
  migrationFinishedAt: string | null;
  contacts: { name: string | null; email: string | null }[];
  steps: SetupStep[];
  openingApprovals: OpeningApproval[];
}
export interface SetupAnswers {
  rolesConfirmed?: true;
  ssclAnswer?: 'Yes' | 'No';
  numbersConfirmed?: true;
  billingListsConfirmed?: true;
  worksAlone?: boolean;
  balancesAnswer?: 'No' | 'Yes' | 'Migrated' | 'Later';
}
export interface BillingLists {
  reasons: { id: Uuid; code: string; name: string; appliesTo: string[]; active: boolean }[];
  paymentModes: { id: Uuid; name: string; type: string; active: boolean }[];
}
type Node = { code: string; name: string };

const BASE = '/v1/setup';
export const setupApi = {
  status: (signal?: AbortSignal) => api.get<SetupStatus>(`${BASE}/status`, { signal }),
  answers: (body: SetupAnswers, idempotencyKey: string) => api.post<{ saved: true }>(`${BASE}/answers`, { body, idempotencyKey }),
  complete: (idempotencyKey: string) => api.post<{ complete: true; completedAt: string }>(`${BASE}/complete`, { body: {}, idempotencyKey }),
  segments: (body: { divisions: boolean; division?: Node; segments: Node[] }, idempotencyKey: string) =>
    api.post<{ items: unknown[] }>(`${BASE}/segments`, { body, idempotencyKey }),
  taxes: (body: { sscl: boolean; effectiveFrom: string }, idempotencyKey: string) => api.post<unknown>(`${BASE}/taxes`, { body, idempotencyKey }),
  /** Seeds the lists when missing and returns them; confirm: true also records step 10 as checked. */
  billingLists: (body: { reasons?: { id: Uuid; active: boolean }[]; paymentModes?: { id: Uuid; active: boolean }[]; confirm?: boolean }, idempotencyKey: string) =>
    api.post<BillingLists>(`${BASE}/billing-lists`, { body, idempotencyKey }),
  migrationFinished: (idempotencyKey: string) => api.post<{ migrationFinished: true; rolesChanged: number }>(`${BASE}/migration-finished`, { body: {}, idempotencyKey }),
};
