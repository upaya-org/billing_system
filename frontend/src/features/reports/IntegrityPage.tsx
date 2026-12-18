import { useCallback, useState } from 'react';
import { ledgerApi } from '../../api/ledger';
import { Button } from '../../components/Button';
import { Badge, ErrorAlert, PageHeader, Loading } from '../../components/Feedback';
import { Card } from '../../components/Surfaces';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { formatDateTime } from '../../lib/dates';
import { count } from '../../lib/text';

/** Runs the ledger invariant checks on demand (also nightly): balances, numbering gaps, cash. */
export default function IntegrityPage() {
  useDocumentTitle('Integrity check');
  const [run, setRun] = useState(0);
  const loader = useCallback((s: AbortSignal) => ledgerApi.integrity(s), []);
  const { data, error, loading, reload } = useAsync(loader, run > 0);

  const start = () => (run === 0 ? setRun(1) : reload());

  return (
    <>
      <PageHeader
        title="Integrity check"
        actions={
          <Button variant="primary" onClick={start} disabled={loading}>
            {loading ? 'Checking…' : 'Run checks'}
          </Button>
        }
      >
        Trial balance, derived balances against lines, each voucher balanced, numbering without gaps, cash balances.
      </PageHeader>
      {loading && <Loading label="Checking the books…" />}
      <ErrorAlert error={error} onRetry={reload} />
      {data && !loading && (
        <Card>
          <p>
            {data.ok ? <Badge tone="good">All checks passed</Badge> : <Badge tone="bad">{count(data.violations.length, 'problem')} found</Badge>}{' '}
            <span className="muted small">{formatDateTime(data.checkedAt)}</span>
          </p>
          {data.violations.length > 0 && (
            <ul>
              {data.violations.map((v, i) => (
                <li key={i}>
                  <strong>{v.check}</strong>: {v.detail}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}
