import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './ui.tsx';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Route-level error boundary (Phase 13 WS2) so a render exception never
 * white-screens the installed iOS PWA. Reload preserves the current URL.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Route render error:', error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="bg-surface text-ink flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
        <p className="mb-1 text-base font-medium">Something went wrong</p>
        <p className="text-muted mb-5 max-w-xs text-[13px]">
          {this.state.error.message || 'An unexpected display error occurred.'}
        </p>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            onClick={() => this.setState({ error: null })}
          >
            Try again
          </Button>
          <Button onClick={() => window.location.reload()}>Reload</Button>
        </div>
      </div>
    );
  }
}
