import { useState } from "react";
import { AlertCircle, Plus, ShieldCheck, Trash2 } from "lucide-react";
import {
  FIELD_LIMITS,
  type PreferredLanguage,
  type ResidentProfile,
} from "../data/mockOrders";

interface SetupScreenProps {
  initialProfile: ResidentProfile;
  isEditing?: boolean;
  onComplete: (profile: ResidentProfile) => void;
  onCancel?: () => void;
}

export function SetupScreen({
  initialProfile,
  isEditing = false,
  onComplete,
  onCancel,
}: SetupScreenProps) {
  const [draft, setDraft] = useState<ResidentProfile>(initialProfile);
  const [newSender, setNewSender] = useState("");
  const [newStore, setNewStore] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleAddSender = () => {
    const val = newSender.trim().slice(0, 100);
    if (
      !val ||
      draft.trustedSenders.includes(val) ||
      draft.trustedSenders.length >= FIELD_LIMITS.trustedSendersMax
    ) {
      return;
    }
    setDraft((prev) => ({
      ...prev,
      trustedSenders: [...prev.trustedSenders, val],
    }));
    setNewSender("");
  };

  const handleAddStore = () => {
    const val = newStore.trim().slice(0, 120);
    if (
      !val ||
      draft.trustedStores.includes(val) ||
      draft.trustedStores.length >= FIELD_LIMITS.trustedStoresMax
    ) {
      return;
    }
    setDraft((prev) => ({
      ...prev,
      trustedStores: [...prev.trustedStores, val],
    }));
    setNewStore("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const residentName = draft.residentName.trim();
    const phoneNumber = draft.phoneNumber.trim();
    const address = draft.address.trim();
    const emergencyContactName = draft.emergencyContactName.trim();
    const emergencyContactPhone = draft.emergencyContactPhone.trim();

    if (residentName.length < 1 || residentName.length > FIELD_LIMITS.residentNameMax) {
      setValidationError("Please enter a valid resident name (1–100 characters).");
      return;
    }
    if (phoneNumber.length < 5 || phoneNumber.length > FIELD_LIMITS.phoneMax) {
      setValidationError("Phone number must be between 5 and 32 characters.");
      return;
    }
    if (address.length < 5 || address.length > FIELD_LIMITS.addressMax) {
      setValidationError("Home address must be between 5 and 240 characters.");
      return;
    }
    if (
      emergencyContactName.length < 1 ||
      emergencyContactName.length > FIELD_LIMITS.residentNameMax
    ) {
      setValidationError("Please enter a valid emergency contact name.");
      return;
    }
    if (
      emergencyContactPhone.length < 5 ||
      emergencyContactPhone.length > FIELD_LIMITS.phoneMax
    ) {
      setValidationError(
        "Emergency contact phone must be between 5 and 32 characters."
      );
      return;
    }

    setValidationError(null);
    onComplete({
      ...draft,
      residentName,
      phoneNumber,
      address,
      emergencyContactName,
      emergencyContactPhone,
    });
  };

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

      <main className="flex-1 w-full max-w-4xl mx-auto px-5 sm:px-8 py-8 sm:py-12">
        <form
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-10 space-y-8"
        >
          <div className="border-b border-slate-200/80 pb-6">
            <h1 className="font-[family-name:var(--font-display)] text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 text-balance">
              {isEditing
                ? "Update doorstep protection"
                : "Set up doorstep protection"}
            </h1>
            <p className="text-sm sm:text-base text-slate-600 mt-1.5">
              Protected profile synced to Cloud Firestore. Your autonomous agent
              and voice guardian use these contacts, trusted senders, and rules
              to screen deliveries.
            </p>
          </div>

          {validationError && (
            <div
              role="alert"
              className="px-4 py-3 rounded-xl border border-red-200 bg-red-50 text-red-800 text-xs flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" aria-hidden="true" />
              <span>{validationError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <label className="block">
              <span className="text-xs font-medium text-slate-700">Name</span>
              <input
                type="text"
                required
                minLength={1}
                maxLength={FIELD_LIMITS.residentNameMax}
                value={draft.residentName}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    residentName: e.target.value,
                  }))
                }
                className="mt-1.5 w-full h-10 px-3.5 text-sm rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
              />
            </label>

            <div>
              <span className="block text-xs font-medium text-slate-700">
                Preferred language
              </span>
              <div
                role="group"
                aria-label="Preferred language"
                className="mt-1.5 grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl h-10"
              >
                {(["English", "Tamil", "Tanglish"] as PreferredLanguage[]).map(
                  (lang) => {
                    const active = draft.preferredLanguage === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            preferredLanguage: lang,
                          }))
                        }
                        className={`text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? "bg-white text-slate-900 shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {lang}
                      </button>
                    );
                  }
                )}
              </div>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">
                Phone number
              </span>
              <input
                type="tel"
                required
                minLength={5}
                maxLength={FIELD_LIMITS.phoneMax}
                value={draft.phoneNumber}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    phoneNumber: e.target.value,
                  }))
                }
                className="mt-1.5 w-full h-10 px-3.5 text-sm font-[family-name:var(--font-mono)] rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">
                Home address
              </span>
              <input
                type="text"
                required
                minLength={5}
                maxLength={FIELD_LIMITS.addressMax}
                value={draft.address}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, address: e.target.value }))
                }
                className="mt-1.5 w-full h-10 px-3.5 text-sm rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">
                Emergency contact name
              </span>
              <input
                type="text"
                required
                minLength={1}
                maxLength={FIELD_LIMITS.residentNameMax}
                value={draft.emergencyContactName}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    emergencyContactName: e.target.value,
                  }))
                }
                className="mt-1.5 w-full h-10 px-3.5 text-sm rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">
                Emergency contact phone
              </span>
              <input
                type="tel"
                required
                minLength={5}
                maxLength={FIELD_LIMITS.phoneMax}
                value={draft.emergencyContactPhone}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    emergencyContactPhone: e.target.value,
                  }))
                }
                className="mt-1.5 w-full h-10 px-3.5 text-sm font-[family-name:var(--font-mono)] rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
              />
            </label>
          </div>

          <div className="pt-6 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-xs font-medium text-slate-700">
                  Trusted senders (family &amp; friends)
                </h2>
                <span className="text-[11px] font-[family-name:var(--font-mono)] text-slate-400">
                  {draft.trustedSenders.length}/{FIELD_LIMITS.trustedSendersMax}
                </span>
              </div>
              <div className="flex gap-2 mb-3">
                <input
                  type="text"
                  maxLength={100}
                  value={newSender}
                  onChange={(e) => setNewSender(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddSender();
                    }
                  }}
                  placeholder="Add trusted sender..."
                  className="flex-1 h-9 px-3 text-xs rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={
                    draft.trustedSenders.length >= FIELD_LIMITS.trustedSendersMax
                  }
                  onClick={handleAddSender}
                  className="h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
              <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {draft.trustedSenders.map((sender) => (
                  <li
                    key={sender}
                    className="px-3 py-2 flex items-center justify-between text-xs text-slate-800"
                  >
                    <span className="truncate">{sender}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          trustedSenders: prev.trustedSenders.filter(
                            (s) => s !== sender
                          ),
                        }))
                      }
                      aria-label={`Remove ${sender}`}
                      className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-xs font-medium text-slate-700">
                  Trusted stores
                </h2>
                <span className="text-[11px] font-[family-name:var(--font-mono)] text-slate-400">
                  {draft.trustedStores.length}/{FIELD_LIMITS.trustedStoresMax}
                </span>
              </div>
              <div className="flex gap-2 mb-3">
                <input
                  type="text"
                  maxLength={120}
                  value={newStore}
                  onChange={(e) => setNewStore(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddStore();
                    }
                  }}
                  placeholder="Add trusted store..."
                  className="flex-1 h-9 px-3 text-xs rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-[#0D6E52] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={
                    draft.trustedStores.length >= FIELD_LIMITS.trustedStoresMax
                  }
                  onClick={handleAddStore}
                  className="h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
              <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {draft.trustedStores.map((store) => (
                  <li
                    key={store}
                    className="px-3 py-2 flex items-center justify-between text-xs text-slate-800"
                  >
                    <span className="truncate">{store}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          trustedStores: prev.trustedStores.filter(
                            (s) => s !== store
                          ),
                        }))
                      }
                      aria-label={`Remove ${store}`}
                      className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="pt-6 border-t border-slate-200/80 space-y-4">
            <h2 className="text-xs font-medium text-slate-700">
              Screening &amp; auto-cancel rules
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-sm">
              <label className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
                <span className="text-xs sm:text-sm text-slate-800">
                  Unknown senders = ask me
                </span>
                <input
                  type="checkbox"
                  checked={draft.rules.unknownSenders === "ask"}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rules: {
                        ...prev.rules,
                        unknownSenders: e.target.checked
                          ? "ask"
                          : "auto-reject",
                      },
                    }))
                  }
                  className="w-4 h-4 accent-[#0D6E52]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
                <span className="text-xs sm:text-sm text-slate-800">
                  COD from unknown senders = reject
                </span>
                <input
                  type="checkbox"
                  checked={draft.rules.codFromUnknown === "reject"}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rules: {
                        ...prev.rules,
                        codFromUnknown: e.target.checked ? "reject" : "ask",
                      },
                    }))
                  }
                  className="w-4 h-4 accent-[#0D6E52]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
                <span className="text-xs sm:text-sm text-slate-800">
                  Late-night orders always trigger a call
                </span>
                <input
                  type="checkbox"
                  checked={draft.rules.lateNightAlwaysCall}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rules: {
                        ...prev.rules,
                        lateNightAlwaysCall: e.target.checked,
                      },
                    }))
                  }
                  className="w-4 h-4 accent-[#0D6E52]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
                <span className="text-xs sm:text-sm text-slate-800">
                  Auto-cancel held orders if no response
                </span>
                <input
                  type="checkbox"
                  checked={draft.rules.autoCancelOnTimeout}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rules: {
                        ...prev.rules,
                        autoCancelOnTimeout: e.target.checked,
                      },
                    }))
                  }
                  className="w-4 h-4 accent-[#0D6E52]"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/50">
              <span className="text-xs sm:text-sm text-slate-800">
                Auto-cancel countdown duration
              </span>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { value: 20, label: "20s (Demo mode)" },
                    { value: 300, label: "5 minutes" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        rules: { ...prev.rules, demoTimerSeconds: opt.value },
                      }))
                    }
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      draft.rules.demoTimerSeconds === opt.value
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-4">
            <span className="text-xs text-slate-500">
              Prototype uses simulated platform data.
            </span>

            <div className="flex items-center gap-3">
              {onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                className="px-6 py-2.5 rounded-xl bg-[#0D6E52] hover:bg-[#0A5740] text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                {isEditing
                  ? "Save & update protection"
                  : "Save & enter dashboard"}
              </button>
            </div>
          </div>
        </form>
      </main>
    </div>
  );
}
