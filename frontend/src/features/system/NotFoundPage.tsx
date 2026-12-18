import { ButtonLink } from '../../components/Button';
import { EmptyState, PageHeader } from '../../components/Feedback';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';

export default function NotFoundPage() {
  useDocumentTitle('Not found');
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState
        action={
          <ButtonLink variant="primary" to="/">
            Go to the dashboard
          </ButtonLink>
        }
      >
        This address does not exist.
      </EmptyState>
    </>
  );
}
