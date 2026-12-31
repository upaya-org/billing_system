#!/usr/bin/env node
// Development only: prints an HS256 token the API accepts when AUTH_DEV_SHARED_SECRET is set
// (apps/api/src/platform/auth/auth.guard.ts). Never use against production; the API refuses it there.
//
//   node scripts/dev-token.mjs --secret "$AUTH_DEV_SHARED_SECRET" --issuer "$AUTH_ISSUER" --audience cfp-api \
//     [--tenant <TENANT_ID>] [--sub <uuid>] [--name "Dev User"] [--hours 8] [--roles ledger.chart.view,ledger.journals.post]
//
// Without --roles the token holds every permission the API checks (a dev "Accountant + Admin").
import { createHmac, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

const ALL = [
  'ledger.books.setup', 'ledger.chart.view', 'ledger.chart.manage', 'ledger.sub_ledgers.manage', 'ledger.fiscal_years.manage',
  'ledger.periods.view', 'ledger.periods.soft_close', 'ledger.periods.hard_close', 'ledger.periods.reopen',
  'ledger.periods.post_soft_closed', 'ledger.numbering.manage', 'ledger.journals.post', 'ledger.vouchers.view',
  'ledger.vouchers.reverse', 'ledger.reports.view', 'ledger.integrity.view',
  'ledger.opening_balances.post', 'ledger.year_end.close',
  'configuration.masters.view', 'configuration.company.manage', 'configuration.structure.manage',
  'configuration.services.manage', 'configuration.tax.manage', 'configuration.billing.manage',
  'configuration.approvals.manage', 'configuration.users.manage', 'configuration.customers.manage', 'configuration.vendors.manage',
  // The setup guide. Not configuration.setup.migrate: it would let the token post while setup is locked.
  'configuration.setup.manage',
  'documents.journals.view', 'documents.journals.draft', 'documents.journals.issue',
  'documents.approvals.decide', 'documents.journal_templates.manage',
  'documents.sales.view', 'documents.sales.draft', 'documents.sales.issue',
  'documents.purchases.view', 'documents.purchases.draft', 'documents.purchases.issue',
  'documents.receipts.view', 'documents.receipts.draft', 'documents.receipts.issue',
  'documents.payments.view', 'documents.payments.draft', 'documents.payments.issue',
];

const { values: a } = parseArgs({
  options: {
    secret: { type: 'string' }, issuer: { type: 'string' }, audience: { type: 'string', default: 'cfp-api' },
    tenant: { type: 'string' }, sub: { type: 'string' }, name: { type: 'string', default: 'Dev User' },
    hours: { type: 'string', default: '8' }, roles: { type: 'string' },
  },
});
if (!a.secret || a.secret.length < 32 || !a.issuer) {
  console.error('--secret (32+ characters, the API\'s AUTH_DEV_SHARED_SECRET) and --issuer (AUTH_ISSUER) are required');
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const payload = {
  iss: a.issuer, aud: a.audience, sub: a.sub ?? randomUUID(), name: a.name, iat: now, exp: now + Number(a.hours) * 3600,
  ...(a.tenant ? { tenant_id: a.tenant } : {}),
  realm_access: { roles: a.roles ? a.roles.split(',').map((r) => r.trim()) : ALL },
};
const unsigned = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`;
const signature = createHmac('sha256', new TextEncoder().encode(a.secret)).update(unsigned).digest('base64url');
console.log(`${unsigned}.${signature}`);
