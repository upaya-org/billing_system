import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { LK, lkFiscalYear } from './srilanka';

/**
 * Mints a dev token (scripts/dev-token.mjs) and seeds a fresh database through the API:
 * company, one business segment, one branch, this year's fiscal year, number series, and the
 * other setup steps, then completes setup so billing is open for the tests.
 * Skipped when the books already exist, so a local re-run against the same database works.
 * The tokens go to the tests in E2E_TOKEN (every permission) and E2E_VIEWER_TOKEN (view only).
 */
export const VIEWER = [
  'ledger.chart.view', 'ledger.periods.view', 'ledger.vouchers.view', 'ledger.reports.view',
  'configuration.masters.view', 'documents.journals.view',
];

export default async function globalSetup() {
  const api = process.env.E2E_API_URL ?? 'http://localhost:3010';
  const secret = process.env.E2E_DEV_SECRET;
  const issuer = process.env.E2E_ISSUER;
  if (!secret || !issuer) throw new Error('Set E2E_DEV_SECRET and E2E_ISSUER to the API\'s AUTH_DEV_SHARED_SECRET and AUTH_ISSUER');
  const tenant = process.env.E2E_TENANT_ID ?? '00000000-0000-7000-8000-000000000001';

  const script = fileURLToPath(new URL('../scripts/dev-token.mjs', import.meta.url));
  const mint = (name: string, roles?: string) =>
    execFileSync(process.execPath, [script, '--secret', secret, '--issuer', issuer, '--tenant', tenant, '--name', name, ...(roles ? ['--roles', roles] : [])], {
      encoding: 'utf8',
    }).trim();
  const token = mint('E2E User');
  process.env.E2E_TOKEN = token;
  // A read-only user (the Viewer role in docs/ui_guidelines.md section 1): view permissions only.
  process.env.E2E_VIEWER_TOKEN = mint('E2E Viewer', VIEWER.join(','));

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };

  const book = await fetch(`${api}/v1/ledger/book`, { headers: { Authorization: `Bearer ${token}` } });
  if (book.ok) return;
  if (book.status !== 404) throw new Error(`GET /v1/ledger/book: ${book.status} ${await book.text()}`);

  await call('PUT', '/v1/configuration/company', LK.company);
  await call('POST', '/v1/ledger/setup', LK.books);
  const level = await call<{ id: string }>('POST', '/v1/configuration/hierarchy-levels', {
    name: 'Segment', depth: 1, isSegmentLevel: true, requiredOnDocuments: false,
  });
  const segment = await call<{ id: string }>('POST', '/v1/configuration/hierarchy-nodes', { levelId: level.id, ...LK.segment });
  const branch = await call<{ id: string }>('POST', '/v1/configuration/branches', { ...LK.branch, defaultSegmentId: segment.id });
  await call('POST', '/v1/ledger/fiscal-years', lkFiscalYear());
  // Step 9 needs a series for every document type. These are the hand-made kind; the one-click set
  // (workflow.spec.ts) then keeps them and adds the tax and non-tax invoice series.
  for (const voucherType of ['JOURNAL', 'CONTRA', 'SALES_INVOICE', 'CREDIT_NOTE', 'PURCHASE_INVOICE', 'DEBIT_NOTE', 'RECEIPT', 'PAYMENT', 'OPENING_BALANCE', 'REVERSAL', 'VOID', 'YEAR_END_CLOSE']) {
    await call('POST', '/v1/ledger/number-series', {
      voucherType, branchId: branch.id, fiscalYearId: null, name: `${voucherType} ${LK.branch.code}`,
      pattern: `${PREFIX[voucherType] ?? voucherType}_{BRANCH}_{SEQ}`, seqPadding: 0, restartCycle: 'Never', maxLength: 40,
    });
  }
  await finishSetup(call, segment.id);
}

// The prefixes trade.spec.ts and journal.spec.ts expect (two letters of the type).
const PREFIX: Record<string, string> = { JOURNAL: 'JO', CONTRA: 'CO', SALES_INVOICE: 'SA', CREDIT_NOTE: 'CR', PURCHASE_INVOICE: 'PU', DEBIT_NOTE: 'DE' };

type Call = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type Row = { id: string; code?: string; rowVersion?: number; slug?: string; voucherType?: string };

/**
 * The rest of the 13 setup steps through the API, then POST /v1/setup/complete: billing stays
 * locked until then (tech plan phase 6). e2e/setup.spec.ts walks the same steps on screen.
 */
async function finishSetup(call: Call, segmentId: string) {
  const accounts = await call<Row[]>('GET', '/v1/ledger/accounts');
  const acc = (code: string) => accounts.find((a) => a.code === code)!;
  const bank = acc('110201');
  await call('PATCH', `/v1/ledger/accounts/${bank.id}`, { rowVersion: bank.rowVersion, name: 'Commercial Bank Current Account' });
  await call('POST', '/v1/setup/answers', { rolesConfirmed: true });
  // The same answers services.spec.ts gives, so its own call changes nothing.
  const taxes = await call<{ items: Row[] }>('POST', '/v1/setup/taxes', { sscl: true, effectiveFrom: `${new Date().getUTCFullYear()}-01-01` });
  const type = await call<Row>('POST', '/v1/configuration/service-types', { code: 'ECOM', name: 'E-Commerce Delivery' });
  const service = await call<Row>('POST', '/v1/configuration/services', { nodeId: segmentId, name: 'FTL Delivery Charges', typeId: type.id, salesLedgerId: acc('4101').id });
  await call('PUT', `/v1/configuration/services/${service.id}/taxes`, { taxCodeIds: taxes.items.filter((t) => t.slug === 'vat-18' || t.slug === 'sscl-2-5').map((t) => t.id) });
  await call('POST', '/v1/setup/answers', { numbersConfirmed: true });
  await call('POST', '/v1/setup/billing-lists', { confirm: true });
  // Step 11: an approver and a second person (the viewer signs in once to exist).
  const approver = await call<Row>('POST', '/v1/configuration/roles', { code: 'APPROVER', name: 'Approver' });
  const me = (t: string) => (JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString()) as { sub: string }).sub.toLowerCase();
  await call('POST', '/v1/configuration/role-assignments', { principalId: me(process.env.E2E_TOKEN!), roleId: approver.id, scopeKind: 'All', branchIds: [], nodeIds: [] });
  const viewer = process.env.E2E_VIEWER_TOKEN!;
  await fetch(`${process.env.E2E_API_URL ?? 'http://localhost:3010'}/v1/ledger/book`, { headers: { Authorization: `Bearer ${viewer}` } });
  await call('POST', '/v1/configuration/customers', { code: 'CUST-001', legalName: 'Ceylon Retail (Pvt) Ltd', phone: '0812223333' });
  await call('POST', '/v1/configuration/vendors', { code: 'VEND-001', legalName: 'Lanka Transport Services', phone: '0912224444' });
  await call('POST', '/v1/setup/answers', { balancesAnswer: 'Later' });
  await call('POST', '/v1/setup/complete', {});
}
