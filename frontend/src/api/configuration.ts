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

/** A Keycloak user, with the realm roles the app hands out (Administration > Users). */
export interface User {
  id: Uuid;
  username: string;
  email: string | null;
  firstName: string;
  lastName: string;
  enabled: boolean;
  createdAt: string | null;
  roles: string[];
}
/** A realm role. Composite roles are business roles (Tenant admin, Viewer); the rest are single permissions. */
export interface UserRole {
  name: string;
  description: string | null;
  composite: boolean;
}
export interface NewUser {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  temporaryPassword: string;
  roles: string[];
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
  users: (signal?: Sig) => api.get<Items<User>>(`${BASE}/users`, { signal }),
  userRoles: (signal?: Sig) => api.get<Items<UserRole>>(`${BASE}/user-roles`, { signal }),
  createUser: (body: NewUser, idempotencyKey: string) => api.post<{ id: Uuid }>(`${BASE}/users`, { body, idempotencyKey }),
  setUserRoles: (userId: Uuid, roles: string[]) => api.put<{ id: Uuid; roles: string[] }>(`${BASE}/users/${id(userId)}/roles`, { body: { roles } }),
  setUserEnabled: (userId: Uuid, enabled: boolean) => api.put<{ id: Uuid; enabled: boolean }>(`${BASE}/users/${id(userId)}/enabled`, { body: { enabled } }),
  resetPassword: (userId: Uuid, temporaryPassword: string) =>
    api.post<{ id: Uuid }>(`${BASE}/users/${id(userId)}/reset-password`, { body: { temporaryPassword } }),
  revoke: (assignmentId: Uuid) => api.request<{ id: Uuid; revoked: boolean }>('DELETE', `${BASE}/role-assignments/${id(assignmentId)}`),
};
