import type { SetupStatus, SetupStep } from '../../api/setup';

/** Where the guide sends the user for a step, and the data-setup markers it walks through to Save. */
export interface Stop {
  path: string;
  /** Short words for the arrow: "Step 3 of 13: open Periods and Close". */
  page: string;
  /** In order. A marker not on screen is passed over, so a form already open starts at its first field. */
  markers: string[];
  /** Said at each marker, by marker; the field's own label is used otherwise. */
  say?: Record<string, string>;
}

const has = (s: SetupStep, prefix: string) => s.missing.some((m) => m.startsWith(prefix));

/** Required fields only: optional ones are not highlighted (spec 3.1). */
export function stopFor(step: SetupStep, status: SetupStatus): Stop {
  switch (step.key) {
    case 'company':
      return {
        path: '/setup/company',
        page: 'Company',
        markers: ['company.name', 'company.address', 'company.taxRegistrationNo', 'company.country', 'company.save'],
        say: status.country === 'LK' ? { 'company.name': 'As on the VAT registration certificate' } : undefined,
      };
    case 'books':
      return { path: '/', page: 'Open the books', markers: ['books.save'], say: { 'books.save': 'Opens the books once; the currency cannot change afterwards' } };
    case 'fiscal-year':
      return {
        path: '/periods',
        page: 'Periods and Close',
        markers: ['fiscal-year.new', 'fiscal-year.code', 'fiscal-year.start', 'fiscal-year.end', 'fiscal-year.save'],
        say: { 'fiscal-year.new': 'Create the fiscal year that contains today', 'fiscal-year.save': 'Check the 12 periods: a saved year cannot be edited or deleted' },
      };
    case 'segments':
      return {
        path: '/guide/segments',
        page: 'Business segments',
        markers: ['segments.divisions', 'segments.division-code', 'segments.division-name', 'segments.code', 'segments.name', 'segments.save'],
      };
    case 'branches':
      return {
        path: '/setup/branches',
        page: 'Branches',
        markers: ['branches.new', 'branches.first', 'branches.code', 'branches.name', 'branches.address', 'branches.defaultSegmentId', 'branches.save'],
      };
    case 'ledgers':
      return has(step, 'Name the bank ledger') || has(step, 'An active cash ledger')
        ? {
            path: '/accounts',
            page: 'General Ledger',
            markers: ['accounts.edit-110201', 'accounts.name', 'accounts.save'],
            say: { 'accounts.edit-110201': 'Name your bank account', 'accounts.save': 'A ledger can be renamed only until its first posting' },
          }
        : { path: '/account-roles', page: 'Ledger Roles', markers: ['roles.confirm'], say: { 'roles.confirm': 'Check the list, then confirm it' } };
    case 'taxes':
      return { path: '/guide/taxes', page: 'Taxes', markers: ['taxes.sscl', 'taxes.from', 'taxes.save'] };
    case 'services':
      return has(step, 'A service type')
        ? { path: '/setup/service-types', page: 'Service Types', markers: ['service-types.new', 'service-types.first', 'service-types.code', 'service-types.name', 'service-types.save'] }
        : {
            path: '/setup/services',
            page: 'Services',
            markers: ['services.new', 'services.first', 'services.name', 'services.typeId', 'services.nodeId', 'services.salesLedgerId', 'services.taxes', 'services.save'],
            say: { 'services.new': 'Each business segment needs its own service' },
          };
    case 'numbering':
      return {
        path: '/numbering',
        page: 'Numbering Series',
        markers: ['numbering.companyCode', 'numbering.branchCode', 'numbering.show', 'numbering.confirm'],
        say: { 'numbering.confirm': 'Check the first numbers: the format cannot change after the first one is used' },
      };
    case 'billing-lists':
      return { path: '/guide/billing-lists', page: 'Reason codes and payment modes', markers: ['lists.save'], say: { 'lists.save': "Untick what you don't need, then confirm" } };
    case 'users':
      return {
        path: '/admin/approval-rules',
        page: 'Approval Rules',
        markers: ['approvals.works-alone', 'approvals.save'],
        say: { 'approvals.works-alone': 'Tick "I work alone", or invite a second person on Users with the approver role' },
      };
    case 'parties': {
      const kind = has(step, 'An active customer') ? 'customers' : 'vendors';
      return {
        path: `/${kind}`,
        page: kind === 'customers' ? 'Customers' : 'Vendors',
        markers: [`${kind}.new`, `${kind}.code`, `${kind}.legalName`, `${kind}.phone`, `${kind}.save`],
      };
    }
    default:
      return { path: '/periods/opening-balances', page: 'Opening Balances', markers: ['opening.answer'], say: { 'opening.answer': 'Are you moving balances from another system?' } };
  }
}
