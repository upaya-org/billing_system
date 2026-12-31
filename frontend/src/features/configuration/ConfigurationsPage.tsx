import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { visibleNav } from '../../components/nav';
import { PageHeader } from '../../components/Feedback';
import { Card, Tiles } from '../../components/Surfaces';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { screenOf } from './masterSpecs';

/** Configurations overview: the same groups as the menu and the side menu, one card each. */
export default function ConfigurationsPage() {
  useDocumentTitle('Configurations');
  const { can } = useAuth();
  const group = visibleNav(can).find((g) => g.group === 'Configurations');
  return (
    <>
      <PageHeader title="Configurations">The lists that documents and bills draw on. Changes to structure reach the ledger at once.</PageHeader>
      <Tiles>
        {group?.sections.map((s) => (
          <Card key={s.title} title={s.title ?? ''}>
            <ul className="link-list">
              {s.items.map((i) => {
                const write = screenOf(i.to.replace(/^\/setup\//, ''))?.permission;
                return (
                  <li key={i.to}>
                    <Link to={i.to}>{i.label}</Link>
                    {write && !can(write) && <span className="muted small"> · view only</span>}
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
