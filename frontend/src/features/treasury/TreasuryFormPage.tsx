import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { configurationApi } from "../../api/configuration";
import { treasuryApi, type TreasuryDocument, type TreasuryDraftInput, type TreasuryKind } from "../../api/documents";
import type { Account, SubLedger } from "../../api/types";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { Alert, ErrorAlert, Loading, PageHeader } from "../../components/Feedback";
import { BranchSelect, LedgerSelect, SegmentSelect, SubLedgerSelect } from "../../components/Pickers";
import { Card } from "../../components/Surfaces";
import { useToast } from "../../components/Toast";
import { useAsync } from "../../hooks/useAsync";
import { useDocumentTitle } from "../../hooks/useDocumentTitle";
import { useMutation } from "../../hooks/useMutation";
import { isIsoDate, todayIso } from "../../lib/dates";
import { cleanAmountInput, isValidAmount, sumAmounts, toDecimal } from "../../lib/money";
import { useReference } from "../reference/ReferenceProvider";
import { TREASURY } from "./kinds";
import { OpenItemsTable } from "./Matching";

/** New bank or cash receipt (?type=Bank|Cash) or payment, or a draft being edited. */
export default function TreasuryFormPage({ kind }: { kind: TreasuryKind }) {
  const { docId } = useParams();
  const existing = useAsync(
    useCallback((s: AbortSignal) => treasuryApi.get(kind, docId!, s), [kind, docId]),
    Boolean(docId),
  );
  if (docId && !existing.data) {
    return existing.error ? <ErrorAlert error={existing.error} onRetry={existing.reload} /> : <Loading label="Loading the draft…" />;
  }
  return <TreasuryForm key={docId ?? "new"} kind={kind} doc={existing.data} />;
}

const plain = (v: string) => toDecimal(v).toFixed();

