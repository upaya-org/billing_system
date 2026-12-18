import { useParams } from 'react-router-dom';
import NotFoundPage from '../system/NotFoundPage';
import { MasterTable } from './MasterTable';
import { screenOf } from './masterSpecs';

/** /setup/:resource, or a fixed resource from the route (approval rules). */
export default function MasterPage({ resource }: { resource?: string }) {
  const params = useParams();
  const screen = screenOf(resource ?? params.resource);
  return screen ? <MasterTable key={screen.resource} screen={screen} /> : <NotFoundPage />;
}
