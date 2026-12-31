import { api } from './client';
import type { Uuid } from './types';

/**
 * /v1/configuration (docs/api/README.md). Masters are served by one generic resource API;
 * a row is the camelCase form of its table's columns (apps/api/.../configuration/domain/masters.ts).
 */
export type MasterRow = { id: Uuid; rowVersion?: number; active?: boolean } & Record<string, unknown>;

/** The company profile: camelCase columns of cfg.company (PutCompany in company.service.ts). */
export type Company = Record<string, unknown> & { rowVersion?: number };

export interface PermissionEntry {
  id: number;
  module: string;
  action: string;
  /** Stable name, module.action, e.g. sales_invoice.post_without_approval. */
  name: string;
  /** For people, in sentence case: "Sales invoice", "Post without approval". */
  moduleLabel: string;
  label: string;
  isSpecial: boolean;
}
export interface Principal {
  id: Uuid;
  kind: string;
  displayName: string;
  email: string | null;
  active: boolean;
}
export type ScopeKind = 'All' | 'Own' | 'Branches' | 'Nodes';
export interface RoleAssignment {
  id: Uuid;
  principalId: Uuid;
  roleId: Uuid;
  roleCode: string;
  roleName: string;
  scopeKind: ScopeKind;
  grantedAt: string;
  revokedAt: string | null;
  branchIds: Uuid[];
  nodeIds: Uuid[];
}

export interface RoleRef {
  id: Uuid;
  code: string;
  name: string;
}
/** A person who signs in with an email and password (Administration > Users). */
export interface User {
  id: Uuid;
  name: string;
  email: string | null;
  active: boolean;
  /** Email 2FA for this user even when the company switch is off. */
  mfaRequired: boolean;
  /** False until they use their invite link. */
  passwordSet: boolean;
  /** Locked for 15 minutes after 5 wrong passwords. */
  locked: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  roles: RoleRef[];
  rowVersion: number;
  /** Create only: false when the user was saved but the invite email failed. */
  inviteSent?: boolean;
}
export interface NewUser {
  name: string;
  email: string;
  roleIds: Uuid[];
  mfaRequired: boolean;
}
export interface UserChange {
  name?: string;
  email?: string;
  active?: boolean;
  mfaRequired?: boolean;
  roleIds?: Uuid[];
  rowVersion: number;
}
/** An integration's key. The secret is shown once, at creation. */
export interface ApiKey {
  id: Uuid;
  name: string;
  prefix: string;
  ipAllowlist: string[];
  active: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  roles: RoleRef[];
}

export interface ApprovalRuleInput {
  docTypes: string[];
  /** Total from which a document needs approval; "0" for every one. */
  from: string;
  approverRoleId: Uuid;
}
export interface Approvals {
  worksAlone: boolean;
  rules: ApprovalRuleInput[];
}

/** A customer or vendor (docs/api/README.md): the id is its sub-ledger id, a document's partyId. */
export type PartyKind = 'customers' | 'vendors';
export type RegistrationStatus = 'Registered' | 'Unregistered';
export interface Party {
  id: Uuid;
  partyId: Uuid;
  code: string;
  hasPostings: boolean;
  legalName: string;
  tradeName: string | null;
  taxId: string | null;
  vatNumber: string | null;
  registrationStatus: RegistrationStatus;
  address: string | null;
  phone: string | null;
  email: string | null;
  active: boolean;
  rowVersion: number;
  /** Open invoices and opening invoices, within the user's branch scope. */
  unpaid?: string;
  /** Unused receipts, payments and notes. */
  advances?: string;
  creditLimit?: string | null;
  creditDays?: number | null;
  paymentDays?: number | null;
}
export type PartyInput = Partial<Omit<Party, 'id' | 'partyId' | 'hasPostings' | 'rowVersion'>>;

const BASE = '/v1/configuration';
const id = encodeURIComponent;
type Sig = AbortSignal | undefined;
type Items<T> = { items: T[] };

