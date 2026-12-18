import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/**
 * Mints a dev token (scripts/dev-token.mjs) and seeds a fresh database through the API:
 * company, one business segment, one branch, this year's fiscal year and number series.
 * Skipped when the books already exist, so a local re-run against the same database works.
 * The token goes to the tests in E2E_TOKEN.
 */
export default async function globalSetup() {
  const api = process.env.E2E_API_URL ?? 'http://localhost:3010';
  const secret = process.env.E2E_DEV_SECRET;
  const issuer = process.env.E2E_ISSUER;
  if (!secret || !issuer) throw new Error('Set E2E_DEV_SECRET and E2E_ISSUER to the API\'s AUTH_DEV_SHARED_SECRET and AUTH_ISSUER');
  const tenant = process.env.E2E_TENANT_ID ?? '00000000-0000-7000-8000-000000000001';

  const script = fileURLToPath(new URL('../scripts/dev-token.mjs', import.meta.url));
  const token = execFileSync(process.execPath, [script, '--secret', secret, '--issuer', issuer, '--tenant', tenant, '--name', 'E2E User'], {
    encoding: 'utf8',
  }).trim();
  process.env.E2E_TOKEN = token;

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

  await call('PUT', '/v1/configuration/company', {
    name: 'E2E Company', address: 'Kathmandu', taxRegistrationNo: '123456789', billPrefix: 'E2E',
    country: 'NP', baseCurrency: 'NPR', timezone: 'UTC',
  });
  await call('POST', '/v1/ledger/setup', { name: 'E2E Books', baseCurrency: 'NPR', loadBaseChart: true });
  const level = await call<{ id: string }>('POST', '/v1/configuration/hierarchy-levels', {
    name: 'Segment', depth: 1, isSegmentLevel: true, requiredOnDocuments: false,
  });
  const segment = await call<{ id: string }>('POST', '/v1/configuration/hierarchy-nodes', { levelId: level.id, code: 'RET', name: 'Retail' });
  const branch = await call<{ id: string }>('POST', '/v1/configuration/branches', { code: 'KTM', name: 'Kathmandu', defaultSegmentId: segment.id });
  const year = new Date().getUTCFullYear();
  await call('POST', '/v1/ledger/fiscal-years', { code: `FY${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` });
  for (const voucherType of ['JOURNAL', 'CONTRA']) {
    await call('POST', '/v1/ledger/number-series', {
      voucherType, branchId: branch.id, fiscalYearId: null, name: `${voucherType} KTM`,
      pattern: `${voucherType.slice(0, 2)}_{BRANCH}_{SEQ}`, seqPadding: 0, restartCycle: 'Never', maxLength: 40,
    });
  }
}
