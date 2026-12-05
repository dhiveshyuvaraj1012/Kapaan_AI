import { AlertCircle, CheckCircle2, Cloud, Lock, ShieldCheck } from "lucide-react";

interface AuthGateProps {
  loading: boolean;
  signingIn: boolean;
  error: string | null;
  onSignIn: () => void;
}

export function AuthGate({
  loading,
  signingIn,
  error,
  onSignIn,
}: AuthGateProps) {
  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900">
      <header className="w-full border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <ShieldCheck
              className="w-5 h-5 text-[#0D6E52]"
              aria-hidden="true"
            />
            <span className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap">
              Kaapaan AI
            </span>
          </div>
          <span className="text-xs sm:text-sm text-slate-500 whitespace-nowrap">
            A consent layer for your doorstep.
          </span>
        </div>
      </header>

      <main className="flex-1 w-full max-w-2xl mx-auto px-5 sm:px-8 py-12 flex items-center justify-center">
        <div className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-10">
          <div className="flex items-center gap-2 text-xs font-medium text-[#0D6E52] mb-3">
            <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Authenticated household workspace</span>
          </div>

          <h1 className="font-[family-name:var(--font-display)] text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 text-balance">
            Sign in to Kaapaan AI
          </h1>
          <p className="text-sm sm:text-base text-slate-600 mt-2 leading-relaxed">
            Your protected addresses, COD delivery events, consent decisions,
            audit logs, and usage analytics are persisted in Cloud Firestore and
            isolated to your verified Google account.
          </p>

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs border-y border-slate-200/80 py-5">
            <div className="space-y-2">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-[#0D6E52]" aria-hidden="true" />
                <span>Connected Live Services</span>
              </div>
              <ul className="space-y-1 text-slate-600">
                <li className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3 text-[#0D6E52] shrink-0" aria-hidden="true" />
                  <span>Firebase Auth &amp; Cloud Firestore</span>
                </li>
                <li className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3 text-[#0D6E52] shrink-0" aria-hidden="true" />
                  <span>Gemini Live Voice (English · தமிழ் · Tanglish)</span>
                </li>
                <li className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3 text-[#0D6E52] shrink-0" aria-hidden="true" />
                  <span>Gemini 7-Tool Autonomous Agent</span>
                </li>
              </ul>
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-900">
                Simulated Merchant Adapters
              </div>
              <p className="text-slate-500 leading-relaxed">
                Amazon, Flipkart, Zomato, Swiggy, and Courier adapters run in
                clearly labelled simulated mode until live partner API access
                is connected.
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-5 px-4 py-3 rounded-xl border border-red-200 bg-red-50 text-red-800 text-xs flex items-start gap-2.5"
            >
              <AlertCircle
                className="w-4 h-4 mt-0.5 shrink-0 text-red-600"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <button
              type="button"
              disabled={loading || signingIn}
              onClick={onSignIn}
              className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-6 py-3 rounded-xl bg-[#0D6E52] hover:bg-[#0A5740] disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              {loading
                ? "Checking session..."
                : signingIn
                  ? "Connecting Google account..."
                  : "Continue with Google"}
            </button>

            <span className="text-xs text-slate-400">
              Scoped by Firestore Security Rules
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
