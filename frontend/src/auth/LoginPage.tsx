import { useState, type FormEvent } from 'react';
import { AuthShell } from '../components/Brand';
import { Button } from '../components/Button';
import { Alert } from '../components/Feedback';
import { Field } from '../components/Field';
import { env } from '../config/env';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useAuth } from './AuthProvider';

export function LoginPage() {
  useDocumentTitle('Sign in');
  const { state, signIn } = useAuth();
  const [token, setToken] = useState('');
  const reason = state.status === 'anonymous' ? state.reason : undefined;
  // The API sends a failed or cancelled Keycloak sign-in back to /login?error=signin_failed.
  const failed = new URLSearchParams(window.location.search).get('error') === 'signin_failed';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    signIn(token);
  };

  return (
    <AuthShell title="Sign in" intro="Upaya billing and accounting.">
      {reason && <Alert tone="warning">{reason}</Alert>}
      {failed && <Alert tone="error">Sign-in did not finish. Try again, or ask your administrator to check your account.</Alert>}
      {env.authMode === 'bff' ? (
        <>
          <p className="muted">You sign in on the Upaya sign-in page, then come back here.</p>
          <Button variant="primary" block onClick={() => signIn()}>
            Sign in
          </Button>
          <p className="muted small">No account yet? Ask your administrator.</p>
        </>
      ) : (
        <form className="form" onSubmit={submit}>
          <Alert tone="info">
            Development sign-in. Paste an HS256 token signed with the API&apos;s <code>AUTH_DEV_SHARED_SECRET</code>, with{' '}
            <code>iss</code> and <code>aud</code> matching the API and the permissions as realm roles. See frontend/README.md.
          </Alert>
          <Field label="Access token">
            <textarea value={token} onChange={(e) => setToken(e.target.value)} rows={6} spellCheck={false} autoComplete="off" required />
          </Field>
          <Button type="submit" variant="primary" block>
            Sign in
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
