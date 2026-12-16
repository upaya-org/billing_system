import { Badge, EmptyState, PageHeader } from '../../components/Feedback';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { useLabels, useReference } from './ReferenceProvider';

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

      <section className="card">
        <h2>Branches</h2>
        {reference.branches.length === 0 ? (
          <EmptyState>No branches registered yet.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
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
                    <td className="mono">{b.code}</td>
                    <td>{b.name}</td>
                    <td>{labels.segment(b.defaultSegmentId)}</td>
                    <td>{b.active ? <Badge tone="good">Active</Badge> : <Badge tone="bad">Inactive</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Business segments</h2>
        {reference.segments.length === 0 ? (
          <EmptyState>No segments registered yet.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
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
                    <td className="mono">{s.code}</td>
                    <td>{s.name}</td>
                    <td className="mono">{s.path}</td>
                    <td>
                      {s.active ? <Badge tone="good">Active</Badge> : <Badge tone="bad">Inactive</Badge>} {s.hasPostings && <Badge>Posted</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Dimensions</h2>
        {reference.dimensions.length === 0 ? (
          <EmptyState>No dimensions registered yet.</EmptyState>
        ) : (
          reference.dimensions.map((d) => (
            <details key={d.id} className="dimension">
              <summary>
                <strong>{d.name}</strong> <span className="muted small">({d.code})</span> {d.tiedToSegment && <Badge>Tied to segment</Badge>}{' '}
                {!d.active && <Badge tone="bad">Inactive</Badge>} <span className="muted small">{d.values.length} values</span>
              </summary>
              <ul>
                {d.values.map((v) => (
                  <li key={v.id}>
                    <span className="mono">{v.code}</span> · {v.name}
                    {v.segmentId && <span className="muted small"> · {labels.segment(v.segmentId)}</span>}
                    {!v.active && <Badge tone="bad">Inactive</Badge>}
                  </li>
                ))}
              </ul>
            </details>
          ))
        )}
      </section>
    </>
  );
}
