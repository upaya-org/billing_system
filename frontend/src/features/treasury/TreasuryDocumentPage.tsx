import { useCallback, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { configurationApi } from "../../api/configuration";
import { treasuryApi, type Allocation, type TreasuryDocument, type TreasuryKind } from "../../api/documents";
import { useAuth } from "../../auth/AuthProvider";
import { Button, ButtonLink } from "../../components/Button";
import { Field } from "../../components/Field";
import { Alert, ErrorAlert, Loading, PageHeader, StatusBadge } from "../../components/Feedback";
import { Modal } from "../../components/Modal";
import { Card } from "../../components/Surfaces";
import { useToast } from "../../components/Toast";
import { useAsync } from "../../hooks/useAsync";
import { useDocumentTitle } from "../../hooks/useDocumentTitle";
import { useMutation } from "../../hooks/useMutation";
import { formatDate, formatDateTime } from "../../lib/dates";
import { formatAmount, sumAmounts, toDecimal } from "../../lib/money";
import { printHtml } from "../../lib/print";
import { useLabels, useReference } from "../reference/ReferenceProvider";
import { TREASURY } from "./kinds";
import { AllocationsTable, MatchLine, OpenItemsTable, UndoMatchModal } from "./Matching";

type Action = "submit" | "withdraw" | "discard" | "issue";
const DONE: Record<Action, string> = {
  submit: "Submitted for approval.",
  withdraw: "Withdrawn to draft.",
  discard: "Draft discarded.",
  issue: "Issued and posted.",
};

/** One receipt or payment: its matches, the advance left, and the next steps its status allows. */
export default function TreasuryDocumentPage({ kind }: { kind: TreasuryKind }) {
  const { docId = "" } = useParams();
  const { data, error, loading, reload, setData } = useAsync(
    useCallback((s: AbortSignal) => treasuryApi.get(kind, docId, s), [kind, docId]),
  );
  useDocumentTitle(data?.number ?? TREASURY[kind].singular);
  if (loading && !data) return <Loading />;
  if (error && !data) {
    return (
      <>
        <PageHeader title={TREASURY[kind].singular} back={{ to: `/${kind}`, label: TREASURY[kind].title }} />
        <ErrorAlert error={error} onRetry={error.status === 404 ? undefined : reload} />
      </>
    );
  }
  return data ? <DocumentView kind={kind} doc={data} onChange={setData} /> : null;
}

function DocumentView({ kind, doc, onChange }: { kind: TreasuryKind; doc: TreasuryDocument; onChange: (d: TreasuryDocument) => void }) {
  const info = TREASURY[kind];
  const { can } = useAuth();
  const notify = useToast();
  const { scale } = useReference();
  const labels = useLabels();
  const [discarding, setDiscarding] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [undoing, setUndoing] = useState<Allocation | null>(null);
  const issued = doc.status === "Issued";
  const singular = `${doc.subtype} ${info.singular.toLowerCase()}`;

  const change = useMutation(
    useCallback((action: Action, key: string) => treasuryApi.change(kind, doc.id, action, doc.rowVersion, key), [kind, doc.id, doc.rowVersion]),
  );
  const run = async (action: Action) => {
    const updated = await change.run(action);
    if (updated) {
      setDiscarding(false);
      onChange(updated);
      notify(action === "issue" && updated.number ? `${info.singular} ${updated.number} issued.` : DONE[action]);
    }
  };
  const printing = useMutation(useCallback(async () => printHtml((await treasuryApi.print(kind, doc.id)).html), [kind, doc.id]));

  const draft = can(info.draft);
  const approved = doc.approval?.status === "Approved";
  const canEdit = draft && (doc.status === "Draft" || doc.status === "Rejected");
  const canSubmit = draft && doc.status === "Draft";
  const canWithdraw = draft && (doc.status === "Submitted" || doc.status === "Rejected");
  const canIssue = can(info.issue) && (doc.status === "Draft" || (doc.status === "Submitted" && approved));
  const pending = change.pending;
  const overdrawn = change.error?.code === "BALANCE_WOULD_GO_NEGATIVE";

  return (
    <>
      <PageHeader
        title={doc.number ?? `${doc.subtype} ${info.singular} Draft`}
        back={{ to: `/${kind}`, label: info.title }}
        actions={
          <>
            {canSubmit && (
              <Button disabled={pending} onClick={() => setDiscarding(true)}>
                Discard
              </Button>
            )}
            {canWithdraw && (
              <Button disabled={pending} onClick={() => void run("withdraw")}>
                Withdraw to draft
              </Button>
            )}
            {canEdit && <ButtonLink to={`/${kind}/${doc.id}/edit`}>Edit</ButtonLink>}
            {issued && can(info.issue) && <Button onClick={() => setReversing(true)}>Reverse</Button>}
            {(issued || doc.status === "Reversed") && (
              <Button disabled={printing.pending} onClick={() => void printing.run(undefined)}>
                {printing.pending ? "Preparing…" : "Print"}
              </Button>
            )}
            {canSubmit && (
              <Button disabled={pending} onClick={() => void run("submit")}>
                Submit for Approval
              </Button>
            )}
            {canIssue && (
              <Button variant="primary" disabled={pending} onClick={() => void run("issue")}>
                {pending ? "Working…" : "Issue and Post"}
              </Button>
            )}
          </>
        }
      >
        <StatusBadge status={doc.status} /> {doc.subtype} {info.singular.toLowerCase()} · {formatAmount(doc.amount, scale)}
      </PageHeader>

      {!overdrawn && <ErrorAlert error={change.error} />}
      <ErrorAlert error={printing.error} />
      {change.error?.code === "APPROVAL_REQUIRED" && (
        <Alert tone="info">An approval rule covers this {info.singular.toLowerCase()}. Submit it for approval; it can be issued once approved.</Alert>
      )}
      {doc.status === "Submitted" && !approved && <Alert tone="info">Waiting for approval. It can be issued once approved.</Alert>}
      {issued && doc.voucherId && (
        <Alert tone="success">
          Posted as voucher <Link to={`/journals/${doc.voucherId}`}>{doc.number}</Link>.
        </Alert>
      )}
      {doc.reversedBy && (
        <Alert tone="info">
          Reversed by {doc.reversedBy.number}. The documents it paid are unpaid again.
        </Alert>
      )}

      <Card>
        <dl className="details">
          <dt>{info.partyLabel}</dt>
          <dd>
            {doc.party.code} · {doc.party.name}
          </dd>
          <dt>Date</dt>
          <dd>{formatDate(doc.documentDate)}</dd>
          <dt>{info.ledgerLabel}</dt>
          <dd>
            {doc.cashBankLedger.code} · {doc.cashBankLedger.name}
          </dd>
          <dt>{info.amountLabel}</dt>
          <dd>
            {formatAmount(doc.amount, scale)}
            {overdrawn && (
              <div className="field-error" role="alert">
                {change.error!.message}. The {doc.cashBankLedger.name} balance can't go below zero: lower the amount, or pay from another ledger.
              </div>
            )}
          </dd>
          <dt>Payment Mode</dt>
          <dd>{doc.paymentMode.name}</dd>
          {doc.reference && (
            <>
              <dt>Reference Number</dt>
              <dd>{doc.reference}</dd>
            </>
          )}
          <dt>Branch</dt>
          <dd>{labels.branch(doc.branchId)}</dd>
          <dt>Business Segment</dt>
          <dd>{labels.segment(doc.segmentId)}</dd>
          {doc.narration && (
            <>
              <dt>Narration</dt>
              <dd>{doc.narration}</dd>
            </>
          )}
          <dt>Last Change</dt>
          <dd>{formatDateTime(doc.updatedAt)}</dd>
        </dl>
      </Card>

      <Card title="Matched">
        {doc.plan && <PlannedMatches kind={kind} doc={doc} />}
        {!doc.plan && doc.allocations.length > 0 && (
          <AllocationsTable allocations={doc.allocations} scale={scale} canUndo={() => issued && draft} onUndo={setUndoing} />
        )}
        {!doc.plan && <MatchLine matched={doc.matched} available={toDecimal(doc.matched).plus(toDecimal(doc.unmatched)).toFixed()} scale={scale} />}
      </Card>
      {issued && draft && toDecimal(doc.unmatched).greaterThan(0) && <MatchAdvance kind={kind} doc={doc} onChange={onChange} />}

      {doc.approval && (
        <Card title="Approval">
          <p>
            <StatusBadge status={doc.approval.status} /> Level {doc.approval.level} of {doc.approval.levels} · requested{" "}
            {formatDateTime(doc.approval.requestedAt)}
          </p>
        </Card>
      )}

      <UndoMatchModal
        allocation={undoing}
        onClose={() => setUndoing(null)}
        undo={async (a, reason) => {
          const updated = await treasuryApi.unallocate(kind, doc.id, a.id, reason);
          onChange(updated);
          notify(`Match with ${a.document.number} undone.`);
        }}
      />
      <ReverseModal kind={kind} doc={doc} open={reversing} onClose={() => setReversing(false)} onChange={onChange} singular={singular} />
      <Modal open={discarding} title="Discard this draft?" onClose={() => setDiscarding(false)}>
        <p>A discarded draft stays on record but can no longer be edited, submitted or issued.</p>
        <ErrorAlert error={change.error} />
        <div className="actions">
          <Button onClick={() => setDiscarding(false)}>Keep it</Button>
          <Button variant="danger" disabled={pending} onClick={() => void run("discard")}>
            {pending ? "Discarding…" : "Discard Draft"}
          </Button>
        </div>
      </Modal>
    </>
  );
}

/** A draft's matches, by number, as issue will apply them. */
function PlannedMatches({ kind, doc }: { kind: TreasuryKind; doc: TreasuryDocument }) {
  const { scale } = useReference();
  const open = useAsync(
    useCallback((s: AbortSignal) => treasuryApi.openItems({ partyId: doc.party.id, side: TREASURY[kind].target }, s), [doc.party.id, kind]),
  );
  const number = (id: string) => open.data?.items.find((i) => i.documentId === id)?.number ?? "…";
  const plan = doc.plan!;
  return (
    <>
      {plan.allocations.length === 0 && <p className="muted">Nothing is matched yet: issuing keeps the whole amount as an advance.</p>}
      {plan.allocations.length > 0 && (
        <ul>
          {plan.allocations.map((a) => (
            <li key={a.documentId}>
              <span className="id">{number(a.documentId)}</span>: {formatAmount(a.amount, scale)}
            </li>
          ))}
        </ul>
      )}
      <MatchLine matched={doc.matched} available={doc.amount} scale={scale} />
    </>
  );
}

/** Match what is left as an advance to the party's unpaid documents. Posts nothing (setup spec 7.5). */
function MatchAdvance({ kind, doc, onChange }: { kind: TreasuryKind; doc: TreasuryDocument; onChange: (d: TreasuryDocument) => void }) {
  const info = TREASURY[kind];
  const notify = useToast();
  const { scale } = useReference();
  const open = useAsync(
    useCallback((s: AbortSignal) => treasuryApi.openItems({ partyId: doc.party.id, side: info.target }, s), [doc.party.id, info.target]),
  );
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const rows = Object.entries(amounts).filter(([, v]) => toDecimal(v || "0").greaterThan(0));
  const save = useMutation(
    useCallback(
      (_: void, key: string) => treasuryApi.allocate(kind, doc.id, { allocations: rows.map(([documentId, amount]) => ({ documentId, amount })) }, key),
      [kind, doc.id, rows],
    ),
  );
  const items = open.data?.items ?? [];
  const tooMuch = sumAmounts(rows.map(([, v]) => v)).greaterThan(toDecimal(doc.unmatched));
  return (
    <Card title="Match the Advance">
      <p className="muted">
        {formatAmount(doc.unmatched, scale)} of this {info.singular.toLowerCase()} is not matched. Match it to {info.targetLabel}; nothing is posted.
      </p>
      <ErrorAlert error={open.error} onRetry={open.reload} />
      {open.data && items.length === 0 && <p className="muted">Nothing of this {info.partyLabel.toLowerCase()} is unpaid now.</p>}
      {items.length > 0 && (
        <>
          <OpenItemsTable items={items} amounts={amounts} onChange={setAmounts} available={doc.unmatched} scale={scale} />
          <ErrorAlert error={save.error} />
          <div className="actions">
            <Button
              variant="primary"
              disabled={save.pending || rows.length === 0 || tooMuch}
              onClick={async () => {
                const updated = await save.run(undefined);
                if (updated) {
                  setAmounts({});
                  onChange(updated);
                  open.reload();
                  notify("Matched.");
                }
              }}
            >
              {save.pending ? "Matching…" : "Save Matches"}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/** Reverse with a reason code that applies to reversals; the documents it paid become unpaid again. */
function ReverseModal({
  kind, doc, open, onClose, onChange, singular,
}: {
  kind: TreasuryKind; doc: TreasuryDocument; open: boolean; onClose: () => void; onChange: (d: TreasuryDocument) => void; singular: string;
}) {
  const notify = useToast();
  const reasons = useAsync(useCallback((s: AbortSignal) => configurationApi.list("reason-codes", {}, s), []), open);
  const options = (reasons.data?.items ?? []).filter((r) => r.active !== false && (r.appliesTo as string[] | undefined)?.includes("REVERSAL"));
  const [reasonCodeId, setReasonCodeId] = useState("");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const reverse = useMutation(
    useCallback(
      (_: void, key: string) => treasuryApi.reverse(kind, doc.id, { rowVersion: doc.rowVersion, reasonCodeId, note: note.trim() || null }, key),
      [kind, doc.id, doc.rowVersion, reasonCodeId, note],
    ),
  );
  return (
    <Modal open={open} title={`Reverse this ${singular}?`} onClose={onClose}>
      <p>
        A reversing voucher undoes the posting, and every document it paid becomes unpaid again. An issued {singular} can't be edited
        or deleted; this is how it is corrected.
      </p>
      <Field
        label="Reason"
        error={tried && !reasonCodeId ? "Pick a reason" : undefined}
        hint={options.length === 0 && !reasons.loading ? "Add a reason code that applies to reversals under Configurations > Billing > Reason Codes." : undefined}
      >
        <select value={reasonCodeId} onChange={(e) => setReasonCodeId(e.target.value)}>
          <option value="">Select a reason</option>
          {options.map((r) => (
            <option key={String(r.id)} value={String(r.id)}>
              {String(r.name)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Note">
        <input value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <ErrorAlert error={reverse.error} />
      <div className="actions">
        <Button onClick={onClose}>Keep it</Button>
        <Button
          variant="danger"
          disabled={reverse.pending}
          onClick={async () => {
            setTried(true);
            if (!reasonCodeId) return;
            const updated = await reverse.run(undefined);
            if (updated) {
              onChange(updated);
              onClose();
              notify(`${doc.number} reversed.`);
            }
          }}
        >
          {reverse.pending ? "Reversing…" : "Reverse"}
        </Button>
      </div>
    </Modal>
  );
}
