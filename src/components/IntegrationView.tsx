import { useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Layers,
} from "lucide-react";
import type {
  ConsentCheckRequest,
  ConsentCheckResponse,
  PlatformWebhookPayload,
  PlatformWebhookResponse,
} from "../data/mockOrders";
import type { AgentWorkflowResponse } from "../services/platformConsentApi";
import { getIntegrationInventory } from "../services/deliveryProviders";

export interface LatestIntegrationSnapshot {
  consentRequest: ConsentCheckRequest | null;
  consentResponse: ConsentCheckResponse | null;
  agentResponse?: AgentWorkflowResponse | null;
  webhookRequest: PlatformWebhookPayload | null;
  webhookResponse: PlatformWebhookResponse | null;
  consentTimestamp: string | null;
  webhookTimestamp: string | null;
}

interface IntegrationViewProps {
  snapshot: LatestIntegrationSnapshot;
  defaultOpen?: boolean;
}

export function IntegrationView({
  snapshot,
  defaultOpen = false,
}: IntegrationViewProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const inventory = getIntegrationInventory();
  const connectedCount = inventory.filter((i) => i.status === "connected").length;
  const simulatedCount = inventory.filter((i) => i.status === "simulated").length;

  const hasConsentData =
    snapshot.consentRequest !== null || snapshot.consentResponse !== null;
  const hasWebhookData =
    snapshot.webhookRequest !== null || snapshot.webhookResponse !== null;
  const hasAgentData = Boolean(snapshot.agentResponse);

  const handleCopy = (key: string, payload: unknown) => {
    if (!payload) return;
    navigator.clipboard
      .writeText(JSON.stringify(payload, null, 2))
      .catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1600);
  };

  return (
    <section
      aria-label="Integration view"
      className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        className="w-full px-6 sm:px-8 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          <Code2
            className="w-4 h-4 text-[#0D6E52] shrink-0"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-[family-name:var(--font-display)] text-base sm:text-lg font-semibold tracking-tight text-slate-900">
                Integration architecture &amp; JSON inspector
              </h2>
              <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-500">
                {connectedCount} connected live · {simulatedCount} simulated partner adapters
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {hasConsentData
                ? `Latest decision: ${snapshot.consentResponse?.decision ?? "pending"} (${snapshot.consentResponse?.risk ?? "—"} risk)${hasWebhookData ? ` · Simulated Webhook: ${snapshot.webhookResponse?.platform_status ?? snapshot.webhookRequest?.resident_decision}` : ""}`
                : "View connected Google Cloud/Firebase services vs. simulated Amazon, Flipkart, Zomato, and Swiggy adapters"}
            </p>
          </div>
        </div>

        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 shrink-0">
          <span>{isOpen ? "Hide details" : "Inspect"}</span>
          {isOpen ? (
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          )}
        </span>
      </button>

      {isOpen && (
        <div className="px-6 sm:px-8 pb-6 pt-3 border-t border-slate-200/80 space-y-6">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 mb-3">
              <Layers className="w-3.5 h-3.5 text-[#0D6E52]" aria-hidden="true" />
              <span>Service Connectivity Status</span>
            </div>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-500">
                    <th className="py-2.5 px-3.5 font-medium whitespace-nowrap">
                      Service / Adapter
                    </th>
                    <th className="py-2.5 px-3.5 font-medium whitespace-nowrap">
                      Layer
                    </th>
                    <th className="py-2.5 px-3.5 font-medium whitespace-nowrap">
                      Status
                    </th>
                    <th className="py-2.5 px-3.5 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inventory.map((item) => (
                    <tr key={item.id}>
                      <td className="py-2.5 px-3.5 font-medium text-slate-900 whitespace-nowrap">
                        {item.name}
                      </td>
                      <td className="py-2.5 px-3.5 text-slate-600 whitespace-nowrap">
                        {item.category}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        {item.status === "connected" ? (
                          <span className="inline-flex items-center gap-1 font-medium text-[#0D6E52]">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Connected (Live)</span>
                          </span>
                        ) : (
                          <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-amber-700">
                            Simulated (Partner Ready)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3.5 text-slate-600">
                        {item.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {!hasConsentData && !hasWebhookData && !hasAgentData ? (
            <p className="text-xs text-slate-500 py-2">
              Simulate an Amazon, Flipkart, Zomato, Swiggy, or Courier arrival to
              inspect the live{" "}
              <code className="font-[family-name:var(--font-mono)]">
                checkDelivery(request)
              </code>
              , 7-tool Gemini agent trace, and simulated partner webhook JSON.
            </p>
          ) : (
            <div className="space-y-5">
              {hasConsentData && (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-medium text-slate-700">
                      POST /api/consent-check — Latest request &amp; response
                    </span>
                    {snapshot.consentTimestamp && (
                      <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-400 tabular-nums">
                        {snapshot.consentTimestamp}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-slate-600">
                          Request JSON
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy("consentReq", snapshot.consentRequest)
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer"
                        >
                          {copiedKey === "consentReq" ? (
                            <>
                              <Check className="w-3 h-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-slate-800 overflow-x-auto whitespace-pre-wrap break-words">
                        {snapshot.consentRequest
                          ? JSON.stringify(snapshot.consentRequest, null, 2)
                          : "null"}
                      </pre>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-slate-600">
                          Response JSON
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy("consentRes", snapshot.consentResponse)
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer"
                        >
                          {copiedKey === "consentRes" ? (
                            <>
                              <Check className="w-3 h-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-slate-800 overflow-x-auto whitespace-pre-wrap break-words">
                        {snapshot.consentResponse
                          ? JSON.stringify(snapshot.consentResponse, null, 2)
                          : "Pending..."}
                      </pre>
                    </div>
                  </div>
                </div>
              )}

              {hasAgentData && (
                <div className="pt-4 border-t border-slate-200/70">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-medium text-slate-700">
                      POST /api/agent/process — Autonomous 7-tool Gemini agent trace
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy("agentRes", snapshot.agentResponse)
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer"
                    >
                      {copiedKey === "agentRes" ? (
                        <>
                          <Check className="w-3 h-3" aria-hidden="true" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" aria-hidden="true" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <pre className="font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-slate-800 overflow-x-auto whitespace-pre-wrap break-words max-h-64">
                      {JSON.stringify(snapshot.agentResponse, null, 2)}
                    </pre>
                  </div>
                </div>
              )}

              {hasWebhookData && (
                <div className="pt-4 border-t border-slate-200/70">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-medium text-slate-700">
                      POST /api/platform-webhook — Latest simulated partner webhook
                    </span>
                    {snapshot.webhookTimestamp && (
                      <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-400 tabular-nums">
                        {snapshot.webhookTimestamp}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-slate-600">
                          Webhook Payload
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy("webhookReq", snapshot.webhookRequest)
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer"
                        >
                          {copiedKey === "webhookReq" ? (
                            <>
                              <Check className="w-3 h-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-slate-800 overflow-x-auto whitespace-pre-wrap break-words">
                        {JSON.stringify(snapshot.webhookRequest, null, 2)}
                      </pre>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-slate-600">
                          Simulated Partner Ack
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy("webhookRes", snapshot.webhookResponse)
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer"
                        >
                          {copiedKey === "webhookRes" ? (
                            <>
                              <Check className="w-3 h-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-slate-800 overflow-x-auto whitespace-pre-wrap break-words">
                        {snapshot.webhookResponse
                          ? JSON.stringify(snapshot.webhookResponse, null, 2)
                          : "Sending..."}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
