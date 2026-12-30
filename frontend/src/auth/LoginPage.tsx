import { useState, type FormEvent } from 'react';
import { isApiError } from '../api/errors';
import { AuthShell } from '../components/Brand';
import { Button } from '../components/Button';
import { Alert, ErrorAlert } from '../components/Feedback';
import { Field } from '../components/Field';
import { env } from '../config/env';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useAuth } from './AuthProvider';
import { signInApi } from './session';

type Step = { kind: 'password' } | { kind: 'code'; challenge: string; sentTo: string } | { kind: 'forgot' } | { kind: 'forgotSent' };

export function LoginPage() {
  useDocumentTitle('Sign in');
  const { state } = useAuth();
  const reason = state.status === 'anonymous' ? state.reason : undefined;
  return (
    <AuthShell title="Sign in" intro="Upaya billing and accounting.">
      {reason && <Alert tone="warning">{reason}</Alert>}
      {env.authMode === 'bff' ? <PasswordSignIn /> : <DevTokenSignIn />}
    </AuthShell>
  );
}

/** Email and password, then the emailed code when 2FA applies; or a reset link. */
function PasswordSignIn() {
  const { signIn } = useAuth();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await signInApi.login(email.trim(), password);
      setPassword('');
      if (r.status === 'mfaRequired') setStep({ kind: 'code', challenge: r.challenge, sentTo: r.sentTo });
      else signIn();
    });
  };
  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    if (step.kind !== 'code') return;
    void run(async () => {
      await signInApi.verifyCode(step.challenge, code.trim());
      signIn();
    });
  };
  const submitForgot = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await signInApi.forgot(email.trim());
      setStep({ kind: 'forgotSent' });
    });
  };
  const back = () => {
    setStep({ kind: 'password' });
    setCode('');
    setError(null);
  };
  const apiError = isApiError(error) ? error : undefined;

  if (step.kind === 'code') {
    return (
      <form className="form" onSubmit={submitCode}>
        <p>We emailed a 6-digit code to {step.sentTo}. It works for 10 minutes.</p>
        <Field label="Code">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            required
            autoFocus
          />
        </Field>
        {apiError && <ErrorAlert error={apiError} />}
        <Button type="submit" variant="primary" block disabled={pending || code.length !== 6}>
          {pending ? 'Checking…' : 'Sign in'}
        </Button>
        <Button variant="ghost" block onClick={back}>
          Start again
        </Button>
      </form>
    );
  }
  if (step.kind === 'forgot' || step.kind === 'forgotSent') {
    return step.kind === 'forgotSent' ? (
      <>
        <Alert tone="success">If {email.trim()} has an account, a link to set a new password is on its way. It works for 1 hour.</Alert>
        <Button block onClick={back}>
          Back to sign in
        </Button>
      </>
    ) : (
      <form className="form" onSubmit={submitForgot}>
        <p>Enter your email and we will send a link to set a new password.</p>
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
        </Field>
        {apiError && <ErrorAlert error={apiError} />}
        <Button type="submit" variant="primary" block disabled={pending}>
          {pending ? 'Sending…' : 'Send link'}
        </Button>
        <Button variant="ghost" block onClick={back}>
          Back to sign in
        </Button>
      </form>
    );
  }
  return (
    <form className="form" onSubmit={submitPassword}>
      <Field label="Email">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
      </Field>
      <Field label="Password">
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      </Field>
      {apiError && <ErrorAlert error={apiError} />}
      <Button type="submit" variant="primary" block disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </Button>
      <Button variant="ghost" block onClick={() => setStep({ kind: 'forgot' })}>
        Forgot password?
      </Button>
      <p className="muted small">No account yet? Ask your administrator.</p>
    </form>
  );
}

function DevTokenSignIn() {
  const { signIn } = useAuth();
  const [token, setToken] = useState('');
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        signIn(token);
      }}
    >
      <Alert tone="info">
        Development sign-in. Paste an HS256 token signed with the API&apos;s <code>AUTH_DEV_SHARED_SECRET</code>, with <code>iss</code> and{' '}
        <code>aud</code> matching the API and the permissions in <code>realm_access.roles</code>. See frontend/README.md.
      </Alert>
      <Field label="Access token">
        <textarea value={token} onChange={(e) => setToken(e.target.value)} rows={6} spellCheck={false} autoComplete="off" required />
      </Field>
      <Button type="submit" variant="primary" block>
        Sign in
      </Button>
    </form>
  );
}
