import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import {
  TRADE_STATUSES,
  tradeApi,
  type TradeKind,
  type TradeSummary,
} from "../../api/documents";
import { useAuth } from "../../auth/AuthProvider";
import { ButtonLink } from "../../components/Button";
import { Field } from "../../components/Field";
import {
  EmptyState,
  ErrorAlert,
  LoadMore,
  PageHeader,
  StatusBadge,
  statusLabel,
} from "../../components/Feedback";
import { Table } from "../../components/Surfaces";
import { useCursorList } from "../../hooks/useCursorList";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useDocumentTitle } from "../../hooks/useDocumentTitle";
import { formatDate, formatDateTime } from "../../lib/dates";
import { formatAmount } from "../../lib/money";
import { useReference } from "../reference/ReferenceProvider";
import { KINDS } from "./kinds";

/** Sales invoices, credit notes, purchase invoices or debit notes, newest change first. */
export default function TradeListPage({ kind }: { kind: TradeKind }) {
  const info = KINDS[kind];
  useDocumentTitle(info.title);
  const { can } = useAuth();
  const { scale } = useReference();
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim(), 300);

  const fetchPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      tradeApi.list(
        kind,
        { status: status || undefined, q: q || undefined, cursor, limit: 100 },
        signal,
      ),
    [kind, status, q],
  );
  const list = useCursorList<TradeSummary>(fetchPage);
  const newLink = can(info.draft) && (
    <ButtonLink variant="primary" to={`/${kind}/new`}>
      Create {info.singular}
    </ButtonLink>
  );

  return (
    <>
      <PageHeader title={info.title} actions={newLink}>
        {info.original
          ? `Corrections to issued ${KINDS[info.original].title.toLowerCase()}. Issuing posts the voucher.`
          : "Drafts, documents waiting for approval and issued ones. Issuing posts the voucher and gives the number."}
      </PageHeader>
      <div className="toolbar">
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All Statuses</option>
            {TRADE_STATUSES.map((s) => (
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
              <th scope="col">Document Number</th>
              <th scope="col">{info.partyLabel}</th>
              <th scope="col">Reference Number</th>
              <th scope="col" className="num">
                Net Amount
              </th>
              <th scope="col">Status</th>
              <th scope="col">Last Change</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{formatDate(d.documentDate)}</td>
                <td>
                  <Link
                    to={`/${kind}/${d.id}`}
                    className={d.number ? "id" : undefined}
                  >
                    {d.number ?? "Draft"}
                  </Link>
                </td>
                <td>{d.party ? `${d.party.code} · ${d.party.name}` : ""}</td>
                <td className="truncate">
                  {d.supplierInvoiceNo ?? d.externalReference ?? d.narration}
                </td>
                <td className="num">{formatAmount(d.total, scale)}</td>
                <td>
                  <StatusBadge status={d.status} />
                </td>
                <td className="muted small">{formatDateTime(d.updatedAt)}</td>
                <td>
                  {d.status === "Issued" && (
                    <ButtonLink size="sm" to={`/${kind}/${d.id}?print=1`}>
                      Print
                    </ButtonLink>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!list.loading && !list.error && list.items.length === 0 && (
        <EmptyState action={newLink}>
          No {info.title.toLowerCase()} match these filters.
        </EmptyState>
      )}
      <LoadMore
        loading={list.loading}
        hasMore={list.hasMore}
        onLoadMore={list.loadMore}
      />
    </>
  );
}
