import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { P } from '../../auth/permissions';
import { PageHeader } from '../../components/Feedback';
import { Card, Tiles } from '../../components/Surfaces';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { MASTER_GROUPS, screenOf } from './masterSpecs';

/** Setup > Masters: every configuration master, grouped as in docs/menu-structure.md. */
export default function ConfigurationsPage() {
  useDocumentTitle('Masters');
  const { can } = useAuth();
  return (
    <>
      <PageHeader title="Masters">The lists that documents and bills draw on. Changes to structure reach the ledger at once.</PageHeader>
      <Tiles>
        {can(P.ConfigView) &&
          MASTER_GROUPS.map((g) => (
            <Card key={g.title} title={g.title}>
              <ul className="link-list">
                {g.resources.map((r) => {
                  const s = screenOf(r)!;
                  return (
                    <li key={r}>
                      <Link to={`/setup/${r}`}>{s.title}</Link>
                      {!can(s.permission) && <span className="muted small"> · view only</span>}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
      </Tiles>
    </>
  );
}
