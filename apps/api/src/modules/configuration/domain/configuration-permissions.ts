/**
 * Configuration permissions (PRD 5). Each is a Keycloak role, like the ledger's.
 * Reading masters is one permission because every screen that picks a branch,
 * service or tax code needs it; writing is split by area so tax and access
 * control can sit with different people.
 */
export const ConfigurationPermission = {
  View: 'configuration.masters.view',
  CompanyManage: 'configuration.company.manage',
  StructureManage: 'configuration.structure.manage', // branches, hierarchy, dimensions
  ServicesManage: 'configuration.services.manage',
  TaxManage: 'configuration.tax.manage',
  BillingManage: 'configuration.billing.manage', // bill terms, payment modes, reason codes, templates
  ApprovalsManage: 'configuration.approvals.manage',
  UsersManage: 'configuration.users.manage', // roles and role assignments
  CustomersManage: 'configuration.customers.manage',
  VendorsManage: 'configuration.vendors.manage',
} as const;
