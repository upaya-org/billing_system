import { Component } from 'react';
import { Button } from '../components/Button';

interface Props {
  /** Total idle time before sign-out (security S-11: 30 minutes proposed). */
  timeoutMs: number;
  /** How long before sign-out the warning shows. */
  warningMs?: number;
  onTimeout: () => void;
  /** Called on activity at most once a minute, to keep the server session alive (bff mode). */
  keepAlive?: () => void;
}

interface State {
  warning: boolean;
  secondsLeft: number;
}

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/**
 * Signs the user out after a period without input (docs/security.md 2.3, idle timeout).
 *
 * A class component on purpose: it owns long-lived window listeners and timers whose
 * set-up and tear-down map one-to-one to componentDidMount / componentWillUnmount, and
 * activity events must not re-render anything until the warning is due.
 * Activity in other tabs is not shared yet (see PROGRESS.md).
 */
export class IdleTimeout extends Component<Props, State> {
  override state: State = { warning: false, secondsLeft: 0 };

  private lastActivity = Date.now();
  private lastKeepAlive = Date.now();
  private ticker: ReturnType<typeof setInterval> | undefined;

  override componentDidMount(): void {
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, this.markActive, { passive: true });
    this.ticker = setInterval(this.check, 1000);
  }

  override componentWillUnmount(): void {
    for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, this.markActive);
    clearInterval(this.ticker);
  }

  private get warningMs(): number {
    return Math.min(this.props.warningMs ?? 60_000, this.props.timeoutMs);
  }

  private markActive = (): void => {
    // While the warning is up, only the explicit button keeps the session.
    if (this.state.warning) return;
    this.lastActivity = Date.now();
    this.ping();
  };

  private ping(): void {
    if (!this.props.keepAlive || this.lastActivity - this.lastKeepAlive < 60_000) return;
    this.lastKeepAlive = this.lastActivity;
    this.props.keepAlive();
  }

  private stay = (): void => {
    this.lastActivity = Date.now();
    this.ping();
    this.setState({ warning: false });
  };

  private check = (): void => {
    const remaining = this.props.timeoutMs - (Date.now() - this.lastActivity);
    if (remaining <= 0) {
      clearInterval(this.ticker);
      this.props.onTimeout();
      return;
    }
    if (remaining <= this.warningMs) {
      const secondsLeft = Math.ceil(remaining / 1000);
      if (!this.state.warning || secondsLeft !== this.state.secondsLeft) this.setState({ warning: true, secondsLeft });
    }
  };

  override render() {
    if (!this.state.warning) return null;
    return (
      <div className="idle-banner" role="alertdialog" aria-live="assertive" aria-labelledby="idle-title">
        <p id="idle-title">
          You will be signed out in <strong>{this.state.secondsLeft}</strong> seconds because of inactivity.
        </p>
        <Button variant="primary" onClick={this.stay} autoFocus>
          Stay signed in
        </Button>
      </div>
    );
  }
}
