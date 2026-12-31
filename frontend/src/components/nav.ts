import { matchPath } from 'react-router-dom';
import { P, type Permission } from '../auth/permissions';
import { env } from '../config/env';
import { MASTER_GROUPS, screenOf } from '../features/configuration/masterSpecs';

export interface NavItem {
  to: string;
  label: string;
  permission: Permission;
}
export interface NavSection {
  /** Greyed out with "Finish setup first" until setup is complete (spec 4.1). */
  lockedDuringSetup?: boolean;
  title?: string;
  items: NavItem[];
}
export interface NavGroup {
  group: string;
  /** Section home: the page the trail's first step links to. */
  home?: string;
  /** Pages of this group keep the group's side panel, so moving between them is one click. */
  rail?: boolean;
  sections: NavSection[];
}

/** One master list as a menu item; viewing every master needs configuration.masters.view. */
const master = (resource: string): NavItem => ({ to: `/setup/${resource}`, label: screenOf(resource)!.title, permission: P.ConfigView });
const masters = (title: string) => MASTER_GROUPS.find((g) => g.title === title)!.resources.map(master);

/**
 * The one menu: the top bar shows it as category panels, and groups with `rail` also show it as a
 * side panel on their pages. Groups follow docs/menu-structure.md. Only screens the API serves are
 * listed; an item shows only when the user holds its permission, and empty sections and groups hide.
 */
export const NAV: NavGroup[] = [
  { group: 'Dashboard', sections: [{ items: [{ to: '/', label: 'Dashboard', permission: P.ChartView }] }] },
  { group: 'Approvals', sections: [{ items: [{ to: '/approvals', label: 'Approvals', permission: P.ApprovalsDecide }] }] },
  {
    group: 'Sales',
    sections: [
      {
        title: 'Documents',
        lockedDuringSetup: true,
        items: [
          { to: '/sales-invoices', label: 'Sales Invoices', permission: P.SalesView },
          { to: '/credit-notes', label: 'Credit Notes', permission: P.SalesView },
          { to: '/receipts', label: 'Receipts', permission: P.ReceiptsView },
        ],
      },
      { title: 'Masters', items: [{ to: '/customers', label: 'Customers', permission: P.ConfigView }] },
    ],
  },
  {
    group: 'Purchase',
    sections: [
      {
        title: 'Documents',
        lockedDuringSetup: true,
        items: [
          { to: '/purchase-invoices', label: 'Purchase Invoices', permission: P.PurchasesView },
          { to: '/debit-notes', label: 'Debit Notes', permission: P.PurchasesView },
          { to: '/payments', label: 'Payments', permission: P.PaymentsView },
        ],
      },
      { title: 'Masters', items: [{ to: '/vendors', label: 'Vendors', permission: P.ConfigView }] },
    ],
  },
  {
    group: 'Accounts',
    sections: [
      {
        title: 'Journals',
        lockedDuringSetup: true,
        items: [
          { to: '/journals/drafts', label: 'Journal Drafts', permission: P.DocJournalsView },
          { to: '/journals', label: 'Posted Vouchers', permission: P.VouchersView },
          ...(env.journalTemplates ? [{ to: '/journals/templates', label: 'Journal Templates', permission: P.DocJournalsView }] : []),
        ],
      },
      { title: 'Close', items: [{ to: '/periods', label: 'Periods and Close', permission: P.PeriodsView }] },
    ],
  },
  {
    group: 'Reports',
    sections: [
      {
        title: 'Financial Statements',
        lockedDuringSetup: true,
        items: [
          { to: '/reports/profit-and-loss', label: 'Profit & Loss', permission: P.ReportsView },
          { to: '/reports/balance-sheet', label: 'Balance Sheet', permission: P.ReportsView },
          { to: '/reports/cash-flow', label: 'Cash Flow', permission: P.ReportsView },
          { to: '/reports/trial-balance', label: 'Trial Balance', permission: P.ReportsView },
        ],
      },
      {
        title: 'Books',
        lockedDuringSetup: true,
        items: [
          { to: '/reports/day-book', label: 'Day Book Details', permission: P.ReportsView },
          { to: '/reports/cash-book', label: 'Cash Book', permission: P.ReportsView },
          { to: '/reports/bank-book', label: 'Bank Book', permission: P.ReportsView },
          { to: '/reports/sub-ledger', label: 'Ledger Wise Sub Ledger', permission: P.ReportsView },
        ],
      },
      { title: 'Controls', lockedDuringSetup: true, items: [{ to: '/reports/integrity', label: 'Integrity Check', permission: P.IntegrityView }] },
    ],
  },
  {
    group: 'Configurations',
    home: '/setup',
    rail: true,
    sections: [
      { title: 'Organisation', items: [{ to: '/setup/company', label: 'Company', permission: P.ConfigView }, ...masters('Structure')] },
      {
        title: 'Ledger',
        items: [
          { to: '/accounts', label: 'General Ledger', permission: P.ChartView },
          { to: '/account-roles', label: 'Ledger Roles', permission: P.ChartView },
          { to: '/sub-ledgers', label: 'Sub Ledgers', permission: P.ChartView },
          { to: '/reference', label: 'Ledger Reference Data', permission: P.ChartView },
        ],
      },
      { title: 'Tax', items: masters('Tax') },
      { title: 'Services', items: masters('Services') },
      { title: 'Billing', items: [...masters('Billing'), { to: '/numbering', label: 'Numbering Series', permission: P.PeriodsView }] },
    ],
  },
  {
    group: 'Administration',
    rail: true,
    sections: [
      {
        title: 'Access',
        items: [
          { to: '/admin/users', label: 'Users', permission: P.UsersManage },
          { to: '/admin/roles', label: 'User Roles', permission: P.UsersManage },
          { to: '/admin/role-assignments', label: 'Role Assignments', permission: P.UsersManage },
          { to: '/admin/api-keys', label: 'API Keys', permission: P.UsersManage },
        ],
      },
      { title: 'Workflow', items: [{ to: '/admin/approval-rules', label: 'Approval Rules', permission: P.ConfigView }] },
    ],
  },
];

/** The id stem of a top-bar category's button and panel: "nav-sales" for Sales. */
export const navSlug = (group: string) => `nav-${group.toLowerCase().replace(/\s+/g, '-')}`;

/** Paths whose link must match exactly, so a parent path does not light up on its children. */
export const EXACT = new Set(['/', '/journals', '/setup']);

/** The menu with only what this user may open; empty sections and groups dropped. */
export function visibleNav(can: (p: Permission) => boolean): NavGroup[] {
  return NAV.map((g) => ({
    ...g,
    sections: g.sections.map((s) => ({ ...s, items: s.items.filter((i) => can(i.permission)) })).filter((s) => s.items.length > 0),
  })).filter((g) => g.sections.length > 0);
}

export interface Trail {
  group: NavGroup;
  section: NavSection;
  item: NavItem;
  /** The page is the item itself, not something under it (a ledger's detail page). */
  exact: boolean;
}

/** Where a path sits in the menu: the item with the longest matching path, so /accounts/7 is under General Ledger. */
export function trailOf(groups: NavGroup[], pathname: string): Trail | null {
  let best: Trail | null = null;
  for (const group of groups)
    for (const section of group.sections)
      for (const item of section.items) {
        const exact = matchPath({ path: item.to, end: true }, pathname) !== null;
        const under = !EXACT.has(item.to) && matchPath({ path: item.to, end: false }, pathname) !== null;
        if ((exact || under) && (!best || item.to.length > best.item.to.length)) best = { group, section, item, exact };
      }
  return best;
}
