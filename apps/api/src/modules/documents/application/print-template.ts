import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Mustache from 'mustache';

/** Printable kinds: a document type, or a sales invoice variant. */
export type PrintKind = 'TAX_INVOICE' | 'NON_TAX_INVOICE' | 'CREDIT_NOTE' | 'DEBIT_NOTE' | 'JOURNAL' | 'CONTRA' | 'RECEIPT' | 'PAYMENT';
export type PrintCountry = 'lk';
export type PrintLanguage = 'en' | 'si' | 'ta';

// Invoices and notes share one layout (the company's sample templates); only the title and number label differ.
const FILE: Record<PrintKind, string> = {
  TAX_INVOICE: 'invoice', NON_TAX_INVOICE: 'invoice', CREDIT_NOTE: 'invoice',
  DEBIT_NOTE: 'invoice', JOURNAL: 'journal-voucher', CONTRA: 'journal-voucher',
  RECEIPT: 'receipt', PAYMENT: 'receipt', // not a tax invoice layout (setup spec 7.9)
};

// apps/api/templates, from src/ (tsx) or dist/src/ (built).
const ROOT = [join(__dirname, '..', '..', '..', '..', 'templates'), join(__dirname, '..', '..', '..', '..', '..', 'templates')]
  .find((d) => existsSync(join(d, 'print.css')))!;

interface Labels { titles: Record<string, string>; numberLabels: Record<string, string>; [key: string]: unknown }

/**
 * Fills a print template with ready-to-print data (templates/README.md). Returns the HTML and the
 * shared stylesheet; send both to Gotenberg as index.html and print.css.
 * The title and number label default to the language's labels; the pack's doc spec may override them.
 */
export function renderPrint(
  country: PrintCountry, lang: PrintLanguage, kind: PrintKind, data: { doc: Record<string, unknown>; [key: string]: unknown },
): { html: string; css: string } {
  // ponytail: files are read on every render; cache them if printing becomes hot.
  const template = readFileSync(join(ROOT, country, `${FILE[kind]}.html`), 'utf8');
  const t = JSON.parse(readFileSync(join(ROOT, country, `${lang}.json`), 'utf8')) as Labels;
  const doc = { title: t.titles[kind], numberLabel: t.numberLabels[kind], ...data.doc };
  return { html: Mustache.render(template, { ...data, doc, t, lang }), css: readFileSync(join(ROOT, 'print.css'), 'utf8') };
}

/** The filled template as one self-contained page: the stylesheet inlined, for a browser or Gotenberg. */
export function renderPrintPage(...args: Parameters<typeof renderPrint>): string {
  const { html, css } = renderPrint(...args);
  return html.replace('<link rel="stylesheet" href="print.css">', () => `<style>${css}</style>`);
}

/** '2026-06-30' to '06/30/2026' (Sri Lanka print format, SL-10). */
export function printDate(iso: string | null): string {
  return iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '';
}

/** '1234567.50' to '1,234,567.50'. The string is already rounded; this only groups digits. */
export function printAmount(fixed: string): string {
  const [whole = '', fraction] = fixed.split('.');
  return whole.replace(/\B(?=(\d{3})+$)/g, ',') + (fraction === undefined ? '' : `.${fraction}`);
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const SCALES = ['', ' Thousand', ' Million', ' Billion', ' Trillion'];

function belowThousand(n: number): string {
  const rest = n % 100;
  const tail = rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? ` ${ONES[rest % 10]}` : ''}`;
  return [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', tail].filter(Boolean).join(' ');
}

function words(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  for (let i = 0; n > 0; i++, n = Math.floor(n / 1000)) {
    if (n % 1000) parts.unshift(belowThousand(n % 1000) + SCALES[i]);
  }
  return parts.join(' ');
}

/** '118.50' to 'LKR One Hundred Eighteen and Cents Fifty only.' (SL-15). English only for now. */
export function amountInWords(fixed: string, currency: string): string {
  const [whole = '0', fraction = ''] = fixed.replace('-', '').split('.');
  const cents = Number(fraction.padEnd(2, '0').slice(0, 2));
  return `${currency} ${words(Number(whole))}${cents ? ` and Cents ${words(cents)}` : ''} only.`;
}
