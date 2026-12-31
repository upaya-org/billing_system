import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { signIn, watchForErrors } from "./helpers";

/**
 * Sales invoice, credit note against it, purchase invoice, debit note against it: all drafted in the
 * screens and issued, each checked against the voucher it posts. Masters come from the API first.
 */
const api = process.env.E2E_API_URL ?? "http://localhost:3010";
const run = randomUUID().slice(0, 5).toUpperCase();
const call = async <T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> => {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.E2E_TOKEN}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok)
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
};
type Row = { id: string; code?: string; [k: string]: unknown };

let branch: Row;
const names = {
  customer: `Customer ${run}`,
  vendor: `Vendor ${run}`,
  service: `Freight ${run}`,
  vat: `VAT 18% ${run}`,
  reason: `Goods returned ${run}`,
};

test.beforeAll(async () => {
  const year = new Date().getUTCFullYear();
  // Issuing creates an open item, which only users whose role covers the branch may see.
  await call("GET", "/v1/ledger/book"); // registers the e2e principal
  const me = {
    id: (
      JSON.parse(
        Buffer.from(
          process.env.E2E_TOKEN!.split(".")[1]!,
          "base64url",
        ).toString(),
      ) as { sub: string }
    ).sub.toLowerCase(),
  };
  const role = await call<Row>("POST", "/v1/configuration/roles", {
    code: `ACC${run}`,
    name: `Accountant ${run}`,
  });
  await call("POST", "/v1/configuration/role-assignments", {
    principalId: me.id,
    roleId: role.id,
    scopeKind: "All",
    branchIds: [],
    nodeIds: [],
  });
  const accounts = await call<Row[]>("GET", "/v1/ledger/accounts");
  const acc = (code: string) => accounts.find((a) => a.code === code)!.id;
  branch = (await call<{ items: Row[] }>("GET", "/v1/configuration/branches"))
    .items[0]!;
  const series = await call<Row[]>("GET", "/v1/ledger/number-series");
  for (const voucherType of [
    "SALES_INVOICE",
    "CREDIT_NOTE",
    "PURCHASE_INVOICE",
    "DEBIT_NOTE",
  ]) {
    if (
      series.some(
        (s) => s.voucherType === voucherType && s.branchId === branch.id,
      )
    )
      continue;
    await call("POST", "/v1/ledger/number-series", {
      voucherType,
      branchId: branch.id,
      fiscalYearId: null,
      name: `${voucherType} ${branch.code}`,
      pattern: `${voucherType.slice(0, 2)}_{BRANCH}_{SEQ}`,
      seqPadding: 0,
      restartCycle: "Never",
      maxLength: 40,
    });
  }
  const types = await call<{ items: Row[] }>(
    "GET",
    "/v1/configuration/tax-types",
  );
  const vatType =
    types.items.find((t) => t.code === "VAT") ??
    (await call<Row>("POST", "/v1/configuration/tax-types", {
      code: "VAT",
      label: "VAT",
      applicationPoint: "Document",
    }));
  const vat = await call<Row>("POST", "/v1/configuration/tax-codes", {
    slug: `vat-${run.toLowerCase()}`,
    name: names.vat,
    printLabel: "VAT",
    taxTypeId: vatType.id,
    calcOrder: 1,
    outputLedgerId: acc("2102"),
    inputLedgerId: acc("1105"),
  });
  await call("POST", "/v1/configuration/tax-rates", {
    taxCodeId: vat.id,
    rate: "18",
    effectiveFrom: `${year}-01-01`,
  });
  const serviceType = await call<Row>(
    "POST",
    "/v1/configuration/service-types",
    { code: `T${run}`, name: `Freight ${run}` },
  );
  await call("POST", "/v1/configuration/services", {
    nodeId: branch.defaultSegmentId,
    name: names.service,
    typeId: serviceType.id,
    defaultRate: "1000",
    salesLedgerId: acc("4101"),
    salesReturnLedgerId: acc("4102"),
    purchaseLedgerId: acc("5101"),
  });
  const subTypes = await call<Row[]>("GET", "/v1/ledger/sub-ledger-types");
  const typeId = (code: string) => subTypes.find((t) => t.code === code)!.id;
  await call("POST", "/v1/ledger/sub-ledgers", {
    typeId: typeId("CUSTOMER"),
    code: `C${run}`,
    name: names.customer,
  });
  await call("POST", "/v1/ledger/sub-ledgers", {
    typeId: typeId("VENDOR"),
    code: `V${run}`,
    name: names.vendor,
  });
  await call("POST", "/v1/configuration/reason-codes", {
    code: `R${run}`,
    name: names.reason,
    appliesTo: ["CREDIT_NOTE", "DEBIT_NOTE"],
  });
});

