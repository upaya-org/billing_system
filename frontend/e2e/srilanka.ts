/**
 * Sri Lanka seed values for the e2e books (docs/srilanka_mandate.md): LKR, Asia/Colombo,
 * fiscal year 1 April to 31 March, 9-digit TIN, VAT 18%. Registration no., TIN, address and phones are placeholders, not the company's real details.
 */
export const LK = {
  company: {
    name: 'Alliance Finance Private Limited',
    registrationNo: 'PV 00123456',
    address: 'No. 25, Galle Road, Colombo 03',
    taxRegistrationNo: '123456789', // TIN, 9 digits
    phone: '+94 77 123 4567',
    landline: '+94 11 234 5678',
    billPrefix: 'E2E',
    country: 'LK',
    baseCurrency: 'LKR',
    timezone: 'Asia/Colombo',
    calendar: 'GREGORIAN',
  },
  books: { name: 'E2E Books', baseCurrency: 'LKR', loadBaseChart: true },
  segment: { code: 'RET', name: 'Retail' },
  branch: { code: 'CMB', name: 'Colombo' },
  vatRate: '18',
} as const;

/** The Sri Lanka fiscal year (1 April to 31 March) that holds today. */
export function lkFiscalYear(today = new Date()) {
  const start = today.getMonth() < 3 ? today.getFullYear() - 1 : today.getFullYear();
  return { code: `FY${start}-${String(start + 1).slice(2)}`, startDate: `${start}-04-01`, endDate: `${start + 1}-03-31` };
}
