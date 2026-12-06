import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('ERI ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.operationType) {
          friendly = `Permission or database error during ${parsed.operationType} on ${parsed.path || 'Firestore'}: ${parsed.error}`;
        }
      } catch {
        // non-JSON message
      }

      return (
        <div className="min-h-screen bg-light-background flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl bg-light-surface-container-lowest border border-light-error/40 p-6 space-y-4 shadow-lg">
            <div className="flex items-center gap-3 text-light-error">
              <span className="material-symbols-outlined text-3xl">error</span>
              <h1 className="font-display text-lg text-light-primary">Something went wrong</h1>
            </div>
            <p className="text-xs text-light-on-surface-variant break-words">{friendly}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.hash = '#/home';
              }}
              className="w-full py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
            >
              Return to Public Homepage
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
