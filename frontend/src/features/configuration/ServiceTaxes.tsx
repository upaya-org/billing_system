import { useCallback, useEffect, useState } from 'react';
import { configurationApi, type MasterRow } from '../../api/configuration';
import { Checkbox } from '../../components/Field';
import { useAsync } from '../../hooks/useAsync';
import { formatAmount, toDecimal } from '../../lib/money';
import { useReference } from '../reference/ReferenceProvider';
import type { FormExtensionProps } from './MasterTable';

/**
 * The taxes a service charges by default (spec step 8): one tick box per document-level tax code,
 * saved after the service with PUT services/:id/taxes. Unticking every VAT code asks once; the
 * server then links the exempt code. The preview prices one unit at the default rate.
 */
export function ServiceTaxes({ row, values, bind }: FormExtensionProps) {
  const { scale } = useReference();
  const codes = useAsync(useCallback((s: AbortSignal) => configurationApi.list('tax-codes', { active: 'true' }, s), []));
  const rates = useAsync(useCallback((s: AbortSignal) => configurationApi.list('tax-rates', {}, s), []));
  const types = useAsync(useCallback((s: AbortSignal) => configurationApi.list('tax-types', {}, s), []));
  const current = useAsync(
    useCallback((s: AbortSignal) => configurationApi.serviceTaxes(row!.id, s), [row]),
    Boolean(row),
  );
  const vatType = (types.data?.items ?? []).find((t) => t.code === 'VAT')?.id;
  const list = (codes.data?.items ?? [])
    .filter((c) => c.active !== false && (c.applicationPoint ?? 'Document') === 'Document' && !c.isExempt && !c.isZeroRated)
    .sort((a, b) => Number(a.calcOrder) - Number(b.calcOrder));
  const [ticked, setTicked] = useState<string[] | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  // New service: VAT is ticked; an existing one starts from what it has.
  useEffect(() => {
    if (ticked !== null || !codes.data || !types.data) return;
    if (row && !current.data) return;
    setTicked(row ? current.data!.taxCodeIds : list.filter((c) => c.taxTypeId === vatType).slice(0, 1).map((c) => c.id));
  }, [ticked, codes.data, types.data, row, current.data, list, vatType]);

  const chosen = ticked ?? [];
  const hasVat = list.some((c) => chosen.includes(c.id) && c.taxTypeId === vatType);
  const toggle = (id: string, on: boolean) => {
    const c = list.find((x) => x.id === id);
    // One VAT code at most: ticking one unticks the other.
    const rest = chosen.filter((x) => x !== id && !(on && c?.taxTypeId === vatType && list.find((y) => y.id === x)?.taxTypeId === vatType));
    setTicked(on ? [...rest, id] : rest);
    setConfirmed(false);
  };

  bind({
    beforeSave: () =>
      ticked === null ? 'The tax codes are still loading.' : !hasVat && !confirmed ? 'Tick VAT, or confirm the service is exempt.' : null,
    afterSave: async (saved: MasterRow) => {
      // Only the ticked codes the list knows: an exempt code the server linked stays as it is.
      const ids = chosen.filter((id) => list.some((c) => c.id === id));
      try {
        await configurationApi.putServiceTaxes(saved.id, { taxCodeIds: ids, confirmExempt: !hasVat });
        return true;
      } catch {
        return false;
      }
    },
  });

  // Preview: 250.00 + VAT 13% = 282.50 (compound codes on the running total), at today's rates.
  const today = new Date().toISOString().slice(0, 10);
  const rateOf = (codeId: string) =>
    (rates.data?.items ?? []).find(
      (r) => r.taxCodeId === codeId && String(r.effectiveFrom) <= today && (!r.effectiveTo || String(r.effectiveTo) >= today),
    )?.rate;
  const rate = toDecimal(String(values.defaultRate || '0'));
  let total = rate;
  const parts: string[] = [];
  for (const c of list.filter((x) => chosen.includes(x.id))) {
    const pct = toDecimal(String(rateOf(c.id) ?? '0'));
    const base = c.isCompound ? total : rate;
    total = total.plus(base.times(pct).dividedBy(100).toDecimalPlaces(scale));
    parts.push(`${String(c.name)} ${pct.toFixed()}%`);
  }

  return (
    <fieldset className="field span-2" data-setup="services.taxes">
      <legend>Taxes</legend>
      {list.length === 0 && !codes.loading && <p className="muted small">No tax codes yet: set up taxes first.</p>}
      {list.map((c) => (
        <Checkbox key={c.id} label={String(c.name)} checked={chosen.includes(c.id)} onChange={(on) => toggle(c.id, on)} />
      ))}
      {!hasVat && ticked !== null && (
        <Checkbox label="This service is exempt from VAT" checked={confirmed} onChange={setConfirmed} />
      )}
      {!rate.isZero() && (
        <p className="muted small" aria-live="polite">
          {formatAmount(rate, scale)}
          {parts.length ? ` + ${parts.join(' + ')}` : ''} = {formatAmount(total, scale)}
        </p>
      )}
    </fieldset>
  );
}
