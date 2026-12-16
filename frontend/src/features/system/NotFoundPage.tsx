import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';

export default function NotFoundPage() {
  useDocumentTitle('Not found');
  return (
    <div className="card">
      <h1>Page not found</h1>
      <p>
        This address does not exist. <Link to="/">Go to the dashboard</Link>.
      </p>
    </div>
  );
}
