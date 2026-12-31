import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { signIn, watchForErrors } from "./helpers";

/**
 * Setup spec 7.10 from the screens: invoice 1,000, bank receipt 600 (unpaid 400), cash receipt 500
 * (400 matched, 100 left as advance), the advance matched later to a new invoice with no new
 * voucher, the 600 receipt reversed (600 unpaid again), and a match undone from the invoice page.
 * Invoices and the customer come from the API; the API script covers payments and approvals.
 */
const api = process.env.E2E_API_URL ?? "http://localhost:3010";
const run = randomUUID().slice(0, 5).toUpperCase();
const today = new Date().toISOString().slice(0, 10);
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.E2E_TOKEN}`, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
};
type Row = { id: string; [k: string]: unknown };
const items = <T,>(x: { items: T[] } | T[]) => (Array.isArray(x) ? x : x.items);

let branch: Row, customer: Row, bank: Row, cash: Row, service: Row, exempt: Row;
const invoice = async (rate: string) => {
  const d = await call<Row & { rowVersion: number }>("POST", "/v1/documents/sales-invoices", {
    documentDate: today, dueDate: today, branchId: branch.id, segmentId: branch.defaultSegmentId, partyId: customer.id, dateOfSupply: today,
    lines: [{ serviceId: service.id, quantity: "1", rate, taxCodeIds: [exempt.id] }],
  });
  return call<Row & { number: string }>("POST", `/v1/documents/sales-invoices/${d.id}/issue`, { rowVersion: d.rowVersion });
};
const vouchers = async () =>
  items(await call<{ items: Row[] }>("GET", `/v1/ledger/vouchers?from=${today}&to=${today}&limit=200`)).length;

test.beforeAll(async () => {
  await call("GET", "/v1/ledger/book");
  const me = (JSON.parse(Buffer.from(process.env.E2E_TOKEN!.split(".")[1]!, "base64url").toString()) as { sub: string }).sub.toLowerCase();
  const role = await call<Row>("POST", "/v1/configuration/roles", { code: `RCP${run}`, name: `Receipts ${run}` });
  await call("POST", "/v1/configuration/role-assignments", { principalId: me, roleId: role.id, scopeKind: "All", branchIds: [], nodeIds: [] });
  branch = items(await call<{ items: Row[] }>("GET", "/v1/configuration/branches"))[0]!;
  const accounts = await call<Row[]>("GET", "/v1/ledger/accounts");
  bank = accounts.find((a) => a.isBank)!;
  cash = accounts.find((a) => a.isCash)!;
  service = items(await call<{ items: Row[] }>("GET", "/v1/configuration/services"))[0]!;
  exempt = items(await call<{ items: Row[] }>("GET", "/v1/configuration/tax-codes")).find((c) => c.isExempt)!;
  customer = await call<Row>("POST", "/v1/configuration/customers", { code: `R${run}`, legalName: `Receipt Customer ${run}`, phone: "0771234567" });
});

async function newReceipt(page: Page, type: "bank" | "cash", amount: string) {
  await page.goto("/receipts");
  await page.getByRole("link", { name: `New ${type} receipt` }).first().click();
  await page.getByLabel("Customer search").fill(run);
  await page.getByLabel("Customer", { exact: true }).selectOption({ label: `R${run} · Receipt Customer ${run}` });
  const ledger = type === "bank" ? bank : cash;
  await page.getByLabel("Received Into").selectOption({ label: `${ledger.code} · ${ledger.name}` });
  await page.getByLabel("Amount Received").fill(amount);
  if (type === "bank") {
    await page.getByLabel("Payment Mode").selectOption({ label: "Bank Transfer" });
    await page.getByLabel("Reference Number").fill(`TRF-${run}`);
  } else {
    await expect(page.getByLabel("Payment Mode")).not.toHaveValue("");
  }
  await page.getByRole("combobox", { name: /^Branch/ }).selectOption({ value: branch.id });
}

async function issue(page: Page) {
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(/\/receipts\/[^/]+$/);
  await page.getByRole("button", { name: "Issue and Post" }).click();
  await expect(page.getByText("Posted as voucher")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^RECEIPT_/);
  return page.url();
}

const unpaid = (page: Page, amount: string) =>
  expect(page.locator("dl.details").filter({ hasText: "Unpaid" })).toContainText(new RegExp(`Unpaid\\s*${amount.replace(".", "\\.")}`));

test("receipts: match, advance, match later, reverse and undo from the screens", async ({ page }) => {
  const problems = watchForErrors(page);
  const a = await invoice("1000");
  await signIn(page);

  // Bank receipt 600 typed against the invoice: unpaid 400.
  await newReceipt(page, "bank", "600");
  await page.getByLabel(`Amount to match on ${a.number}`).fill("600");
  await expect(page.getByText("Matched 600.00. Left as advance 0.00.")).toBeVisible();
  const first = await issue(page);
  await page.goto(`/sales-invoices/${a.id}`);
  await unpaid(page, "400.00");

  // Cash receipt 500, oldest first: 400 matched, 100 left as advance, the invoice fully paid.
  await newReceipt(page, "cash", "500");
  await page.getByRole("button", { name: "Match oldest first" }).click();
  await expect(page.getByLabel(`Amount to match on ${a.number}`)).toHaveValue("400.00");
  await expect(page.getByText("Matched 400.00. Left as advance 100.00.")).toBeVisible();
  const second = await issue(page);
  await expect(page.getByText("Matched 400.00. Left as advance 100.00.")).toBeVisible();
  await page.goto(`/sales-invoices/${a.id}`);
  await unpaid(page, "0.00");
  await expect(page.getByRole("row", { name: /RECEIPT_/ })).toHaveCount(2);

  // The advance matched to a new invoice from the receipt's page: no new voucher.
  const b = await invoice("300");
  const before = await vouchers();
  await page.goto(second);
  await expect(page.getByRole("heading", { name: "Match the Advance" })).toBeVisible();
  await page.getByRole("button", { name: "Match oldest first" }).click();
  await expect(page.getByLabel(`Amount to match on ${b.number}`)).toHaveValue("100.00");
  await page.getByRole("button", { name: "Save Matches" }).click();
  await expect(page.getByText("Matched 500.00. Left as advance 0.00.")).toBeVisible();
  expect(await vouchers()).toBe(before);
  await page.goto(`/sales-invoices/${b.id}`);
  await unpaid(page, "200.00");

  // Undo that match from the invoice page, with a reason: unpaid 300 again.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo Match" }).click();
  await expect(page.getByText("Say why the match is undone")).toBeVisible();
  await page.getByLabel("Reason").fill("Matched to the wrong invoice");
  await page.getByRole("button", { name: "Undo Match" }).click();
  await unpaid(page, "300.00");

  // Reverse the 600 receipt: the first invoice shows 600 unpaid again.
  await page.goto(first);
  await page.getByRole("button", { name: "Reverse" }).click();
  await page.getByLabel("Reason").selectOption({ index: 1 });
  await page.getByRole("dialog").getByRole("button", { name: "Reverse" }).click();
  await expect(page.getByText(/Reversed by RV|Reversed by/)).toBeVisible();
  await page.goto(`/sales-invoices/${a.id}`);
  await unpaid(page, "600.00");

  // The customer list shows the unpaid total (600 + 300) and the advance left (100).
  await page.goto(`/customers?q=R${run}`);
  await expect(page.getByRole("row", { name: new RegExp(`R${run}.*900\\.00.*100\\.00`) })).toBeVisible();
  expect(problems).toEqual([]);
});
