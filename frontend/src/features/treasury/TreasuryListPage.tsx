import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { TREASURY_STATUSES, treasuryApi, type TreasuryKind, type TreasurySummary } from "../../api/documents";
import { useAuth } from "../../auth/AuthProvider";
import { ButtonLink } from "../../components/Button";
import { Field } from "../../components/Field";
import { EmptyState, ErrorAlert, LoadMore, PageHeader, StatusBadge, statusLabel } from "../../components/Feedback";
import { Table } from "../../components/Surfaces";
import { useCursorList } from "../../hooks/useCursorList";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useDocumentTitle } from "../../hooks/useDocumentTitle";
import { formatDate, formatDateTime } from "../../lib/dates";
import { formatAmount } from "../../lib/money";
import { useReference } from "../reference/ReferenceProvider";
import { TREASURY } from "./kinds";

/** Receipts or payments, newest change first, with New bank and New cash buttons (setup spec 7.3). */
export default function TreasuryListPage({ kind }: { kind: TreasuryKind }) {
  const info = TREASURY[kind];
  useDocumentTitle(info.title);
  const { can } = useAuth();
  const { scale } = useReference();
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim(), 300);
  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      treasuryApi.list(kind, { status: status || undefined, q: q || undefined, cursor, limit: 100 }, signal),
    [kind, status, q],
  );
  const list = useCursorList<TreasurySummary>(fetchPage);
  const singular = info.singular.toLowerCase();
  const newLinks = can(info.draft) && (
    <>
      <ButtonLink to={`/${kind}/new?type=Cash`}>New cash {singular}</ButtonLink>
      <ButtonLink variant="primary" to={`/${kind}/new?type=Bank`}>
        New bank {singular}
      </ButtonLink>
    </>
  );

  return (
    <>
      <PageHeader title={info.title} actions={newLinks}>
        {kind === "receipts"
          ? "Money received from customers, matched to their unpaid invoices. What is not matched stays as an advance."
          : "Money paid to vendors, matched to their unpaid purchase invoices. What is not matched stays as an advance."}
      </PageHeader>
      <div className="toolbar">
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All Statuses</option>
            {TREASURY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Search">
          <input
            type="search"
            value={search}
            placeholder={`Number, reference or ${info.partyLabel.toLowerCase()}`}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
      </div>

      <ErrorAlert error={list.error} onRetry={list.reload} />
      {list.items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Number</th>
              <th scope="col">{info.partyLabel}</th>
              <th scope="col">Type</th>
              <th scope="col">Reference Number</th>
              <th scope="col" className="num">Amount</th>
              <th scope="col">Status</th>
              <th scope="col">Last Change</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{formatDate(d.documentDate)}</td>
                <td>
                  <Link to={`/${kind}/${d.id}`} className={d.number ? "id" : undefined}>
                    {d.number ?? "Draft"}
                  </Link>
                </td>
                <td>
                  {d.party.code} · {d.party.name}
                </td>
                <td>{d.subtype}</td>
                <td className="truncate">{d.reference ?? d.narration}</td>
                <td className="num">{formatAmount(d.amount, scale)}</td>
                <td>
                  <StatusBadge status={d.status} />
                </td>
                <td className="muted small">{formatDateTime(d.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!list.loading && !list.error && list.items.length === 0 && (
        <EmptyState action={newLinks}>No {info.title.toLowerCase()} match these filters.</EmptyState>
      )}
      <LoadMore loading={list.loading} hasMore={list.hasMore} onLoadMore={list.loadMore} />
    </>
  );
}