export const configurationApi = {
  /** 404 until the first PUT creates the profile. */
  getCompany: (signal?: Sig) => api.get<Company>(`${BASE}/company`, { signal }),
  putCompany: (body: Company) => api.put<Company>(`${BASE}/company`, { body }),

  list: (resource: string, query: Record<string, string | undefined> = {}, signal?: Sig) =>
    api.get<Items<MasterRow>>(`${BASE}/${id(resource)}`, { query, signal }),
  create: (resource: string, body: Record<string, unknown>, idempotencyKey: string) =>
    api.post<MasterRow>(`${BASE}/${id(resource)}`, { body, idempotencyKey }),
  update: (resource: string, rowId: Uuid, body: Record<string, unknown>) =>
    api.patch<MasterRow>(`${BASE}/${id(resource)}/${id(rowId)}`, { body }),

  /** The taxes a service charges by default (spec step 8). With no VAT ticked, confirmExempt links the exempt code. */
  serviceTaxes: (serviceId: Uuid, signal?: Sig) =>
    api.get<{ serviceId: Uuid; taxCodeIds: Uuid[] }>(`${BASE}/services/${id(serviceId)}/taxes`, { signal }),
  putServiceTaxes: (serviceId: Uuid, body: { taxCodeIds: Uuid[]; confirmExempt: boolean }) =>
    api.put<{ serviceId: Uuid; taxCodeIds: Uuid[] }>(`${BASE}/services/${id(serviceId)}/taxes`, { body }),

  /** Setup spec step 11: one rule per document type, or "I work alone". */
  approvals: (signal?: Sig) => api.get<Approvals>(`${BASE}/approvals`, { signal }),
  putApprovals: (body: Approvals) => api.put<Approvals>(`${BASE}/approvals`, { body }),

  listParties: (kind: PartyKind, query: { q?: string; active?: 'true' | 'false' }, signal?: Sig) =>
    api.get<Items<Party>>(`${BASE}/${kind}`, { query, signal }),
  createParty: (kind: PartyKind, body: PartyInput & { code: string; legalName: string }, idempotencyKey: string) =>
    api.post<Party>(`${BASE}/${kind}`, { body, idempotencyKey }),
  updateParty: (kind: PartyKind, partyId: Uuid, body: PartyInput & { rowVersion: number }) =>
    api.patch<Party>(`${BASE}/${kind}/${id(partyId)}`, { body }),

  permissions: (signal?: Sig) => api.get<Items<PermissionEntry>>(`${BASE}/permissions`, { signal }),
  principals: (signal?: Sig) => api.get<Items<Principal>>(`${BASE}/principals`, { signal }),
  rolePermissions: (roleId: Uuid, signal?: Sig) =>
    api.get<{ roleId: Uuid; permissionIds: number[] }>(`${BASE}/roles/${id(roleId)}/permissions`, { signal }),
  setRolePermissions: (roleId: Uuid, permissionIds: number[]) =>
    api.put<{ roleId: Uuid; permissionIds: number[] }>(`${BASE}/roles/${id(roleId)}/permissions`, { body: { permissionIds } }),
  assignments: (signal?: Sig) => api.get<Items<RoleAssignment>>(`${BASE}/role-assignments`, { signal }),
  assign: (body: { principalId: Uuid; roleId: Uuid; scopeKind: ScopeKind; branchIds: Uuid[]; nodeIds: Uuid[] }, idempotencyKey: string) =>
    api.post<{ id: Uuid }>(`${BASE}/role-assignments`, { body, idempotencyKey }),
  roles: (signal?: Sig) => api.get<Items<RoleRef & { active: boolean }>>(`${BASE}/roles`, { signal }),
  users: (signal?: Sig) => api.get<Items<User>>(`${BASE}/users`, { signal }),
  createUser: (body: NewUser, idempotencyKey: string) => api.post<User>(`${BASE}/users`, { body, idempotencyKey }),
  updateUser: (userId: Uuid, body: UserChange) => api.patch<User>(`${BASE}/users/${id(userId)}`, { body }),
  sendUserLink: (userId: Uuid) => api.post<{ id: Uuid; sent: 'Invite' | 'Reset' }>(`${BASE}/users/${id(userId)}/send-link`),
  endUserSessions: (userId: Uuid) => api.post<{ id: Uuid }>(`${BASE}/users/${id(userId)}/end-sessions`),
  security: (signal?: Sig) => api.get<{ mfaEmail: boolean }>(`${BASE}/security`, { signal }),
  setSecurity: (mfaEmail: boolean) => api.put<{ mfaEmail: boolean }>(`${BASE}/security`, { body: { mfaEmail } }),
  apiKeys: (signal?: Sig) => api.get<Items<ApiKey>>(`${BASE}/api-keys`, { signal }),
  createApiKey: (body: { name: string; roleIds: Uuid[]; ipAllowlist: string[] }, idempotencyKey: string) =>
    api.post<{ id: Uuid; name: string; prefix: string; key: string }>(`${BASE}/api-keys`, { body, idempotencyKey }),
  revokeApiKey: (keyId: Uuid) => api.request<{ id: Uuid; revoked: boolean }>('DELETE', `${BASE}/api-keys/${id(keyId)}`),
  revoke: (assignmentId: Uuid) => api.request<{ id: Uuid; revoked: boolean }>('DELETE', `${BASE}/role-assignments/${id(assignmentId)}`),
};
