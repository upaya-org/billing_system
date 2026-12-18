import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { StatementSection } from '../../api/types';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { BranchSelect, SegmentSelect } from '../../components/Pickers';
import { isIsoDate, startOfMonthIso, todayIso } from '../../lib/dates';
import { formatAmount } from '../../lib/money';

export interface ReportFilter {
  from: string;
  to: string;
  branchId?: string;
  segmentId?: string;
}

/** Date range (or one date with `asOf`), branch and segment; the report runs on "Run", not per keystroke. */
export function ReportToolbar({ asOf, onRun, busy, children }: { asOf?: boolean; onRun: (f: ReportFilter) => void; busy: boolean; children?: ReactNode }) {
  const [f, setF] = useState<ReportFilter>({ from: startOfMonthIso(), to: todayIso(), branchId: '', segmentId: '' });
  const valid = isIsoDate(f.to) && (asOf || (isIsoDate(f.from) && f.to >= f.from));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) onRun({ ...f, branchId: f.branchId || undefined, segmentId: f.segmentId || undefined });
  };
  return (
    <form className="toolbar" onSubmit={submit}>
      {!asOf && (
        <Field label="From">
          <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </Field>
      )}
      <Field label={asOf ? 'As of' : 'To'} error={valid ? undefined : asOf ? 'Pick a date' : 'Pick a valid range'}>
        <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
      </Field>
      <Field label="Branch">
        <BranchSelect value={f.branchId ?? ''} onChange={(v) => setF({ ...f, branchId: v })} placeholder="All branches" />
      </Field>
      <Field label="Segment">
        <SegmentSelect value={f.segmentId ?? ''} onChange={(v) => setF({ ...f, segmentId: v })} placeholder="All segments" />
      </Field>
      {children}
      <Button type="submit" variant="primary" disabled={!valid || busy}>
        Run
      </Button>
    </form>
  );
}

/** One statement section (Income, Assets, …): account rows, a subtotal per group, the section total. */
export function SectionRows({ title, section, scale, extra }: { title: string; section: StatementSection; scale: number; extra?: { label: string; amount: string } }) {
  return (
    <>
      <tr>
        <th scope="rowgroup" colSpan={2}>
          {title}
        </th>
      </tr>
      {section.groups.map((g) => (
        <Fragment key={g.group.id}>
          {g.accounts.map((a) => (
            <tr key={a.id}>
              <td>
                <Link to={`/accounts/${a.id}`}>
                  {a.code} · {a.name}
                </Link>
              </td>
              <td className="num">{formatAmount(a.amount, scale)}</td>
            </tr>
          ))}
          <tr className="row-subtotal">
            <td>{g.group.name}</td>
            <td className="num">{formatAmount(g.total, scale)}</td>
          </tr>
        </Fragment>
      ))}
      {extra && (
        <tr>
          <td>{extra.label}</td>
          <td className="num">{formatAmount(extra.amount, scale)}</td>
        </tr>
      )}
      <tr className="row-total">
        <td>Total {title.toLowerCase()}</td>
        <td className="num">{formatAmount(section.total, scale)}</td>
      </tr>
    </>
  );
}

/** CSV rows of a section, for the reports' Export CSV. */
export const sectionCsv = (title: string, s: StatementSection): string[][] => [
  ...s.groups.flatMap((g) => g.accounts.map((a) => [title, g.group.name, a.code, a.name, a.amount])),
  [title, '', '', `Total ${title.toLowerCase()}`, s.total],
];