async function pickParty(page: Page, label: string, name: string) {
  await page.getByLabel(`${label} Ledger search`).fill(run);
  await page
    .getByLabel(`${label} Ledger`, { exact: true })
    .selectOption({ label: `${label[0]}${run} · ${name}` });
}

async function issueAndOpenVoucher(page: Page, prefix: string) {
  await page.getByRole("button", { name: "Issue and Post" }).click();
  const posted = page.getByText("Posted as voucher");
  await expect(posted).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    new RegExp(`^${prefix}_`),
  );
  return page.url();
}

test("sales invoice, credit note, purchase invoice and debit note from the screens", async ({
  page,
}) => {
  const problems = watchForErrors(page);
  await signIn(page);

  // Sales invoice: 2 x 1,000 less 100 = 1,900 + VAT 342 = 2,242.
  await page.goto("/sales-invoices/new");
  await pickParty(page, "Customer", names.customer);
  await page.getByLabel("Branch").selectOption({ value: branch.id });
  await expect(page.getByLabel("Business Segment")).toHaveValue(/.+/);
  // A Sri Lankan tax invoice needs its date of supply (0032, BL047).
  await page
    .getByLabel("Date of Supply")
    .fill(new Date().toISOString().slice(0, 10));
  await page
    .getByLabel("Line 1 service")
    .selectOption({ label: names.service });
  await expect(page.getByLabel("Line 1 rate")).toHaveValue("1000");
  await page.getByLabel("Line 1 quantity").fill("2");
  await page.getByLabel("Line 1 discount").fill("100");
  await page.getByLabel("Line 1 tax").selectOption({ label: names.vat });
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(/\/sales-invoices\/[^/]+$/);
  await expect(
    page.getByRole("row", { name: /^Total 2,242\.00/ }),
  ).toBeVisible();
  const invoiceUrl = await issueAndOpenVoucher(page, "SA");

  // Credit note from the invoice page: return 1 of the 2 at the net unit price 950, VAT 171.
  await page.getByRole("link", { name: "Create Credit Note" }).click();
  await expect(page.getByText(names.service)).toBeVisible();
  await page.getByLabel("Reason").selectOption({ label: names.reason });
  await page.getByLabel("Quantity to credit, line 1").fill("1");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(/\/credit-notes\/[^/]+$/);
  await expect(
    page.getByRole("row", { name: /^Total 1,121\.00/ }),
  ).toBeVisible();
  await issueAndOpenVoucher(page, "CR");
  await page.getByRole("link", { name: /^SA_/ }).first().click();
  await expect(page).toHaveURL(invoiceUrl);

  // Purchase invoice: a service line plus a rent line straight to a ledger; 500 + 90 + 300 = 890.
  await page.goto("/purchase-invoices/new");
  await pickParty(page, "Vendor", names.vendor);
  await page.getByLabel("Branch").selectOption({ value: branch.id });
  await page.getByLabel("Vendor Invoice Number").fill(`INV-${run}`);
  await page
    .getByLabel("Line 1 service")
    .selectOption({ label: names.service });
  await page.getByLabel("Line 1 rate").fill("500");
  await page.getByLabel("Line 1 tax").selectOption({ label: names.vat });
  await page.getByRole("button", { name: "Add line" }).click();
  await page.getByLabel("Line 2 ledger").selectOption({ label: "5301 · Rent" });
  await page.getByLabel("Line 2 rate").fill("300");
  await page.getByLabel("Line 2 tax").selectOption("none");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(/\/purchase-invoices\/[^/]+$/);
  await expect(page.getByRole("row", { name: /^Total 890\.00/ })).toBeVisible();
  await issueAndOpenVoucher(page, "PU");

  // Debit note: send back the service line, 500 + 90.
  await page.getByRole("link", { name: "Create Debit Note" }).click();
  await page.getByLabel("Reason").selectOption({ label: names.reason });
  await page.getByLabel("Quantity to credit, line 1").fill("1");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("row", { name: /^Total 590\.00/ })).toBeVisible();
  await issueAndOpenVoucher(page, "DE");

  await page.goto("/sales-invoices");
  await expect(
    page.getByRole("row", { name: new RegExp(names.customer) }).first(),
  ).toBeVisible();
  expect(problems).toEqual([]);
});
