import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || "Unexpected application error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Application ErrorBoundary caught:", error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let formattedReason = this.state.errorMessage;
    try {
      const parsed = JSON.parse(this.state.errorMessage) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed?.error) {
        formattedReason = `${parsed.error}${parsed.path ? ` (${parsed.operationType ?? "op"} on ${parsed.path})` : ""}`;
      }
    } catch {
      // Not JSON; keep raw message.
    }

    return (
      <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8 text-left">
          <div className="flex items-center gap-2.5 text-red-700 mb-3">
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            <h1 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-900">
              Something interrupted your session
            </h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed mb-4">
            {formattedReason}
          </p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, errorMessage: "" });
              window.location.reload();
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0D6E52] hover:bg-[#0A5740] text-white text-sm font-medium transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            <span>Reload Kaapaan AI</span>
          </button>
        </div>
      </div>
    );
  }
}
