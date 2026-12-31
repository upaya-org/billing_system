import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  tradeApi,
  type TradeDocument,
  type TradeKind,
} from "../../api/documents";
import { useAuth } from "../../auth/AuthProvider";
import { Button, ButtonLink } from "../../components/Button";
import {
  Alert,
  ErrorAlert,
  Loading,
  PageHeader,
  StatusBadge,
} from "../../components/Feedback";
import { Modal } from "../../components/Modal";
import { Card, Table } from "../../components/Surfaces";
import { useToast } from "../../components/Toast";
import { useAsync } from "../../hooks/useAsync";
import { useDocumentTitle } from "../../hooks/useDocumentTitle";
import { useMutation } from "../../hooks/useMutation";
import { formatDate, formatDateTime } from "../../lib/dates";
import { formatAmount, toDecimal } from "../../lib/money";
import { printHtml } from "../../lib/print";
import { useLabels, useReference } from "../reference/ReferenceProvider";
import { KINDS } from "./kinds";
import { treasuryApi, type Allocation } from "../../api/documents";
import { TREASURY, treasuryKindOf } from "../treasury/kinds";
import { AllocationsTable, UndoMatchModal } from "../treasury/Matching";

type Action = "submit" | "withdraw" | "discard" | "issue";
const DONE: Record<Action, string> = {
  submit: "Submitted for approval.",
  withdraw: "Withdrawn to draft.",
  discard: "Draft discarded.",
  issue: "Issued and posted.",
};

/** A sales invoice's number variant, as the print titles it. */
const VARIANT_LABEL: Record<string, string> = { TAX: "Tax Invoice", NON_TAX: "Invoice" };

/** One invoice or note, its lines and taxes, and the next steps its status allows. */
export default function TradeDocumentPage({ kind }: { kind: TradeKind }) {
  const { docId = "" } = useParams();
  const { data, error, loading, reload, setData } = useAsync(
    useCallback(
      (s: AbortSignal) => tradeApi.get(kind, docId, s),
      [kind, docId],
    ),
  );
  useDocumentTitle(data?.number ?? KINDS[kind].singular);
  if (loading && !data) return <Loading />;
  if (error && !data) {
    return (
      <>
        <PageHeader
          title={KINDS[kind].singular}
          back={{ to: `/${kind}`, label: KINDS[kind].title }}
        />
        <ErrorAlert
          error={error}
          onRetry={error.status === 404 ? undefined : reload}
        />
      </>
    );
  }
  return data ? (
    <DocumentView kind={kind} doc={data} onChange={setData} />
  ) : null;
}

