import { useParams } from 'react-router-dom';
import NotFoundPage from '../system/NotFoundPage';
import { MasterTable, type FormExtension } from './MasterTable';
import { screenOf } from './masterSpecs';
import { ServiceTaxes } from './ServiceTaxes';

/** Extra form content for some screens. */
const EXTENSIONS: Record<string, FormExtension> = { services: ServiceTaxes };

/** /setup/:resource, or a fixed resource from the route (approval rules). */
export default function MasterPage({ resource }: { resource?: string }) {
  const params = useParams();
  const screen = screenOf(resource ?? params.resource);
  return screen ? <MasterTable key={screen.resource} screen={screen} extension={EXTENSIONS[screen.resource]} /> : <NotFoundPage />;
}
