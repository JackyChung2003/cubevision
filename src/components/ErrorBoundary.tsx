import { Component, type ErrorInfo, type ReactNode } from 'react';
import { diagLog } from '../features/diagnostics/diagnosticLog';

interface Props {
  /** Shown in the fallback and the log, e.g. "Scanner overlay". */
  name: string;
  children: ReactNode;
  /** Compact inline fallback instead of a block message. */
  inline?: boolean;
}

interface State {
  error: Error | null;
}

/**
 * Contains render errors of one UI region. Used around scanner views so a bug there cannot unmount
 * the page that owns the camera. (Asynchronous worker failures never reach a boundary; the scanner
 * client turns them into state.)
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    diagLog('Scanner', `${this.props.name} crashed while rendering: ${error.name}: ${error.message}`, { stack: error.stack, componentStack: info.componentStack }, 'error');
  }

  private reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className={this.props.inline ? 'boundary-inline' : 'boundary-block'} role="alert">
        <span>
          {this.props.name} failed: {error.name}: {error.message}
        </span>
        <button type="button" className="btn btn-small" onClick={this.reset}>
          Reload view
        </button>
      </div>
    );
  }
}
