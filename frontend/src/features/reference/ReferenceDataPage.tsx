import { Badge, EmptyState, PageHeader, StatusBadge } from '../../components/Feedback';
import { Card, Table } from '../../components/Surfaces';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useLabels, useReference } from './ReferenceProvider';
import { count } from '../../lib/text';

/**
 * Branches, segments and dimensions as the ledger knows them. Read-only: the Configuration
 * module owns these masters and registers them with the ledger (ledger.reference.sync).
 * Editing screens come with Configuration (Setup > Company, Structure in the menu doc).
 */
export default function ReferenceDataPage() {
  useDocumentTitle('Branches and segments');
  const { reference } = useReference();
  const labels = useLabels();

  return (
    <>
      <PageHeader title="Branches, segments and dimensions">Maintained by the Configuration module; shown here read-only.</PageHeader>

      <Card title="Branches">
        {reference.branches.length === 0 ? (
          <EmptyState>No branches registered yet.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Default segment</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {reference.branches.map((b) => (
                <tr key={b.id}>
                  <td className="id">{b.code}</td>
                  <td>{b.name}</td>
                  <td>{labels.segment(b.defaultSegmentId)}</td>
                  <td><StatusBadge status={b.active ? "Active" : "Inactive"} /></td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title="Business segments">
        {reference.segments.length === 0 ? (
          <EmptyState>No segments registered yet.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Hierarchy path</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {reference.segments.map((s) => (
                <tr key={s.id}>
                  <td className="id">{s.code}</td>
                  <td>{s.name}</td>
                  <td className="id">{s.path}</td>
                  <td>
                    <StatusBadge status={s.active ? "Active" : "Inactive"} /> {s.hasPostings && <Badge>Posted</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title="Dimensions">
        {reference.dimensions.length === 0 ? (
          <EmptyState>No dimensions registered yet.</EmptyState>
        ) : (
          reference.dimensions.map((d) => (
            <details key={d.id} className="dimension">
              <summary>
                <strong>{d.name}</strong> <span className="muted small">({d.code})</span> {d.tiedToSegment && <Badge>Tied to segment</Badge>}{' '}
                {!d.active && <StatusBadge status="Inactive" />} <span className="muted small">{count(d.values.length, 'value')}</span>
              </summary>
              <ul>
                {d.values.map((v) => (
                  <li key={v.id}>
                    <span className="id">{v.code}</span> · {v.name}
                    {v.segmentId && <span className="muted small"> · {labels.segment(v.segmentId)}</span>}
                    {!v.active && <StatusBadge status="Inactive" />}
                  </li>
                ))}
              </ul>
            </details>
          ))
        )}
      </Card>
    </>
  );
}
