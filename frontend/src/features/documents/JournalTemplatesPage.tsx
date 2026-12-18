import { useCallback } from 'react';
import { documentsApi, type JournalTemplate } from '../../api/documents';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { Button, ButtonLink } from '../../components/Button';
import { Badge, EmptyState, ErrorAlert, PageHeader, Spinner } from '../../components/Feedback';
import { Table } from '../../components/Surfaces';
import { useToast } from '../../components/Toast';
import { useAsync } from '../../hooks/useAsync';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useMutation } from '../../hooks/useMutation';
import { useLabels } from '../reference/ReferenceProvider';

/**
 * Journal templates (FR-JV-1). New ones are made from a journal's lines ("Save lines as
 * template" on the journal form); here they are switched on or off.
 */
export default function JournalTemplatesPage() {
  useDocumentTitle('Journal templates');
  const { can } = useAuth();
  const notify = useToast();
  const labels = useLabels();
  const list = useAsync(useCallback((s: AbortSignal) => documentsApi.listTemplates(s), []));
  const toggle = useMutation(
    useCallback((t: JournalTemplate) => documentsApi.updateTemplate(t.id, { active: !t.active, rowVersion: t.rowVersion }), []),
  );
  const onToggle = async (t: JournalTemplate) => {
    const updated = await toggle.run(t);
    if (!updated) return;
    list.setData((prev) => ({ items: (prev?.items ?? []).map((x) => (x.id === updated.id ? updated : x)) }));
    notify(`Template ${updated.name} ${updated.active ? 'switched on' : 'switched off'}.`);
  };
  const manage = can(P.TemplatesManage);

  return (
    <>
      <PageHeader
        title="Journal templates"
        actions={
          can(P.DocJournalsDraft) && (
            <ButtonLink variant="primary" to="/journals/new">
              New journal voucher
            </ButtonLink>
          )
        }
      >
        To add a template, fill in a journal and choose Save lines as template.
      </PageHeader>
      {list.loading && <Spinner />}
      <ErrorAlert error={list.error ?? toggle.error} onRetry={list.error ? list.reload : undefined} />
      {list.data && list.data.items.length === 0 && <EmptyState>No templates yet.</EmptyState>}
      {list.data && list.data.items.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Business segment</th>
              <th scope="col" className="num">
                Lines
              </th>
              <th scope="col">Status</th>
              {manage && (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {list.data.items.map((t) => (
              <tr key={t.id} className={t.active ? undefined : 'row-inactive'}>
                <td>{t.name}</td>
                <td>{t.segmentId ? labels.segment(t.segmentId) : <span className="muted">Any</span>}</td>
                <td className="num">{t.lines.length}</td>
                <td>{t.active ? <Badge tone="good">Active</Badge> : <Badge>Inactive</Badge>}</td>
                {manage && (
                  <td className="row-actions">
                    <Button size="sm" disabled={toggle.pending} onClick={() => void onToggle(t)}>
                      {t.active ? 'Switch off' : 'Switch on'}
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
