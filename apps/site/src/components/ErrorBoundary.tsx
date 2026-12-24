import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Unexpected render error',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[muho-site] Uncaught render error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center px-6 py-16 bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
        <div className="max-w-md w-full border border-[var(--border-strong)] rounded-xl p-6 bg-[var(--bg-surface)]">
          <h1 className="text-lg font-semibold mb-2">Something went wrong</h1>
          <p className="site-sm text-[var(--ink-muted)] mb-5">
            {this.state.message || 'An unexpected rendering issue occurred.'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color] duration-150"
          >
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