function DocumentView({
  kind,
  doc,
  onChange,
}: {
  kind: TradeKind;
  doc: TradeDocument;
  onChange: (d: TradeDocument) => void;
}) {
  const info = KINDS[kind];
  const { can } = useAuth();
  const notify = useToast();
  const { scale, accountById } = useReference();
  const labels = useLabels();
  const [discarding, setDiscarding] = useState(false);
  const [undoing, setUndoing] = useState<Allocation | null>(null);
  const printable = doc.status === "Issued";
  // Invoices and notes print from the pack's template; a purchase invoice is the vendor's, so only this page prints.
  const printing = useMutation(
    useCallback(async () => {
      if (kind === "purchase-invoices") return window.print();
      printHtml((await tradeApi.print(kind, doc.id)).html);
    }, [kind, doc.id]),
  );
  const print = printing.run;
  const [params, setParams] = useSearchParams();
  const printed = useRef(false);
  // The list's Print link lands here with ?print=1: print once, then drop the flag.
  useEffect(() => {
    if (params.get("print") !== "1" || printed.current) return;
    printed.current = true;
    setParams({}, { replace: true });
    if (printable) void print(undefined);
  }, [params, setParams, printable, print]);

  const change = useMutation(
    useCallback(
      (action: Action, key: string) =>
        tradeApi.change(kind, doc.id, action, doc.rowVersion, key),
      [kind, doc.id, doc.rowVersion],
    ),
  );
  const run = async (action: Action) => {
    const updated = await change.run(action);
    if (updated) {
      setDiscarding(false);
      onChange(updated);
      notify(
        action === "issue" && updated.number
          ? `${info.singular} ${updated.number} issued.`
          : DONE[action],
      );
    }
  };

  const draft = can(info.draft);
  const approved = doc.approval?.status === "Approved";
  const canEdit =
    draft && (doc.status === "Draft" || doc.status === "Rejected");
  const canSubmit = draft && doc.status === "Draft";
  const canWithdraw =
    draft && (doc.status === "Submitted" || doc.status === "Rejected");
  const canIssue =
    can(info.issue) &&
    (doc.status === "Draft" || (doc.status === "Submitted" && approved));
  const pending = change.pending;
  const note =
    info.note && doc.status === "Issued" && can(KINDS[info.note].draft)
      ? KINDS[info.note]
      : null;
  const cashBank = doc.cashBankLedgerId
    ? accountById.get(doc.cashBankLedgerId)
    : undefined;

  return (
    <>
      <PageHeader
        title={doc.number ?? `${info.singular} Draft`}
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
            {canEdit && (
              <ButtonLink to={`/${kind}/${doc.id}/edit`}>Edit</ButtonLink>
            )}
            {note && (
              <ButtonLink to={`/${note.kind}/new?from=${doc.id}`}>
                Create {note.singular}
              </ButtonLink>
            )}
            {printable && (
              <Button disabled={printing.pending} onClick={() => void print(undefined)}>
                {printing.pending ? "Preparing…" : "Print"}
              </Button>
            )}
            {canSubmit && (
              <Button disabled={pending} onClick={() => void run("submit")}>
                Submit for Approval
              </Button>
            )}
            {canIssue && (
              <Button
                variant="primary"
                disabled={pending}
                onClick={() => void run("issue")}
              >
                {pending ? "Working…" : "Issue and Post"}
              </Button>
            )}
          </>
        }
      >
        <StatusBadge status={doc.status} />{" "}
        {VARIANT_LABEL[doc.numberVariant] ?? info.singular}
        {doc.subtype ? ` · ${doc.subtype}` : ""} · total{" "}
        {formatAmount(doc.total, scale)}
      </PageHeader>

      <ErrorAlert error={change.error} />
      <ErrorAlert error={printing.error} />
      {change.error?.code === "APPROVAL_REQUIRED" && (
        <Alert tone="info">
          An approval rule covers this document. Submit it for approval; it can
          be issued once approved.
        </Alert>
      )}
      {doc.status === "Issued" && doc.voucherId && (
        <Alert tone="success">
          Posted as voucher{" "}
          <Link to={`/journals/${doc.voucherId}`}>{doc.number}</Link>.
        </Alert>
      )}
      {doc.problems.map((p) => (
        <Alert key={p.code} tone="warning">
          {p.message}
        </Alert>
      ))}
      {(doc.warnings ?? []).length > 0 && (
        <Alert tone="warning">
          {doc.warnings.map((w) => (
            <div key={`${w.code}-${w.lineNo}`}>{w.message}.</div>
          ))}
          It can't be issued until each line has a VAT code.{" "}
          {canEdit && (
            <Link to={`/${kind}/${doc.id}/edit`}>
              Edit the draft to mark the line exempt
            </Link>
          )}
        </Alert>
      )}
      {doc.status === "Submitted" && !approved && (
        <Alert tone="info">
          Waiting for approval. It can be issued once approved.
        </Alert>
      )}

      <Card>
        <dl className="details">
          <dt>{info.partyLabel}</dt>
          <dd>{doc.party ? `${doc.party.code} · ${doc.party.name}` : ""}</dd>
          {doc.original && info.original && (
            <>
              <dt>Corrects</dt>
              <dd>
                <Link to={`/${info.original}/${doc.original.id}`}>
                  {doc.original.number}
                </Link>
              </dd>
              <dt>Reason</dt>
              <dd>{doc.reason?.name}</dd>
            </>
          )}
          <dt>Document Date</dt>
          <dd>{formatDate(doc.documentDate)}</dd>
          {doc.dueDate && (
            <>
              <dt>Due Date</dt>
              <dd>{formatDate(doc.dueDate)}</dd>
            </>
          )}
          {doc.dateOfSupply && (
            <>
              <dt>Date of Supply</dt>
              <dd>{formatDate(doc.dateOfSupply)}</dd>
            </>
          )}
          {doc.placeOfSupply && (
            <>
              <dt>Place of Supply</dt>
              <dd>{doc.placeOfSupply}</dd>
            </>
          )}
          {doc.supplierInvoiceNo && (
            <>
              <dt>Vendor Invoice Number</dt>
              <dd>{doc.supplierInvoiceNo}</dd>
            </>
          )}
          {cashBank && (
            <>
              <dt>Paid Into</dt>
              <dd>
                {cashBank.code} · {cashBank.name}
              </dd>
            </>
          )}
          <dt>Branch</dt>
          <dd>{labels.branch(doc.branchId)}</dd>
          <dt>Business Segment</dt>
          <dd>{labels.segment(doc.segmentId)}</dd>
          {doc.externalReference && (
            <>
              <dt>Reference Number</dt>
              <dd>{doc.externalReference}</dd>
            </>
          )}
          {doc.narration && (
            <>
              <dt>Remarks</dt>
              <dd>{doc.narration}</dd>
            </>
          )}
          <dt>Last Change</dt>
          <dd>{formatDateTime(doc.updatedAt)}</dd>
        </dl>
      </Card>

      <Card title="Lines">
        <Table>
          <thead>
            <tr>
              <th scope="col">SN</th>
              <th scope="col">Service</th>
              <th scope="col" className="num">
                Quantity
              </th>
              <th scope="col" className="num">
                Rate
              </th>
              <th scope="col" className="num">
                Line Discount
              </th>
              <th scope="col" className="num">
                Amount
              </th>
              <th scope="col">Tax</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>
                  {l.service?.name ?? `${l.account.code} · ${l.account.name}`}
                  {l.description && (
                    <div className="muted small">{l.description}</div>
                  )}
                </td>
                <td className="num">{toDecimal(l.quantity).toFixed()}</td>
                <td className="num">{toDecimal(l.rate).toFixed()}</td>
                <td className="num">{formatAmount(l.discount, scale)}</td>
                <td className="num">{formatAmount(l.netAmount, scale)}</td>
                <td className="small">
                  {l.taxes
                    .map(
                      (t) =>
                        `${t.label} ${toDecimal(t.rate).toFixed()}%: ${formatAmount(t.amount, scale)}`,
                    )
                    .join(", ") || "No tax"}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5}>Sub Total</td>
              <td className="num">{formatAmount(doc.netTotal, scale)}</td>
              <td />
            </tr>
            {doc.taxSummary.map((t) => (
              <tr key={`${t.taxCodeId}-${t.rate}`}>
                <td colSpan={5}>
                  {t.label} @ {toDecimal(t.rate).toFixed()}% on{" "}
                  {formatAmount(t.base, scale)}
                </td>
                <td className="num">{formatAmount(t.amount, scale)}</td>
                <td />
              </tr>
            ))}
            <tr className="row-total">
              <td colSpan={5}>Total</td>
              <td className="num">{formatAmount(doc.total, scale)}</td>
              <td />
            </tr>
          </tfoot>
        </Table>
      </Card>

      {doc.paid !== null && doc.outstanding !== null && (
        <Card title={info.original ? "Used" : "Paid"}>
          <dl className="details">
            <dt>{info.original ? "Used" : "Paid"}</dt>
            <dd>{formatAmount(doc.paid, scale)}</dd>
            <dt>{info.original ? "Left as Credit" : "Unpaid"}</dt>
            <dd>{formatAmount(doc.outstanding, scale)}</dd>
          </dl>
          {doc.allocations.length > 0 ? (
            <AllocationsTable
              allocations={doc.allocations}
              scale={scale}
              canUndo={(a) => {
                const k = treasuryKindOf(a.document.type);
                return doc.status === "Issued" && k !== null && can(TREASURY[k].draft);
              }}
              onUndo={setUndoing}
            />
          ) : (
            <p className="muted">Nothing is matched to it yet.</p>
          )}
        </Card>
      )}
      <UndoMatchModal
        allocation={undoing}
        onClose={() => setUndoing(null)}
        undo={async (a, reason) => {
          await treasuryApi.unallocate(treasuryKindOf(a.document.type)!, a.document.id, a.id, reason);
          onChange(await tradeApi.get(kind, doc.id));
          notify(`Match with ${a.document.number} undone.`);
        }}
      />

      {doc.approval && (
        <Card title="Approval">
          <p>
            <StatusBadge status={doc.approval.status} /> Level{" "}
            {doc.approval.level} of {doc.approval.levels} · requested{" "}
            {formatDateTime(doc.approval.requestedAt)}
          </p>
        </Card>
      )}

      <Modal
        open={discarding}
        title="Discard this draft?"
        onClose={() => setDiscarding(false)}
      >
        <p>
          A discarded draft stays on record but can no longer be edited,
          submitted or issued.
        </p>
        <ErrorAlert error={change.error} />
        <div className="actions">
          <Button onClick={() => setDiscarding(false)}>Keep it</Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => void run("discard")}
          >
            {pending ? "Discarding…" : "Discard Draft"}
          </Button>
        </div>
      </Modal>
    </>
  );
}
