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

  permissions: (signal?: Sig) => api.get<Items<PermissionEntry>>(`${BASE}/permissions`, { signal }),
  principals: (signal?: Sig) => api.get<Items<Principal>>(`${BASE}/principals`, { signal }),
  rolePermissions: (roleId: Uuid, signal?: Sig) =>
    api.get<{ roleId: Uuid; permissionIds: number[] }>(`${BASE}/roles/${id(roleId)}/permissions`, { signal }),
  setRolePermissions: (roleId: Uuid, permissionIds: number[]) =>
    api.put<{ roleId: Uuid; permissionIds: number[] }>(`${BASE}/roles/${id(roleId)}/permissions`, { body: { permissionIds } }),
  assignments: (signal?: Sig) => api.get<Items<RoleAssignment>>(`${BASE}/role-assignments`, { signal }),
  assign: (body: { principalId: Uuid; roleId: Uuid; scopeKind: ScopeKind; branchIds: Uuid[]; nodeIds: Uuid[] }, idempotencyKey: string) =>
    api.post<{ id: Uuid }>(`${BASE}/role-assignments`, { body, idempotencyKey }),
  revoke: (assignmentId: Uuid) => api.request<{ id: Uuid; revoked: boolean }>('DELETE', `${BASE}/role-assignments/${id(assignmentId)}`),
};
