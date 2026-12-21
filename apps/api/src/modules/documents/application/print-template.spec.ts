// Run: npx tsx --test src/modules/documents/application/print-template.spec.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrintKind, PrintLanguage, renderPrint } from './print-template';

const party = { name: 'Alliance Finance Co. Plc', address: '84 Ward Place\nColombo 07', taxIdLabel: "Supplier's TIN", taxId: '124003261', phone: '011 2673673' };
const sales = {
  doc: {
    number: '26JUN_ADET_00001', date: '06/30/2026', dateOfSupply: '06/29/2026', currency: 'Rs.',
    amountInWords: 'LKR One Hundred Eighteen only.', paymentModes: 'Cash / Cheque', reason: 'Return',
  },
  supplier: party, purchaser: { ...party, name: 'Buyer <Pvt> Ltd', taxIdLabel: "Purchaser's TIN" },
  original: { number: '26JUN_ADET_00001', date: '06/30/2026' },
  lines: [{ reference: 'R1', description: 'Service fee', quantity: '1', unitPrice: '100.00', amount: '100.00' }],
  totals: [{ label: 'Total Value of Supply', amount: '100.00' }, { label: 'VAT Amount (Total Value of Supply @ 18%)', amount: '18.00' },
    { label: 'Total Amount including VAT', amount: '118.00', grand: true }],
  print: { note: '', printedBy: 'cashier1', printedAt: '06/30/2026 10:15' },
};
const journal = {
  doc: { number: 'JV_26DEC_KTM_2', date: '12/18/2026', currency: 'Rs.', segment: 'Leasing', status: 'Issued',
    totalDebit: '500.00', totalCredit: '500.00', preparedBy: 'acc1', approvedBy: 'appr1', issuedAt: '12/18/2026' },
  company: { name: 'Alliance Finance Co. Plc', branch: 'Head Office' },
  lines: [{ accountCode: '1101', accountName: 'Cash', debit: '500.00', credit: '' }, { accountCode: '4101', accountName: 'Fees', debit: '', credit: '500.00' }],
  print: { note: '' },
};

const kinds: PrintKind[] = ['TAX_INVOICE', 'NON_TAX_INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'JOURNAL', 'CONTRA'];
const langs: PrintLanguage[] = ['en', 'si', 'ta'];

test('every kind renders in every language with no unfilled label', () => {
  for (const kind of kinds) for (const lang of langs) {
    const { html, css } = renderPrint('lk', lang, kind, kind === 'JOURNAL' || kind === 'CONTRA' ? journal : sales);
    assert.ok(css.includes('@page'));
    assert.ok(!html.includes('{{'), `${kind}/${lang}: unrendered tag`);
    assert.ok(html.includes(`lang="${lang}"`), `${kind}/${lang}: lang`);
    assert.doesNotMatch(html, /<(th|h2|span class="label")>\s*<\//, `${kind}/${lang}: empty label (missing key)`);
  }
});

test('tax invoice: gazette title, values escaped, VAT column; non-tax has no VAT wording', () => {
  const tax = renderPrint('lk', 'en', 'TAX_INVOICE', sales).html;
  assert.match(tax, /<h1 class="title">TAX INVOICE<\/h1>/);
  assert.ok(tax.includes('Tax Invoice No.') && tax.includes('Amount Excluding VAT (Rs.)'));
  assert.ok(tax.includes('Buyer &lt;Pvt&gt; Ltd'));
  const nonTax = renderPrint('lk', 'en', 'NON_TAX_INVOICE', { ...sales, totals: [{ label: 'Total', amount: '100.00', grand: true }] }).html;
  assert.match(nonTax, /<h1 class="title">INVOICE<\/h1>/);
  assert.ok(!/VAT|Tax Invoice/.test(nonTax.replace(/<!--[\s\S]*?-->/, '')));
});

test('doc spec title overrides the label default; Sinhala labels used', () => {
  const html = renderPrint('lk', 'si', 'TAX_INVOICE', { ...sales, doc: { ...sales.doc, title: 'TAX INVOICE' } }).html;
  assert.match(html, /<h1 class="title">TAX INVOICE<\/h1>/);
  assert.ok(html.includes('සැපයුම්කරු'));
});
