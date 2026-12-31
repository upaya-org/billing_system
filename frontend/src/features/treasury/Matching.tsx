import Decimal from "decimal.js";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { Allocation, OpenItem } from "../../api/documents";
import { Button } from "../../components/Button";
import { ErrorAlert } from "../../components/Feedback";
import { Field } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { Table } from "../../components/Surfaces";
import { useMutation } from "../../hooks/useMutation";
import { formatDate } from "../../lib/dates";
import { cleanAmountInput, formatAmount, sumAmounts, toDecimal } from "../../lib/money";
import { DOC_PATH } from "./kinds";

const TYPE_LABEL: Record<string, string> = {
  SALES_INVOICE: "Invoice", PURCHASE_INVOICE: "Purchase invoice", CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note",
  CUSTOMER_DEBIT_NOTE: "Debit note", OPENING_RECEIVABLE: "Old invoice", OPENING_PAYABLE: "Old bill", RECEIPT: "Receipt", PAYMENT: "Payment",
};
export const docTypeLabel = (type: string) => TYPE_LABEL[type] ?? type;

/** "Matched 45,000.00. Left as advance 0.00." (setup spec 7.3) */
export function MatchLine({ matched, available, scale }: { matched: string; available: string; scale: number }) {
  const left = toDecimal(available).minus(toDecimal(matched));
  return (
    <p className={left.isNegative() ? "field-error" : "muted"} aria-live="polite">
      Matched {formatAmount(matched, scale)}. Left as advance {formatAmount(left.isNegative() ? "0" : left.toFixed(), scale)}.
      {left.isNegative() && ` The matched total is ${formatAmount(left.negated().toFixed(), scale)} more than the amount.`}
    </p>
  );
}

/**
 * The party's unpaid documents with an amount to match per row. Match oldest first fills the rows
 * in the order the server gives them (due date, then date) up to the amount; the user can type instead.
 */
export function OpenItemsTable({
  items, amounts, onChange, available, scale, errors = {},
}: {
  items: OpenItem[];
  amounts: Record<string, string>;
  onChange: (amounts: Record<string, string>) => void;
  /** What there is to match: the amount received or paid, or an advance's unmatched amount. */
  available: string;
  scale: number;
  errors?: Record<string, string | undefined>;
}) {
  const oldestFirst = () => {
    let left = toDecimal(available || "0");
    const next: Record<string, string> = {};
    for (const it of items) {
      if (!left.greaterThan(0)) break;
      const take = Decimal.min(left, toDecimal(it.open));
      next[it.documentId] = take.toFixed(scale);
      left = left.minus(take);
    }
    onChange(next);
  };
  const matched = sumAmounts(Object.values(amounts)).toFixed();
  return (
    <>
      <div className="toolbar">
        <Button size="sm" onClick={oldestFirst} disabled={!toDecimal(available || "0").greaterThan(0)}>
          Match oldest first
        </Button>
        <Button size="sm" onClick={() => onChange({})} disabled={Object.keys(amounts).length === 0}>
          Clear amounts
        </Button>
      </div>
      <Table>
        <thead>
          <tr>
            <th scope="col">Document</th>
            <th scope="col">Date</th>
            <th scope="col">Due</th>
            <th scope="col" className="num">Total</th>
            <th scope="col" className="num">Unpaid</th>
            <th scope="col" className="num">Amount to Match</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => {
            const err = errors[it.documentId];
            return (
              <tr key={it.documentId}>
                <td>
                  <span className="id">{it.number}</span>{" "}
                  <span className="muted small">{docTypeLabel(it.type)}</span>
                </td>
                <td>{formatDate(it.documentDate)}</td>
                <td>{it.dueDate ? formatDate(it.dueDate) : ""}</td>
                <td className="num">{formatAmount(it.total, scale)}</td>
                <td className="num">{formatAmount(it.open, scale)}</td>
                <td className="num">
                  <input
                    className="num"
                    inputMode="decimal"
                    aria-label={`Amount to match on ${it.number}`}
                    aria-invalid={err ? true : undefined}
                    value={amounts[it.documentId] ?? ""}
                    placeholder="0.00"
                    onChange={(e) => {
                      const v = cleanAmountInput(e.target.value);
                      const rest = { ...amounts };
                      delete rest[it.documentId];
                      onChange(v ? { ...rest, [it.documentId]: v } : rest);
                    }}
                  />
                  {err && <div className="field-error small">{err}</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <MatchLine matched={matched} available={available || "0"} scale={scale} />
    </>
  );
}

/** Matches as a table, each with Undo when the user may undo it. */
export function AllocationsTable({
  allocations, scale, canUndo, onUndo,
}: {
  allocations: Allocation[];
  scale: number;
  canUndo: (a: Allocation) => boolean;
  onUndo: (a: Allocation) => void;
}) {
  return (
    <Table>
      <thead>
        <tr>
          <th scope="col">Document</th>
          <th scope="col">Date</th>
          <th scope="col">Matched On</th>
          <th scope="col" className="num">Amount</th>
          <th scope="col"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {allocations.map((a) => (
          <tr key={a.id}>
            <td>
              {DOC_PATH[a.document.type] ? (
                <Link className="id" to={`${DOC_PATH[a.document.type]}/${a.document.id}`}>{a.document.number}</Link>
              ) : (
                <span className="id">{a.document.number}</span>
              )}{" "}
              <span className="muted small">
                {docTypeLabel(a.document.type)}
                {a.method === "Auto" ? ", matched when issued" : ""}
              </span>
            </td>
            <td>{formatDate(a.document.date)}</td>
            <td>{formatDate(a.allocatedOn)}</td>
            <td className="num">{formatAmount(a.amount, scale)}</td>
            <td>{canUndo(a) && <Button size="sm" onClick={() => onUndo(a)}>Undo</Button>}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/** Asks for the reason, then undoes the match (setup spec 7.6 rule 6). */
export function UndoMatchModal({
  allocation, onClose, undo,
}: {
  allocation: Allocation | null;
  onClose: () => void;
  undo: (a: Allocation, reason: string) => Promise<unknown>;
}) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const run = useMutation((r: string) => undo(allocation!, r));
  const close = () => {
    setReason("");
    setTried(false);
    run.reset();
    onClose();
  };
  return (
    <Modal open={allocation !== null} title="Undo this match?" onClose={close}>
      <p>
        The {allocation ? docTypeLabel(allocation.document.type).toLowerCase() : ""}{" "}
        {allocation?.document.number} becomes unpaid again by the amount matched. Nothing is posted to the ledger;
        the undo is kept on record with your reason.
      </p>
      <Field label="Reason" error={tried && !reason.trim() ? "Say why the match is undone" : undefined}>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
      </Field>
      <ErrorAlert error={run.error} />
      <div className="actions">
        <Button onClick={close}>Keep it</Button>
        <Button
          variant="danger"
          disabled={run.pending}
          onClick={async () => {
            setTried(true);
            if (!reason.trim()) return;
            if ((await run.run(reason.trim())) !== undefined) close();
          }}
        >
          {run.pending ? "Undoing…" : "Undo Match"}
        </Button>
      </div>
    </Modal>
  );
}
