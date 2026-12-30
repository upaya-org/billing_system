import { useState, type FormEvent } from 'react';
import { isApiError } from '../api/errors';
import { AuthShell } from '../components/Brand';
import { Button } from '../components/Button';
import { Alert, ErrorAlert } from '../components/Feedback';
import { Field } from '../components/Field';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { signInApi } from './session';

/** /set-password?token=...: the link from an invite or a reset email. Works signed out. */
export function SetPasswordPage() {
  useDocumentTitle('Set password');
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const mismatch = repeat.length > 0 && repeat !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    setPending(true);
    setError(null);
    try {
      await signInApi.setPassword(token, password);
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };
  const apiError = isApiError(error) ? error : undefined;
  const toSignIn = () => window.location.assign('/');

  if (done) {
    return (
      <AuthShell title="Password set">
        <Alert tone="success">Your password is set. Sign in with your email and the new password.</Alert>
        <Button variant="primary" block onClick={toSignIn}>
          Sign in
        </Button>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Set your password" intro="Upaya billing and accounting.">
      {!token ? (
        <Alert tone="error">This link is incomplete. Open the link from the email again, or ask for a new one.</Alert>
      ) : (
        <form className="form" onSubmit={submit}>
          <Field label="New password" hint="At least 10 characters. A short sentence is easy to remember." error={apiError?.fieldErrors?.password}>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} maxLength={128} required autoFocus />
          </Field>
          <Field label="Repeat password" error={mismatch ? 'The two passwords differ.' : undefined}>
            <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" required />
          </Field>
          {apiError && !apiError.fieldErrors?.password && <ErrorAlert error={apiError} />}
          <Button type="submit" variant="primary" block disabled={pending || mismatch || password.length < 10}>
            {pending ? 'Saving…' : 'Set password'}
          </Button>
        </form>
      )}
      <Button variant="ghost" block onClick={toSignIn}>
        Back to sign in
      </Button>
    </AuthShell>
  );
}
