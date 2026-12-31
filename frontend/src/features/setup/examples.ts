/**
 * The faint examples in empty fields (spec 3.4), by data-setup marker, for the country chosen in
 * step 1. Every person, company, tax number and phone number here is made up. An example is a
 * placeholder or a hint line only; it is never saved.
 */
type Country = 'LK' | 'NP';
type Pair = string | Partial<Record<Country, string>>;

const EXAMPLES: Record<string, Pair> = {
  // Step 1
  'company.name': { LK: 'Lanka Cargo (Private) Limited', NP: 'Himal Cargo Pvt. Ltd.' },
  'company.address': { LK: 'No. 25, Galle Road, Colombo 03', NP: 'Sinamangal, Kathmandu' },
  'company.taxRegistrationNo': { LK: '123456789 (TIN)', NP: '123456789 (PAN)' },
  'company.country': { LK: 'LK', NP: 'NP' },
  'company.registrationNo': { LK: 'PV 00123456', NP: '123456/080/081' },
  'company.phone': { LK: '+94 11 234 5678', NP: '+977 1 400 0000' },
  'company.email': 'accounts@example.com',
  // Step 2
  'books.name': { LK: 'Lanka Cargo (Private) Limited', NP: 'Himal Cargo Pvt. Ltd.' },
  // Step 3
  'fiscal-year.code': { LK: '2026/27', NP: '83-84' },
  'fiscal-year.start': { LK: '1 Apr 2026', NP: '17 Jul 2026' },
  'fiscal-year.end': { LK: '31 Mar 2027', NP: '16 Jul 2027' },
  // Step 4
  'segments.division-code': 'FUL',
  'segments.division-name': 'Fulfillment',
  'segments.code': 'FTL',
  'segments.name': 'Full Truck Load',
  // Step 5
  'branches.code': { LK: 'CMB', NP: 'KTM' },
  'branches.name': { LK: 'Colombo Head Office', NP: 'Sinamangal Head Office' },
  'branches.address': { LK: 'No. 25, Galle Road, Colombo 03', NP: 'Sinamangal, Kathmandu' },
  'branches.defaultSegmentId': 'FTL',
  'branches.taxRegistrationNo': { NP: "Leave empty to use the company's" },
  // Step 6
  'accounts.name': { LK: 'Commercial Bank Current Account', NP: 'Citizens Bank Fulfilment' },
  // Step 7
  'taxes.from': { LK: '1 Apr 2026', NP: '17 Jul 2026' },
  // Step 8
  'service-types.code': 'ECOM',
  'service-types.name': 'E-Commerce Delivery',
  'services.name': 'FTL Delivery Charges',
  'services.nodeId': 'FTL',
  'services.salesLedgerId': 'Delivery Charge Income',
  'services.defaultRate': '250.00',
  'services.unit': 'Trip',
  'services.description': 'Door-to-door parcel delivery',
  // Step 9
  'numbering.companyCode': { NP: 'UCC' },
  'numbering.branchCode': { LK: 'CMB' },
  // Step 10
  'reason-codes.name': 'Damaged in transit',
  'payment-modes.name': 'Fonepay QR',
  // Step 11
  'users.name': { LK: 'Nimal Perera', NP: 'Sita Sharma' },
  'users.email': { LK: 'nimal@example.com', NP: 'sita@example.com' },
  // Step 12
  'customers.code': 'CUST-001',
  'customers.legalName': { LK: 'Ceylon Retail (Pvt) Ltd', NP: 'Himal Retail Pvt. Ltd.' },
  'customers.taxId': '987654321',
  'customers.phone': { LK: '+94 81 222 3333', NP: '+977 61 520 000' },
  'customers.address': { LK: 'No. 10, Peradeniya Road, Kandy', NP: 'Lakeside, Pokhara' },
  'vendors.code': 'VEND-001',
  'vendors.legalName': { LK: 'Lanka Transport Services', NP: 'Kathmandu Transport Services' },
  'vendors.taxId': '876543210',
  'vendors.phone': { LK: '+94 91 222 4444', NP: '+977 1 550 0000' },
  'vendors.address': { LK: 'No. 5, Main Street, Galle', NP: 'Balaju, Kathmandu' },
};

/** The example for a marker in this country, as "e.g. …"; undefined when there is none. */
export function exampleFor(country: string | null | undefined, marker: string | undefined): string | undefined {
  if (!marker) return undefined;
  const e = EXAMPLES[marker];
  const text = typeof e === 'string' ? e : e?.[(country ?? '') as Country];
  return text ? `e.g. ${text}` : undefined;
}
