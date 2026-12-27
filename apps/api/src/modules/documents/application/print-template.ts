import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Mustache from 'mustache';

/** Printable kinds: a document type, or a sales invoice variant. */
export type PrintKind = 'TAX_INVOICE' | 'NON_TAX_INVOICE' | 'CREDIT_NOTE' | 'DEBIT_NOTE' | 'JOURNAL' | 'CONTRA';
export type PrintCountry = 'lk';
export type PrintLanguage = 'en' | 'si' | 'ta';

const FILE: Record<PrintKind, string> = {
  TAX_INVOICE: 'tax-invoice', NON_TAX_INVOICE: 'non-tax-invoice', CREDIT_NOTE: 'credit-note',
  DEBIT_NOTE: 'debit-note', JOURNAL: 'journal-voucher', CONTRA: 'journal-voucher',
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
