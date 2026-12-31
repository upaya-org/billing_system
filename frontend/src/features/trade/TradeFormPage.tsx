import { useCallback, useState, type FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { configurationApi } from "../../api/configuration";
import {
  tradeApi,
  type TradeDocument,
  type TradeDraftInput,
  type TradeKind,
  type TradeLineInput,
} from "../../api/documents";
import type { SubLedger } from "../../api/types";
import { Button } from "../../components/Button";
import { Checkbox, Field } from "../../components/Field";
import {
  Alert,
  ErrorAlert,
  Loading,
  PageHeader,
} from "../../components/Feedback";
import {
  LedgerSelect,
  BranchSelect,
  SegmentSelect,
  SubLedgerSelect,
} from "../../components/Pickers";
import { Card, Table } from "../../components/Surfaces";
import { useToast } from "../../components/Toast";
import { useAsync } from "../../hooks/useAsync";
import { useDocumentTitle } from "../../hooks/useDocumentTitle";
import { useMutation } from "../../hooks/useMutation";
import { isIsoDate, todayIso } from "../../lib/dates";
import { formatAmount, sumAmounts, toDecimal } from "../../lib/money";
import { useReference } from "../reference/ReferenceProvider";
import { KINDS } from "./kinds";

/**
 * Draft form for the four party documents. Invoices take a party and priced lines; notes pick
 * an issued original (or arrive with ?from=<id>) and say how much of each original line to credit.
 * The server prices every line and its tax; the form shows the amount before tax only.
 */
export default function TradeFormPage({ kind }: { kind: TradeKind }) {
  const { docId } = useParams();
  const existing = useAsync(
    useCallback(
      (s: AbortSignal) => tradeApi.get(kind, docId!, s),
      [kind, docId],
    ),
    Boolean(docId),
  );
  if (docId && !existing.data) {
    return existing.error ? (
      <ErrorAlert error={existing.error} onRetry={existing.reload} />
    ) : (
      <Loading label="Loading the draft…" />
    );
  }
  return <TradeForm key={docId ?? "new"} kind={kind} doc={existing.data} />;
}

interface LineState {
  key: string;
  serviceId: string;
  ledgerId: string;
  description: string;
  quantity: string;
  rate: string;
  discount: string;
  tax: string; // 'default' | 'none' | tax code id
  refLineId: string | null;
  sold?: string; // notes: the original quantity
}
const blankLine = (): LineState => ({
  key: crypto.randomUUID(),
  serviceId: "",
  ledgerId: "",
  description: "",
  quantity: "1",
  rate: "",
  discount: "",
  tax: "default",
  refLineId: null,
});
/** '1000.00000000' to '1000' for the inputs. */
const plain = (v: string | number) => toDecimal(String(v)).toFixed();
const taxChoice = (ids: string[]) =>
  ids.length === 0 ? "none" : ids.length === 1 ? ids[0]! : "default";

function TradeForm({
  kind,
  doc,
}: {
  kind: TradeKind;
  doc: TradeDocument | undefined;
}) {
  const info = KINDS[kind];
  const isNote = info.original !== null;
  const title = doc
    ? `Edit ${info.singular}`
    : `Create ${info.singular}`;
  useDocumentTitle(title);
  const navigate = useNavigate();
  const notify = useToast();
  const [params] = useSearchParams();
  const { branchById, scale, subLedgerTypes } = useReference();
  const partyTypeId =
    subLedgerTypes.find((t) => t.code === info.party)?.id ?? "";

  const [subtype, setSubtype] = useState(doc?.subtype ?? info.subtypes[0]!);
  const [documentDate, setDocumentDate] = useState(
    doc?.documentDate ?? todayIso(),
  );
  const [branchId, setBranchId] = useState(doc?.branchId ?? "");
  const [segmentId, setSegmentId] = useState(doc?.segmentId ?? "");
  const [party, setParty] = useState<SubLedger | null>(
    doc?.party
      ? {
          id: doc.party.id,
          code: doc.party.code ?? "",
          name: doc.party.name ?? "",
          typeId: partyTypeId,
          externalRef: null,
          active: true,
          hasPostings: false,
          rowVersion: 1,
        }
      : null,
  );
  const [dueDate, setDueDate] = useState(doc?.dueDate ?? "");
  const [dateOfSupply, setDateOfSupply] = useState(doc?.dateOfSupply ?? "");
  const [placeOfSupply, setPlaceOfSupply] = useState(doc?.placeOfSupply ?? "");
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState(
    doc?.supplierInvoiceNo ?? "",
  );
  const [cashSale, setCashSale] = useState(Boolean(doc?.cashBankLedgerId));
  const [cashBankLedgerId, setCashBankLedgerId] = useState(
    doc?.cashBankLedgerId ?? "",
  );
  const [paymentModeId, setPaymentModeId] = useState(doc?.paymentModeId ?? "");
  const [narration, setNarration] = useState(doc?.narration ?? "");
  const [externalReference, setExternalReference] = useState(
    doc?.externalReference ?? "",
  );
  const [originalId, setOriginalId] = useState(
    doc?.original?.id ?? params.get("from") ?? "",
  );
  const [reasonCodeId, setReasonCodeId] = useState(doc?.reason?.id ?? "");
  const [lines, setLines] = useState<LineState[]>(() =>
    doc && !isNote
      ? doc.lines.map((l) => ({
          key: l.id,
          serviceId: l.service?.id ?? "",
          ledgerId: l.service ? "" : l.account.id,
          description: l.description ?? "",
          quantity: plain(l.quantity),
          rate: plain(l.rate),
          discount: toDecimal(l.discount).isZero() ? "" : plain(l.discount),
          tax: taxChoice(l.taxes.map((t) => t.taxCodeId)),
          refLineId: null,
        }))
      : [blankLine()],
  );
  const [showErrors, setShowErrors] = useState(false);
  const update = (key: string, patch: Partial<LineState>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  // Masters for the lines and notes.
  const services = useAsync(
    useCallback(
      (s: AbortSignal) => configurationApi.list("services", {}, s),
      [],
    ),
    !isNote,
  );
  const taxCodes = useAsync(
    useCallback(
      (s: AbortSignal) => configurationApi.list("tax-codes", {}, s),
      [],
    ),
    !isNote,
  );
  const taxTypes = useAsync(
    useCallback(
      (s: AbortSignal) => configurationApi.list("tax-types", {}, s),
      [],
    ),
    !isNote,
  );
  const paymentModes = useAsync(
    useCallback(
      (s: AbortSignal) => configurationApi.list("payment-modes", {}, s),
      [],
    ),
    kind === "sales-invoices",
  );
  const reasons = useAsync(
    useCallback(
      (s: AbortSignal) => configurationApi.list("reason-codes", {}, s),
      [],
    ),
    isNote,
  );
  const originals = useAsync(
    useCallback(
      (s: AbortSignal) =>
        tradeApi.list(
          info.original ?? kind,
          { status: "Issued", limit: 200 },
          s,
        ),
      [info.original, kind],
    ),
    isNote && !doc,
  );
  const original = useAsync(
    useCallback(
      (s: AbortSignal) => tradeApi.get(info.original ?? kind, originalId, s),
      [info.original, kind, originalId],
    ),
    isNote && Boolean(originalId),
  );
  const activeServices = (services.data?.items ?? []).filter(
    (s) => s.active !== false,
  );
  const activeTaxCodes = (taxCodes.data?.items ?? []).filter(
    (t) => t.active !== false,
  );
  // Only the services of this invoice's segment, for every branch or this one (doc.line_problem).
  // ponytail: exact segment match; services under a sub-node of the segment need the node tree.
  const lineServices = (current: string) =>
    activeServices.filter(
      (s) =>
        s.id === current ||
        ((!segmentId || s.nodeId === segmentId) &&
          (!s.branchId || s.branchId === branchId)),
    );
  // The untaxed-line rule (0031): a sales invoice line needs a VAT-type code, exempt counts.
  const vatTypeId = (taxTypes.data?.items ?? []).find((t) => t.code === "VAT")?.id;
  const exemptCode = activeTaxCodes.find(
    (t) => t.taxTypeId === vatTypeId && t.isExempt === true,
  );
  const serverUntaxed = new Set((doc?.warnings ?? []).map((w) => w.lineNo));
  const untaxed = (l: LineState, i: number) => {
    if (kind !== "sales-invoices" || !vatTypeId) return false;
    if (l.tax === "none") return true;
    if (l.tax === "default")
      return serverUntaxed.has(i + 1) && doc?.lines[i]?.service?.id === l.serviceId;
    return activeTaxCodes.find((t) => t.id === l.tax)?.taxTypeId !== vatTypeId;
  };
  const reasonOptions = (reasons.data?.items ?? []).filter(
    (r) =>
      r.active !== false &&
      (r.appliesTo as string[] | undefined)?.includes(info.type),
  );

  // Notes: one row per original line; quantity 0 leaves it out.
  const [noteQty, setNoteQty] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (doc?.lines ?? [])
        .filter((l) => l.refLineId)
        .map((l) => [l.refLineId!, plain(l.quantity)]),
    ),
  );
  const [noteRate, setNoteRate] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (doc?.lines ?? [])
        .filter((l) => l.refLineId)
        .map((l) => [l.refLineId!, plain(l.rate)]),
    ),
  );

  const onBranch = (id: string) => {
    setBranchId(id);
    const fallback = branchById.get(id)?.defaultSegmentId;
    if (fallback && !segmentId) setSegmentId(fallback);
  };
  const onService = (line: LineState, serviceId: string) => {
    const s = activeServices.find((x) => x.id === serviceId);
    update(line.key, {
      serviceId,
      rate:
        line.rate ||
        (s?.defaultRate && !toDecimal(String(s.defaultRate)).isZero()
          ? plain(s.defaultRate as string)
          : ""),
    });
  };

  const lineNet = (l: LineState) =>
    toDecimal(l.quantity || "0")
      .times(toDecimal(l.rate || "0"))
      .minus(toDecimal(l.discount || "0"));
  const netPreview = isNote
    ? sumAmounts(
        (original.data?.lines ?? []).map((l) =>
          toDecimal(noteQty[l.id] || "0")
            .times(
              toDecimal(
                noteRate[l.id] ||
                  String(toDecimal(l.netAmount).dividedBy(l.quantity)),
              ),
            )
            .toFixed(),
        ),
      )
    : sumAmounts(lines.map((l) => lineNet(l).toFixed()));

  const errors: Record<string, string | undefined> = {
    documentDate: isIsoDate(documentDate) ? undefined : "Pick a date",
    branchId: isNote || branchId ? undefined : "Pick a branch",
    segmentId: isNote || segmentId ? undefined : "Pick a business segment",
    party:
      isNote || party ? undefined : `Pick a ${info.partyLabel.toLowerCase()}`,
    supplierInvoiceNo:
      kind !== "purchase-invoices" || supplierInvoiceNo.trim()
        ? undefined
        : "Enter the vendor invoice number",
    cashBankLedgerId:
      !cashSale || cashBankLedgerId
        ? undefined
        : "Pick the cash or bank ledger",
    originalId:
      !isNote || originalId
        ? undefined
        : `Pick the ${KINDS[info.original ?? kind].singular.toLowerCase()}`,
    reasonCodeId: !isNote || reasonCodeId ? undefined : "Pick a reason",
    lines: isNote
      ? Object.values(noteQty).some((q) => toDecimal(q || "0").greaterThan(0))
        ? undefined
        : "Enter a quantity on at least one line"
      : lines.every(
            (l) =>
              (l.serviceId || l.ledgerId) &&
              toDecimal(l.quantity || "0").greaterThan(0) &&
              l.rate !== "",
          )
        ? undefined
        : `Every line needs ${kind === "purchase-invoices" ? "a service or a ledger" : "a service"}, a quantity and a rate`,
  };
  const valid = Object.values(errors).every((e) => !e);

  const save = useMutation(
    useCallback(
      (body: TradeDraftInput, key: string) =>
        doc
          ? tradeApi.update(kind, doc.id, {
              ...body,
              rowVersion: doc.rowVersion,
            })
          : tradeApi.create(kind, body, key),
      [doc, kind],
    ),
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    const body: TradeDraftInput = {
      subtype,
      documentDate,
      branchId: isNote ? null : branchId,
      segmentId: isNote ? null : segmentId,
      partyId: isNote ? null : party!.id,
      refDocumentId: isNote ? originalId : null,
      reasonCodeId: isNote ? reasonCodeId : null,
      dueDate: dueDate || null,
      dateOfSupply: dateOfSupply || null,
      placeOfSupply: placeOfSupply.trim() || null,
      supplierInvoiceNo: supplierInvoiceNo.trim() || null,
      cashBankLedgerId: cashSale ? cashBankLedgerId : null,
      paymentModeId: kind === "sales-invoices" ? paymentModeId || null : null,
      narration: narration.trim() || null,
      externalReference: externalReference.trim() || null,
      lines: isNote
        ? (original.data?.lines ?? [])
            .filter((l) => toDecimal(noteQty[l.id] || "0").greaterThan(0))
            .map((l): TradeLineInput => ({
              serviceId: null,
              ledgerId: null,
              refLineId: l.id,
              description: null,
              quantity: noteQty[l.id]!,
              rate: noteRate[l.id] || null,
              discount: "0",
              taxCodeIds: null,
            }))
        : lines.map((l): TradeLineInput => ({
            serviceId: l.serviceId || null,
            ledgerId: l.serviceId ? null : l.ledgerId || null,
            refLineId: null,
            description: l.description.trim() || null,
            quantity: l.quantity,
            rate: l.rate,
            discount: l.discount || "0",
            taxCodeIds:
              l.tax === "default" ? null : l.tax === "none" ? [] : [l.tax],
          })),
    };
    const saved = await save.run(body);
    if (saved) {
      notify("Draft saved.");
      navigate(`/${kind}/${saved.id}`, { replace: true });
    }
  };

  if (doc && doc.status !== "Draft" && doc.status !== "Rejected") {
    return (
      <>
        <PageHeader title={title} />
        <Alert tone="warning">
          This document is {doc.status} and can no longer be edited.{" "}
          <Link to={`/${kind}/${doc.id}`}>Open it</Link>.
        </Alert>
      </>
    );
  }
  const err = (field: string) =>
    (showErrors ? errors[field] : undefined) ??
    save.error?.fieldErrors?.[field];

  return (
    <>
      <PageHeader
        title={title}
        back={
          doc
            ? { to: `/${kind}/${doc.id}`, label: doc.number ?? "Draft" }
            : { to: `/${kind}`, label: info.title }
        }
      >
        Saves a draft. The server prices the lines and the tax; you issue the
        document from its page, which posts the voucher.
      </PageHeader>
      <form onSubmit={submit} noValidate>
        <Card>
          <div className="form-grid">
            {isNote ? (
              <>
                <Field
                  label={KINDS[info.original!].singular}
                  error={err("originalId") ?? err("refDocumentId")}
                >
                  <select
                    value={originalId}
                    disabled={Boolean(doc)}
                    onChange={(e) => {
                      setOriginalId(e.target.value);
                      setNoteQty({});
                      setNoteRate({});
                    }}
                  >
                    <option value="">
                      {originals.loading
                        ? "Loading…"
                        : "Select an issued document"}
                    </option>
                    {originalId &&
                      !(originals.data?.items ?? []).some(
                        (o) => o.id === originalId,
                      ) && (
                        <option value={originalId}>
                          {original.data?.number ??
                            doc?.original?.number ??
                            originalId}
                        </option>
                      )}
                    {(originals.data?.items ?? []).map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.number} · {o.party?.name} ·{" "}
                        {formatAmount(o.total, scale)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label="Reason"
                  error={err("reasonCodeId")}
                  hint={
                    reasonOptions.length === 0 && !reasons.loading
                      ? "Add reason codes under Configurations > Billing > Reason Codes."
                      : undefined
                  }
                >
                  <select
                    value={reasonCodeId}
                    onChange={(e) => setReasonCodeId(e.target.value)}
                  >
                    <option value="">Select a reason</option>
                    {reasonOptions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {String(r.name)}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            ) : (
              <>
                <Field
                  label={info.partyLabel}
                  error={err("party") ?? err("partyId")}
                >
                  <SubLedgerSelect
                    typeId={partyTypeId}
                    value={party}
                    onChange={setParty}
                    aria-label={info.partyLabel}
                  />
                </Field>
                <Field label="Branch" error={err("branchId")}>
                  <BranchSelect value={branchId} onChange={onBranch} required />
                </Field>
                <Field label="Business Segment" error={err("segmentId")}>
                  <SegmentSelect
                    value={segmentId}
                    onChange={setSegmentId}
                    required
                  />
                </Field>
              </>
            )}
            <Field label="Type">
              <select
                value={subtype}
                onChange={(e) => setSubtype(e.target.value)}
              >
                {info.subtypes.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="Document Date" error={err("documentDate")}>
              <input
                type="date"
                value={documentDate}
                required
                onChange={(e) => setDocumentDate(e.target.value)}
              />
            </Field>
            {!isNote && (
              <Field label="Due Date">
                <input
                  type="date"
                  value={dueDate}
                  min={documentDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </Field>
            )}
            {kind === "sales-invoices" && (
              <>
                <Field label="Date of Supply" hint="Required on a tax invoice.">
                  <input
                    type="date"
                    value={dateOfSupply}
                    onChange={(e) => setDateOfSupply(e.target.value)}
                  />
                </Field>
                <Field label="Place of Supply">
                  <input
                    value={placeOfSupply}
                    maxLength={200}
                    onChange={(e) => setPlaceOfSupply(e.target.value)}
                  />
                </Field>
              </>
            )}
            {kind === "purchase-invoices" && (
              <Field
                label="Vendor Invoice Number"
                error={err("supplierInvoiceNo")}
              >
                <input
                  value={supplierInvoiceNo}
                  maxLength={60}
                  onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                />
              </Field>
            )}
            <Field label="Reference Number">
              <input
                value={externalReference}
                maxLength={100}
                onChange={(e) => setExternalReference(e.target.value)}
              />
            </Field>
            <Field label="Remarks" className="span-2">
              <input
                value={narration}
                maxLength={1000}
                onChange={(e) => setNarration(e.target.value)}
              />
            </Field>
            {kind === "sales-invoices" && (
              <Field label="Payment" error={err("cashBankLedgerId")}>
                <Checkbox
                  label="Paid now (cash sale)"
                  checked={cashSale}
                  onChange={setCashSale}
                />
                {cashSale && (
                  <LedgerSelect
                    value={cashBankLedgerId}
                    onChange={setCashBankLedgerId}
                    filter={(a) => a.isCash || a.isBank}
                    placeholder="Cash or bank ledger"
                    aria-label="Cash or bank ledger"
                  />
                )}
              </Field>
            )}
            {kind === "sales-invoices" && (
              <Field
                label="Payment Mode"
                hint="Printed on the invoice. Empty prints every active mode."
                error={err("paymentModeId")}
              >
                <select
                  value={paymentModeId}
                  onChange={(e) => setPaymentModeId(e.target.value)}
                >
                  <option value="">Not chosen</option>
                  {(paymentModes.data?.items ?? [])
                    .filter((m) => m.active !== false || m.id === paymentModeId)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {String(m.name)}
                      </option>
                    ))}
                </select>
              </Field>
            )}
          </div>
        </Card>

        <Card title="Lines">
          {isNote ? (
            original.data ? (
              <Table className="lines-table">
                <thead>
                  <tr>
                    <th scope="col">Original Line</th>
                    <th scope="col" className="num">
                      Sold
                    </th>
                    <th scope="col" className="num">
                      Net Unit Price
                    </th>
                    <th scope="col" className="num">
                      Quantity to Credit
                    </th>
                    <th scope="col" className="num">
                      Rate (Optional)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {original.data.lines.map((l) => (
                    <tr key={l.id}>
                      <td>
                        {l.service?.name ??
                          `${l.account.code} · ${l.account.name}`}
                        {l.description && (
                          <div className="muted small">{l.description}</div>
                        )}
                      </td>
                      <td className="num">{plain(l.quantity)}</td>
                      <td className="num">
                        {formatAmount(
                          toDecimal(l.netAmount).dividedBy(l.quantity),
                          scale,
                        )}
                      </td>
                      <td className="num">
                        <input
                          inputMode="decimal"
                          className="amount"
                          value={noteQty[l.id] ?? ""}
                          placeholder="0"
                          aria-label={`Quantity to credit, line ${l.lineNo}`}
                          onChange={(e) =>
                            setNoteQty({ ...noteQty, [l.id]: e.target.value })
                          }
                        />
                      </td>
                      <td className="num">
                        <input
                          inputMode="decimal"
                          className="amount"
                          value={noteRate[l.id] ?? ""}
                          placeholder="original"
                          aria-label={`Rate, line ${l.lineNo}`}
                          onChange={(e) =>
                            setNoteRate({ ...noteRate, [l.id]: e.target.value })
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <p className="muted">
                {original.loading
                  ? "Loading the original…"
                  : "Pick the original document to see its lines."}
              </p>
            )
          ) : (
            <Table className="lines-table trade-lines">
              <thead>
                <tr>
                  <th scope="col">SN</th>
                  <th scope="col">
                    {kind === "purchase-invoices"
                      ? "Service or Ledger"
                      : "Service"}{" "}
                    and Description
                  </th>
                  <th scope="col" className="num">
                    Quantity
                  </th>
                  <th scope="col" className="num">
                    Rate
                  </th>
                  <th scope="col" className="num">
                    Line Discount
                  </th>
                  <th scope="col">Tax</th>
                  <th scope="col" className="num">
                    Amount
                  </th>
                  <th scope="col">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.key}>
                    <td>{i + 1}</td>
                    <td>
                      <div className="trade-line-item">
                        <select
                          value={l.serviceId}
                          aria-label={`Line ${i + 1} service`}
                          onChange={(e) => onService(l, e.target.value)}
                        >
                          <option value="">
                            {kind === "purchase-invoices"
                              ? "No service: pick a ledger"
                              : "Select a service"}
                          </option>
                          {lineServices(l.serviceId).map((s) => (
                            <option key={s.id} value={s.id}>
                              {String(s.name)}
                            </option>
                          ))}
                        </select>
                        {kind === "purchase-invoices" && !l.serviceId && (
                          <LedgerSelect
                            value={l.ledgerId}
                            onChange={(ledgerId) => update(l.key, { ledgerId })}
                            filter={(a) =>
                              !a.subLedgerTypeId && !a.isCash && !a.isBank
                            }
                            placeholder="Expense or asset ledger"
                            aria-label={`Line ${i + 1} ledger`}
                          />
                        )}
                        <input
                          value={l.description}
                          maxLength={2000}
                          placeholder="Description (optional)"
                          aria-label={`Line ${i + 1} description`}
                          onChange={(e) =>
                            update(l.key, { description: e.target.value })
                          }
                        />
                      </div>
                    </td>
                    <td className="num">
                      <input
                        inputMode="decimal"
                        className="amount"
                        value={l.quantity}
                        aria-label={`Line ${i + 1} quantity`}
                        onChange={(e) =>
                          update(l.key, { quantity: e.target.value })
                        }
                      />
                    </td>
                    <td className="num">
                      <input
                        inputMode="decimal"
                        className="amount"
                        value={l.rate}
                        aria-label={`Line ${i + 1} rate`}
                        onChange={(e) =>
                          update(l.key, { rate: e.target.value })
                        }
                      />
                    </td>
                    <td className="num">
                      <input
                        inputMode="decimal"
                        className="amount"
                        value={l.discount}
                        placeholder="0"
                        aria-label={`Line ${i + 1} discount`}
                        onChange={(e) =>
                          update(l.key, { discount: e.target.value })
                        }
                      />
                    </td>
                    <td>
                      <select
                        value={l.tax}
                        aria-label={`Line ${i + 1} tax`}
                        onChange={(e) => update(l.key, { tax: e.target.value })}
                      >
                        <option value="default">Service default</option>
                        <option value="none">No tax</option>
                        {activeTaxCodes.map((t) => (
                          <option key={t.id} value={t.id}>
                            {String(t.name)}
                          </option>
                        ))}
                      </select>
                      {untaxed(l, i) && (
                        <div className="field-error small" role="status">
                          No VAT code: this line can't be issued.{" "}
                          {exemptCode && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => update(l.key, { tax: exemptCode.id })}
                            >
                              Mark exempt
                            </Button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="num">{formatAmount(lineNet(l), scale)}</td>
                    <td className="row-actions">
                      {lines.length > 1 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove line ${i + 1}`}
                          onClick={() =>
                            setLines(lines.filter((x) => x.key !== l.key))
                          }
                        >
                          ×
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="row-total">
                  <td colSpan={6}>
                    <Button
                      size="sm"
                      onClick={() => setLines([...lines, blankLine()])}
                    >
                      Add line
                    </Button>
                  </td>
                  <td className="num">{formatAmount(netPreview, scale)}</td>
                  <td />
                </tr>
              </tfoot>
            </Table>
          )}
          <p className="muted small">
            Sub Total: {formatAmount(netPreview, scale)}. Tax and the
            total are worked out by the server when you save, on the rates in
            force on the document date
            {isNote ? " of the original" : ""}.
          </p>
        </Card>

        {showErrors && errors.lines && (
          <Alert tone="error">{errors.lines}</Alert>
        )}
        <ErrorAlert error={save.error} />
        <div className="actions sticky-actions">
          <Button type="submit" variant="primary" disabled={save.pending}>
            {save.pending ? "Saving…" : "Save Draft"}
          </Button>
        </div>
      </form>
    </>
  );
}
