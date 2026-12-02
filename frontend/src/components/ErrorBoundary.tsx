import { Component, type ErrorInfo, type ReactNode } from "react";

import { ErrorState } from "./ui/ErrorState";

interface Props {
  /** What failed, shown as the error title, e.g. "Could not show your matches". */
  title: string;
  children: ReactNode;
}

interface State {
  error: unknown;
  hasError: boolean;
}

/**
 * Contains a RENDER crash (a bug, or data the UI did not expect) to one section, so the rest of
 * the page keeps working. Failed requests are not handled here: queries render their own
 * ErrorState with a retry. "Retry" here re-renders the section.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, hasError: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, hasError: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Section render error", error, info.componentStack);
  }

  override render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <ErrorState
        title={this.props.title}
        error={this.state.error}
        onRetry={() => this.setState({ error: null, hasError: false })}
      />
    );
  }
}
