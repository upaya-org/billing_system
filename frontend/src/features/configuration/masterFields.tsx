import { useCallback, useMemo } from 'react';
import { configurationApi, type MasterRow } from '../../api/configuration';
import { Checkbox, Field } from '../../components/Field';
import { useAsync } from '../../hooks/useAsync';
import { EMPTY, formatDate } from '../../lib/dates';
import { formatAmount } from '../../lib/money';
import { codeLabel } from '../../lib/voucherTypes';
import { useLabels, useReference } from '../reference/ReferenceProvider';
import type { MasterField } from './masterSpecs';

export type FormValue = string | boolean | string[];
export type FormValues = Record<string, FormValue>;

const rowLabel = (r: MasterRow) =>
  [r.code ?? r.slug, r.name ?? r.label].filter((x) => typeof x === 'string' && x).join(' · ') || String(r.id);

export interface RefOptions {
  options: (ref: string) => { id: string; label: string }[];
  label: (ref: string, id: unknown) => string;
  loading: boolean;
}

/** Choices for every ref field: ledger reference data, or configuration masters loaded once per screen. */
export function useRefOptions(fields: MasterField[]): RefOptions {
  const { accounts, reference } = useReference();
  const labels = useLabels();
  const resources = useMemo(
    () => [...new Set(fields.filter((f) => f.kind === 'ref' && f.ref !== 'account' && f.ref !== 'segment').map((f) => f.ref!))],
    [fields],
  );
  const key = resources.join(',');
  const loader = useCallback(
    async (signal: AbortSignal) => {
      const lists = await Promise.all(key.split(',').map((r) => configurationApi.list(r, {}, signal)));
      return new Map(key.split(',').map((r, i) => [r, lists[i]!.items]));
    },
    [key],
  );
  const loaded = useAsync(loader, key !== '');

  return useMemo(() => {
    const options = (ref: string) => {
      if (ref === 'account') return accounts.filter((a) => a.active).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }));
      if (ref === 'segment') return reference.segments.filter((s) => s.active).map((s) => ({ id: s.id, label: `${s.code} · ${s.name}` }));
      return (loaded.data?.get(ref) ?? []).map((r) => ({ id: r.id, label: rowLabel(r) }));
    };
    const label = (ref: string, id: unknown) => {
      if (typeof id !== 'string' || !id) return '';
      if (ref === 'account') return labels.account(id);
      if (ref === 'segment') return labels.segment(id);
      const row = loaded.data?.get(ref)?.find((r) => r.id === id);
      return row ? rowLabel(row) : id;
    };
    return { options, label, loading: loaded.loading };
  }, [accounts, reference.segments, labels, loaded.data, loaded.loading]);
}

/** A stored value as the form holds it. */
export function toFormValue(field: MasterField, value: unknown): FormValue {
  if (field.kind === 'bool') return value === true || (value === undefined && field.key === 'active');
  if (field.kind === 'enums') return Array.isArray(value) ? value.map(String) : [];
  return value === null || value === undefined ? '' : String(value);
}

/** The form's value as the API takes it; undefined means "leave it out". */
export function toApiValue(field: MasterField, value: FormValue): unknown {
  if (field.kind === 'bool' || field.kind === 'enums') return value;
  const s = String(value).trim();
  if (s === '') return null;
  return field.kind === 'int' ? Number(s) : s;
}

/** A stored value for a table cell. */
export function displayValue(field: MasterField, value: unknown, refs: RefOptions, scale: number): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  switch (field.kind) {
    case 'bool':
      return value ? 'Yes' : 'No';
    case 'enums':
      return Array.isArray(value) ? value.map((v) => codeLabel(String(v))).join(', ') : codeLabel(String(value));
    case 'ref':
      return refs.label(field.ref!, value);
    case 'amount':
      return formatAmount(String(value), scale);
    case 'date':
      return formatDate(String(value));
    default:
      return String(value);
  }
}

/** The control for one field, inside its labelled Field. */
export function FieldControl({ field, value, onChange, refs, disabled, error, setup }: {
  field: MasterField;
  value: FormValue;
  onChange: (v: FormValue) => void;
  refs: RefOptions;
  disabled?: boolean;
  error?: string;
  /** The setup guide's marker, e.g. "branches.code". */
  setup?: string;
}) {
  if (field.kind === 'bool') return <Checkbox label={field.label} checked={value === true} disabled={disabled} onChange={onChange} setup={setup} />;
  const s = typeof value === 'string' ? value : '';
  let control;
  switch (field.kind) {
    case 'textarea':
      control = <textarea value={s} rows={3} maxLength={2000} required={field.required} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'enum':
      control = (
        <select value={s} required={field.required} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">{field.required ? 'Select' : 'None'}</option>
          {field.options!.map((o) => (
            <option key={o} value={o}>
              {codeLabel(o)}
            </option>
          ))}
        </select>
      );
      break;
    case 'enums': {
      const list = Array.isArray(value) ? value : [];
      return (
        <fieldset className="checks">
          <legend>{field.label}</legend>
          {field.options!.map((o) => (
            <Checkbox
              key={o}
              label={codeLabel(o)}
              checked={list.includes(o)}
              disabled={disabled}
              onChange={(on) => onChange(on ? [...list, o] : list.filter((x) => x !== o))}
            />
          ))}
          {error && (
            <span className="field-error" role="alert">
              {error}
            </span>
          )}
        </fieldset>
      );
    }
    case 'ref':
      control = (
        <select value={s} required={field.required} disabled={disabled || refs.loading} onChange={(e) => onChange(e.target.value)}>
          <option value="">{refs.loading ? 'Loading…' : field.required ? 'Select' : 'None'}</option>
          {refs.options(field.ref!).map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
          {s && !refs.options(field.ref!).some((o) => o.id === s) && <option value={s}>{refs.label(field.ref!, s)}</option>}
        </select>
      );
      break;
    default:
      control = (
        <input
          type={field.kind === 'date' ? 'date' : 'text'}
          inputMode={field.kind === 'int' ? 'numeric' : field.kind === 'amount' || field.kind === 'pct' ? 'decimal' : undefined}
          value={s}
          maxLength={field.maxLength}
          required={field.required}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
  return (
    <Field label={field.label} error={error} hint={field.hint} setup={setup}>
      {control}
    </Field>
  );
}
