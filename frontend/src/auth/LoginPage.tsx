import { useState, type FormEvent } from 'react';
import { env } from '../config/env';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useAuth } from './AuthProvider';

export function LoginPage() {
  useDocumentTitle('Sign in');
  const { state, signIn } = useAuth();
  const [token, setToken] = useState('');
  const reason = state.status === 'anonymous' ? state.reason : undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    signIn(token);
  };

  return (
    <main className="login">
      <div className="card login-card">
        <h1>Core Finance</h1>
        {reason && (
          <p className="alert alert-warning" role="alert">
            {reason}
          </p>
        )}
        {env.authMode === 'bff' ? (
          <button type="button" className="btn btn-primary btn-block" onClick={() => signIn()}>
            Sign in
          </button>
        ) : (
          <form onSubmit={submit}>
            <p className="muted">
              Development sign-in. Paste an HS256 token signed with the API&apos;s <code>AUTH_DEV_SHARED_SECRET</code>,
              with <code>iss</code> and <code>aud</code> matching the API and the permissions as realm roles. See
              frontend/README.md.
            </p>
            <label className="field">
              <span>Access token</span>
              <textarea
                value={token}
                onChange={(e) => setToken(e.target.value)}
                rows={6}
                spellCheck={false}
                autoComplete="off"
                required
              />
            </label>
            <button type="submit" className="btn btn-primary btn-block">
              Sign in
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
