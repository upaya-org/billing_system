import { memo, type Dispatch } from 'react';
import type { Account, Dimension } from '../../api/types';
import { Button } from '../../components/Button';
import { AccountSelect, SubLedgerSelect } from '../../components/Pickers';
import { Card, Table } from '../../components/Surfaces';
import { formatAmount } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import type { LineAction, LineDraft, Totals } from './journalLines';

interface LineRowProps {
  index: number;
  line: LineDraft;
  account: Account | undefined;
  accountFilter: (a: Account) => boolean;
  dimensions: Dimension[];
  segmentId: string;
  error: string | undefined;
  dispatch: Dispatch<LineAction>;
}

/** Memoised: typing in one line re-renders that line only, which keeps long vouchers fast. */
const LineRow = memo(function LineRow({ index, line, account, accountFilter, dimensions, segmentId, error, dispatch }: LineRowProps) {
  const update = (patch: Partial<Omit<LineDraft, 'key'>>) => dispatch({ type: 'update', key: line.key, patch });
  const n = index + 1;
  return (
    <>
      <tr className={error ? 'row-invalid' : undefined}>
        <td>{n}</td>
        <td>
          <AccountSelect
            value={line.accountId}
            filter={accountFilter}
            aria-label={`Line ${n} account`}
            onChange={(accountId) => update({ accountId, subLedger: null })}
          />
        </td>
        <td>
          {account?.subLedgerTypeId ? (
            <SubLedgerSelect
              typeId={account.subLedgerTypeId}
              value={line.subLedger}
              aria-label={`Line ${n} sub-ledger`}
              onChange={(subLedger) => update({ subLedger })}
            />
          ) : (
            <span className="muted small">None</span>
          )}
        </td>
        <td className="num">
          <input
            inputMode="decimal"
            className="amount"
            value={line.debit}
            aria-label={`Line ${n} debit`}
            onChange={(e) => update({ debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })}
          />
        </td>
        <td className="num">
          <input
            inputMode="decimal"
            className="amount"
            value={line.credit}
            aria-label={`Line ${n} credit`}
            onChange={(e) => update({ credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })}
          />
        </td>
        <td>
          <input value={line.narration} maxLength={500} aria-label={`Line ${n} narration`} onChange={(e) => update({ narration: e.target.value })} />
        </td>
        <td>
          <Button variant="icon" aria-label={`Remove line ${n}`} onClick={() => dispatch({ type: 'remove', key: line.key })}>
            ×
          </Button>
        </td>
      </tr>
      {dimensions.length > 0 && (
        <tr className="row-dimensions">
          <td />
          <td colSpan={6}>
            <div className="dimension-pickers">
              {dimensions.map((d) => (
                <label key={d.id} className="inline-field">
                  <span>{d.name}</span>
                  <select
                    value={line.dimensions[d.id] ?? ''}
                    onChange={(e) => update({ dimensions: { ...line.dimensions, [d.id]: e.target.value } })}
                  >
                    <option value="">None</option>
                    {d.values
                      // Segment-tied values only from this voucher's segment (FR-GL-7).
                      .filter((v) => (v.active && (!d.tiedToSegment || v.segmentId === segmentId)) || v.id === line.dimensions[d.id])
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.code} · {v.name}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          </td>
        </tr>
      )}
      {error && (
        <tr className="row-error">
          <td />
          <td colSpan={6} role="alert">
            {error}
          </td>
        </tr>
      )}
    </>
  );
});

interface LinesCardProps {
  lines: LineDraft[];
  dispatch: Dispatch<LineAction>;
  accountFilter: (a: Account) => boolean;
  dimensions: Dimension[];
  segmentId: string;
  /** The message to show under a line, by line key. */
  errors: (key: string) => string | undefined;
  sum: Totals;
}

/** The editable lines of a journal or opening-balance voucher, with live totals. */
export function LinesCard({ lines, dispatch, accountFilter, dimensions, segmentId, errors, sum }: LinesCardProps) {
  const { accountById, scale } = useReference();
  return (
    <Card title="Lines">
      <Table className="lines-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Account</th>
            <th scope="col">Sub-ledger</th>
            <th scope="col" className="num">
              Debit
            </th>
            <th scope="col" className="num">
              Credit
            </th>
            <th scope="col">Narration</th>
            <th scope="col">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <LineRow
              key={line.key}
              index={i}
              line={line}
              account={accountById.get(line.accountId)}
              accountFilter={accountFilter}
              dimensions={dimensions}
              segmentId={segmentId}
              error={errors(line.key)}
              dispatch={dispatch}
            />
          ))}
        </tbody>
        <tfoot>
          <tr className="row-total">
            <td colSpan={3}>
              <Button size="sm" onClick={() => dispatch({ type: 'add' })}>
                Add line
              </Button>
            </td>
            <td className="num">{formatAmount(sum.debit, scale)}</td>
            <td className="num">{formatAmount(sum.credit, scale)}</td>
            <td colSpan={2} className={sum.balanced ? 'good' : 'bad'} aria-live="polite">
              {sum.balanced ? 'Balanced' : `Difference ${formatAmount(sum.difference.abs(), scale)}`}
            </td>
          </tr>
        </tfoot>
      </Table>
    </Card>
  );
}
