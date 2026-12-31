// Run: npx tsx --test src/modules/documents/application/print-template.spec.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amountInWords, printAmount, printDate, PrintKind, PrintLanguage, renderPrint, renderPrintPage } from './print-template';

const party = { name: 'Alliance Finance Co. Plc', address: '84 Ward Place\nColombo 07', taxId: '124003261 - 7000', phone: '011 2673673' };
const sales = {
  doc: {
    number: '26JUN_ADET_00001', date: '06/30/2026', dateOfSupply: '06/29/2026', currency: 'Rs.',
    amountInWords: 'LKR One Hundred Eighteen only.', paymentModes: 'Cash / Cheque / Bank Transfer', reason: 'Return', netTotal: '100.00',
  },
  supplier: party, purchaser: { ...party, name: 'Buyer <Pvt> Ltd' },
  original: { number: '26JUN_ADET_00001', date: '06/30/2026', vendor: false },
  lines: [{ reference: 'R1', description: 'Service fee', quantity: '1', unitPrice: '100.00', amount: '100.00' }],
  taxes: [
    { label: 'SSCL', rate: '2.5', amount: '0.00', runningTotal: '100.00', last: false },
    { label: 'VAT', rate: '18', amount: '18.00', runningTotal: '118.00', last: true },
  ],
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

test('invoices and notes print the sample layout: title, parties, SSCL then VAT with running totals', () => {
  const tax = renderPrint('lk', 'en', 'TAX_INVOICE', sales).html;
  assert.match(tax, /<h1 class="title">TAX INVOICE<\/h1>/);
  for (const text of ['Tax Invoice No.: <b>26JUN_ADET_00001</b>', 'Supplier&#39;s TIN: <b>124003261 - 7000</b>', 'Purchaser&#39;s Name: <b>Buyer &lt;Pvt&gt; Ltd</b>',
    'Date of Supply: <b>06&#x2F;29&#x2F;2026</b>', 'Amount Excluding VAT (Rs.)', 'SSCL Amount (Total Value of Supply @ 2.5%)',
    'VAT Amount (Total Value of Supply @ 18%)', 'Total Amount including VAT:', 'LKR One Hundred Eighteen only.', 'Cash &#x2F; Cheque &#x2F; Bank Transfer']) {
    assert.ok(tax.includes(text), text);
  }
  // The rule lines sit around every running total but the last.
  assert.equal((tax.match(/class="sub"/g) ?? []).length, 1);
  const titles: [PrintKind, string, string][] = [['NON_TAX_INVOICE', 'Invoice', 'Invoice No.'], ['CREDIT_NOTE', 'CREDIT NOTE', 'Original Invoice No.'], ['DEBIT_NOTE', 'DEBIT NOTE', 'Original Invoice No.']];
  for (const [kind, title, label] of titles) {
    const html = renderPrint('lk', 'en', kind, sales).html;
    assert.match(html, new RegExp(`<h1 class="title">${title}</h1>`), kind);
    assert.ok(html.includes(label), `${kind}: ${label}`);
  }
  const debit = renderPrint('lk', 'en', 'DEBIT_NOTE', { ...sales, original: { ...sales.original, vendor: true } }).html;
  assert.ok(debit.includes('Supplier&#39;s Invoice No.') && !debit.includes('Original Invoice No.'));
});

test('a compound VAT says it is charged on the total including SSCL (S8)', () => {
  const taxes = [sales.taxes[0]!, { ...sales.taxes[1]!, amount: '18.45', runningTotal: '120.95', compoundOf: 'SSCL' }];
  const html = renderPrint('lk', 'en', 'TAX_INVOICE', { ...sales, taxes }).html;
  assert.ok(html.includes('VAT Amount (Total Value of Supply including SSCL @ 18%)'));
  assert.ok(html.includes('SSCL Amount (Total Value of Supply @ 2.5%)'));
});

test('amount in words', () => {
  assert.equal(amountInWords('118.00', 'LKR'), 'LKR One Hundred Eighteen only.');
  assert.equal(amountInWords('100.00', 'LKR'), 'LKR One Hundred only.');
  assert.equal(amountInWords('1234567.05', 'LKR'), 'LKR One Million Two Hundred Thirty Four Thousand Five Hundred Sixty Seven and Cents Five only.');
  assert.equal(amountInWords('2000000.50', 'LKR'), 'LKR Two Million and Cents Fifty only.');
  assert.equal(amountInWords('0.00', 'LKR'), 'LKR Zero only.');
});

test('doc spec title overrides the label default; Sinhala labels used', () => {
  const html = renderPrint('lk', 'si', 'TAX_INVOICE', { ...sales, doc: { ...sales.doc, title: 'TAX INVOICE' } }).html;
  assert.match(html, /<h1 class="title">TAX INVOICE<\/h1>/);
  assert.ok(html.includes('සැපයුම්කරු'));
});

test('print formats: MM/DD/YYYY, grouped amounts, inlined stylesheet', () => {
  assert.equal(printDate('2026-06-30'), '06/30/2026');
  assert.equal(printDate(null), '');
  assert.equal(printAmount('1234567.50'), '1,234,567.50');
  assert.equal(printAmount('-1000.00'), '-1,000.00');
  assert.equal(printAmount('999.99'), '999.99');
  assert.equal(printAmount('12'), '12');
  const page = renderPrintPage('lk', 'en', 'TAX_INVOICE', sales);
  assert.ok(page.includes('<style>') && page.includes('@page') && !page.includes('print.css'));
});