function TreasuryForm({ kind, doc }: { kind: TreasuryKind; doc: TreasuryDocument | undefined }) {
  const info = TREASURY[kind];
  const [params] = useSearchParams();
  const subtype: "Bank" | "Cash" = doc?.subtype ?? (params.get("type") === "Cash" ? "Cash" : "Bank");
  const bank = subtype === "Bank";
  const singular = `${bank ? "Bank" : "Cash"} ${info.singular}`;
  const title = doc ? `Edit ${singular}` : `New ${singular}`;
  useDocumentTitle(title);
  const navigate = useNavigate();
  const notify = useToast();
  const { reference, scale, subLedgerTypes, branchById } = useReference();
  const partyTypeId = subLedgerTypes.find((t) => t.code === info.party)?.id ?? "";
  const onlyBranch = reference.branches.filter((b) => b.active);

  const [party, setParty] = useState<SubLedger | null>(
    doc ? { id: doc.party.id, code: doc.party.code, name: doc.party.name, typeId: partyTypeId, externalRef: null, active: true, hasPostings: false, rowVersion: 1 } : null,
  );
  const [documentDate, setDocumentDate] = useState(doc?.documentDate ?? todayIso());
  const [ledgerId, setLedgerId] = useState(doc?.cashBankLedger.id ?? "");
  const [amount, setAmount] = useState(doc ? plain(doc.amount) : "");
  const [paymentModeId, setPaymentModeId] = useState(doc?.paymentMode.id ?? "");
  const [reference_, setReference] = useState(doc?.reference ?? "");
  const [branchId, setBranchId] = useState(doc?.branchId ?? (onlyBranch.length === 1 ? onlyBranch[0]!.id : ""));
  const [segmentId, setSegmentId] = useState(doc?.segmentId ?? "");
  const [narration, setNarration] = useState(doc?.narration ?? "");
  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    Object.fromEntries((doc?.plan?.allocations ?? []).map((a) => [a.documentId, plain(a.amount)])),
  );
  const [showErrors, setShowErrors] = useState(false);

  const modes = useAsync(useCallback((s: AbortSignal) => configurationApi.list("payment-modes", {}, s), []));
  const modeOptions = (modes.data?.items ?? []).filter(
    (m) => (m.active !== false || m.id === paymentModeId) && (bank ? !["Cash", "Credit"].includes(String(m.type)) : m.type === "Cash"),
  );
  // A cash receipt's mode is Cash: preselected.
  if (!bank && !paymentModeId && modeOptions.length === 1) setPaymentModeId(String(modeOptions[0]!.id));

  const open = useAsync(
    useCallback((s: AbortSignal) => treasuryApi.openItems({ partyId: party!.id, side: info.target }, s), [party, info.target]),
    Boolean(party),
  );
  const items = open.data?.items ?? [];
  const ledgerFilter = useCallback((a: Account) => bank ? a.isBank : a.isCash, [bank]);

  const matched = sumAmounts(Object.values(amounts));
  const errors: Record<string, string | undefined> = {
    partyId: party ? undefined : `Pick a ${info.partyLabel.toLowerCase()}`,
    documentDate: isIsoDate(documentDate) ? undefined : "Pick a date",
    cashBankLedgerId: ledgerId ? undefined : `Pick the ${bank ? "bank" : "cash"} ledger`,
    amount:
      isValidAmount(amount, scale) && toDecimal(amount).greaterThan(0) ? undefined : "Enter an amount more than zero",
    paymentModeId: paymentModeId ? undefined : "Pick the payment mode",
    reference: !bank || reference_.trim() ? undefined : "Enter the transfer, cheque or card reference",
    branchId: branchId ? undefined : "Pick a branch",
    allocations: matched.greaterThan(toDecimal(amount || "0")) ? "The matched total is more than the amount" : undefined,
  };
  const valid = Object.values(errors).every((e) => !e);

  const save = useMutation(
    useCallback(
      (body: TreasuryDraftInput, key: string) =>
        doc ? treasuryApi.update(kind, doc.id, { ...body, rowVersion: doc.rowVersion }) : treasuryApi.create(kind, body, key),
      [doc, kind],
    ),
  );
  const rows = Object.entries(amounts).filter(([, v]) => toDecimal(v || "0").greaterThan(0));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return;
    const saved = await save.run({
      subtype, documentDate, partyId: party!.id, cashBankLedgerId: ledgerId, amount, paymentModeId,
      reference: bank ? reference_.trim() : null, branchId, segmentId: segmentId || null, narration: narration.trim() || null,
      allocations: rows.map(([documentId, a]) => ({ documentId, amount: a })), matchOldestFirst: false,
    });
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
          This {info.singular.toLowerCase()} is {doc.status} and can no longer be edited. <Link to={`/${kind}/${doc.id}`}>Open it</Link>.
        </Alert>
      </>
    );
  }
  const server = save.error?.fieldErrors ?? {};
  const err = (field: string) => (showErrors ? errors[field] : undefined) ?? server[field];
  // allocations.<i>.<field> from the server is the i-th row sent.
  const rowErrors = Object.fromEntries(
    rows.map(([documentId], i) => [documentId, server[`allocations.${i}.amount`] ?? server[`allocations.${i}.documentId`]]),
  );

  return (
    <>
      <PageHeader
        title={title}
        back={doc ? { to: `/${kind}/${doc.id}`, label: doc.number ?? "Draft" } : { to: `/${kind}`, label: info.title }}
      >
        Saves a draft. Issuing it from its page posts the voucher and applies the matches below; what is not matched stays as an advance.
      </PageHeader>
      <form onSubmit={submit} noValidate>
        <Card>
          <div className="form-grid">
            <Field label={info.partyLabel} error={err("partyId")}>
              <SubLedgerSelect
                typeId={partyTypeId}
                value={party}
                onChange={(p) => {
                  setParty(p);
                  setAmounts({});
                }}
                aria-label={info.partyLabel}
              />
            </Field>
            <Field label="Date" error={err("documentDate")}>
              <input type="date" value={documentDate} required onChange={(e) => setDocumentDate(e.target.value)} />
            </Field>
            <Field label={info.ledgerLabel} error={err("cashBankLedgerId")}>
              <LedgerSelect
                value={ledgerId}
                onChange={setLedgerId}
                filter={ledgerFilter}
                placeholder={`Select a ${bank ? "bank" : "cash"} ledger`}
                aria-label={info.ledgerLabel}
              />
            </Field>
            <Field label={info.amountLabel} error={err("amount")}>
              <input
                inputMode="decimal"
                className="num"
                value={amount}
                placeholder="45000.00"
                onChange={(e) => setAmount(cleanAmountInput(e.target.value))}
              />
            </Field>
            <Field label="Payment Mode" error={err("paymentModeId")}>
              <select value={paymentModeId} onChange={(e) => setPaymentModeId(e.target.value)}>
                <option value="">{modes.loading ? "Loading…" : "Select a payment mode"}</option>
                {modeOptions.map((m) => (
                  <option key={String(m.id)} value={String(m.id)}>
                    {String(m.name)}
                  </option>
                ))}
              </select>
            </Field>
            {bank && (
              <Field label="Reference Number" error={err("reference")} hint="Transfer, cheque or card reference.">
                <input value={reference_} maxLength={100} placeholder="TRF-20261231-01" onChange={(e) => setReference(e.target.value)} />
              </Field>
            )}
            <Field label="Branch" error={err("branchId")}>
              <BranchSelect value={branchId} onChange={setBranchId} required />
            </Field>
            <Field
              label="Business Segment"
              error={err("segmentId")}
              hint="Empty: the first matched invoice's segment, or the branch's default."
            >
              <SegmentSelect
                value={segmentId}
                onChange={setSegmentId}
                placeholder={branchId && branchById.get(branchId)?.defaultSegmentId ? "From the matched invoice" : undefined}
              />
            </Field>
            <Field label="Narration" className="span-2">
              <input value={narration} maxLength={2000} placeholder="Payment for December invoices" onChange={(e) => setNarration(e.target.value)} />
            </Field>
          </div>
        </Card>

        <Card title={`${info.partyLabel}'s ${info.targetLabel}`}>
          {!party && <p className="muted">Pick the {info.partyLabel.toLowerCase()} to see what is unpaid.</p>}
          {party && <ErrorAlert error={open.error} onRetry={open.reload} />}
          {party && open.loading && <Loading lines={2} />}
          {party && open.data && items.length === 0 && (
            <p className="muted">Nothing is unpaid. The whole amount stays as an advance, to match later.</p>
          )}
          {party && items.length > 0 && (
            <OpenItemsTable items={items} amounts={amounts} onChange={setAmounts} available={amount} scale={scale} errors={rowErrors} />
          )}
          {err("allocations") && <p className="field-error">{err("allocations")}</p>}
        </Card>

        <ErrorAlert error={save.error} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={save.pending}>
            {save.pending ? "Saving…" : "Save Draft"}
          </Button>
        </div>
      </form>
    </>
  );
}
