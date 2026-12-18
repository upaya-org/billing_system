import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './Button';

interface Props {
  children: ReactNode;
  /** When this value changes (e.g. the route), a caught error is cleared. */
  resetKey?: unknown;
  /** Smaller fallback for a section of a page instead of the whole screen. */
  inline?: boolean;
}

interface State {
  error: Error | null;
}

/**
 * Catches render errors so one broken screen never blanks the app. Error boundaries
 * can only be class components in React (getDerivedStateFromError / componentDidCatch).
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // ponytail: console only; send to the error tracker once one is chosen (PROGRESS.md).
    console.error('Render error', error, info.componentStack);
  }

  override componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  private reset = () => this.setState({ error: null });

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className={this.props.inline ? 'alert alert-error' : 'card error-screen'} role="alert">
        <h2>Something went wrong on this screen</h2>
        <p className="muted">Your data is safe: nothing is saved unless the server confirmed it.</p>
        {import.meta.env.DEV && <pre className="error-detail">{error.message}</pre>}
        <div className="actions">
          <Button variant="primary" onClick={this.reset}>
            Try again
          </Button>
          <Button variant="ghost" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        </div>
      </div>
    );
  }
}
