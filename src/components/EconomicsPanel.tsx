import { useMemo } from "react";
import {
  Activity,
  Bot,
  Calculator,
  Cpu,
  Database,
  IndianRupee,
  PhoneCall,
  ShieldCheck,
} from "lucide-react";
import type { DeliveryOrder, UsageMetricEntry } from "../data/mockOrders";

interface EconomicsPanelProps {
  metrics: UsageMetricEntry[];
  orders: DeliveryOrder[];
}

const FALLBACK_USD_TO_INR = 85;
const HOUSEHOLDS_PROJECTION = 10_000;
const CALLS_PER_HOUSEHOLD_PER_DAY = 2;
const DAYS_PER_MONTH = 30;
const MONTHLY_PROJECTED_CALLS =
  HOUSEHOLDS_PROJECTION * CALLS_PER_HOUSEHOLD_PER_DAY * DAYS_PER_MONTH;

function formatInr(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "₹0.00";
  if (amount < 1) return `₹${amount.toFixed(4)}`;
  if (amount < 1000) return `₹${amount.toFixed(2)}`;
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export function EconomicsPanel({ metrics, orders }: EconomicsPanelProps) {
  const economics = useMemo(() => {
    const voiceMetrics = metrics.filter(
      (m) => m.type === "voice" || m.category === "voice_call"
    );
    const agentMetrics = metrics.filter(
      (m) => m.type === "agent" || m.category === "agent_workflow"
    );

    const resolveInr = (m: UsageMetricEntry) =>
      m.estimatedCostInr > 0
        ? m.estimatedCostInr
        : m.estimatedCostUsd * FALLBACK_USD_TO_INR;

    const totalVoiceUsd = voiceMetrics.reduce(
      (sum, m) => sum + m.estimatedCostUsd,
      0
    );
    const totalVoiceInr = voiceMetrics.reduce(
      (sum, m) => sum + resolveInr(m),
      0
    );
    const totalAgentUsd = agentMetrics.reduce(
      (sum, m) => sum + m.estimatedCostUsd,
      0
    );
    const totalAgentInr = agentMetrics.reduce(
      (sum, m) => sum + resolveInr(m),
      0
    );

    const avgVoiceCostUsd =
      voiceMetrics.length > 0 ? totalVoiceUsd / voiceMetrics.length : 0;
    const avgVoiceCostInr =
      voiceMetrics.length > 0 ? totalVoiceInr / voiceMetrics.length : 0;

    const avgAgentCostUsd =
      agentMetrics.length > 0 ? totalAgentUsd / agentMetrics.length : 0;
    const avgAgentCostInr =
      agentMetrics.length > 0 ? totalAgentInr / agentMetrics.length : 0;

    const costPer1kCallsInr = avgVoiceCostInr * 1000;
    const costPer1kCallsUsd = avgVoiceCostUsd * 1000;
    const costPer1kWithAgentInr = (avgVoiceCostInr + avgAgentCostInr) * 1000;

    const monthlyHouseholdCostInr = avgVoiceCostInr * MONTHLY_PROJECTED_CALLS;
    const monthlyHouseholdCostUsd = avgVoiceCostUsd * MONTHLY_PROJECTED_CALLS;
    const monthlyWithAgentInr =
      (avgVoiceCostInr + avgAgentCostInr) * MONTHLY_PROJECTED_CALLS;

    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalTokens = 0;
    let totalVoiceInputSec = 0;
    let totalVoiceOutputSec = 0;
    let totalBargeIns = 0;
    let totalBackendOps = 0;
    let totalCostUsd = 0;
    let totalCostInr = 0;

    for (const m of metrics) {
      totalPromptTokens += m.promptTokens;
      totalOutputTokens += m.outputTokens;
      totalTokens += m.tokens || m.promptTokens + m.outputTokens;
      totalVoiceInputSec += m.voiceInputSeconds;
      totalVoiceOutputSec += m.voiceOutputSeconds;
      totalBargeIns += m.bargeInCount;
      totalBackendOps += m.backendOpsCount;
      totalCostUsd += m.estimatedCostUsd;
      totalCostInr += resolveInr(m);
    }

    const codProtectedInr = orders
      .filter(
        (o) =>
          o.paymentType === "COD" &&
          (o.status === "Rejected" ||
            o.status === "Sender Blocked" ||
            o.status === "Auto-Cancelled")
      )
      .reduce((acc, o) => acc + (o.amount || 0), 0);

    return {
      voiceMetrics,
      agentMetrics,
      recentCalls: voiceMetrics.slice(0, 10),
      avgVoiceCostUsd,
      avgVoiceCostInr,
      avgAgentCostUsd,
      avgAgentCostInr,
      costPer1kCallsInr,
      costPer1kCallsUsd,
      costPer1kWithAgentInr,
      monthlyHouseholdCostInr,
      monthlyHouseholdCostUsd,
      monthlyWithAgentInr,
      totalPromptTokens,
      totalOutputTokens,
      totalTokens,
      totalVoiceInputSec,
      totalVoiceOutputSec,
      totalVoiceSeconds: totalVoiceInputSec + totalVoiceOutputSec,
      totalBargeIns,
      totalBackendOps,
      totalCostUsd,
      totalCostInr,
      codProtectedInr,
    };
  }, [metrics, orders]);

  return (
    <div className="w-full space-y-6">
      <section
        aria-label="Per-call unit economics KPIs"
        className="w-full grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200/90 rounded-2xl shadow-sm divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80"
      >
        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span>Avg cost per voice call</span>
            <PhoneCall
              className="w-3.5 h-3.5 text-[#0D6E52]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-[#0D6E52] tabular-nums">
            {formatInr(economics.avgVoiceCostInr)}
          </div>
          <div className="text-[11px] font-[family-name:var(--font-mono)] text-slate-500 mt-0.5 tabular-nums">
            ${economics.avgVoiceCostUsd.toFixed(5)} ·{" "}
            {economics.voiceMetrics.length} voice{" "}
            {economics.voiceMetrics.length === 1 ? "call" : "calls"}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span>Avg cost per agent decision</span>
            <Bot className="w-3.5 h-3.5 text-[#0D6E52]" aria-hidden="true" />
          </div>
          <div className="mt-1.5 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
            {formatInr(economics.avgAgentCostInr)}
          </div>
          <div className="text-[11px] font-[family-name:var(--font-mono)] text-slate-500 mt-0.5 tabular-nums">
            ${economics.avgAgentCostUsd.toFixed(6)} ·{" "}
            {economics.agentMetrics.length}{" "}
            {economics.agentMetrics.length === 1 ? "decision" : "decisions"}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span>Cost per 1,000 calls</span>
            <Calculator
              className="w-3.5 h-3.5 text-[#0D6E52]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
            {formatInr(economics.costPer1kCallsInr)}
          </div>
          <div className="text-[11px] font-[family-name:var(--font-mono)] text-slate-500 mt-0.5 tabular-nums">
            {economics.voiceMetrics.length > 0
              ? `$${economics.costPer1kCallsUsd.toFixed(2)} voice${
                  economics.agentMetrics.length > 0
                    ? ` · ${formatInr(economics.costPer1kWithAgentInr)} w/ agent`
                    : ""
                }`
              : "Awaiting first recorded call"}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span>Monthly est. (10k homes)</span>
            <IndianRupee
              className="w-3.5 h-3.5 text-[#0D6E52]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
            {formatInr(economics.monthlyHouseholdCostInr)}
          </div>
          <div className="text-[11px] font-[family-name:var(--font-mono)] text-slate-500 mt-0.5 tabular-nums">
            10,000 homes × 2 calls/day · $
            {economics.monthlyHouseholdCostUsd.toLocaleString("en-US", {
              maximumFractionDigits: 2,
            })}
            /mo
          </div>
        </div>
      </section>

      <section
        aria-label="Recent voice calls"
        className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-8"
      >
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
          <div>
            <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-900">
              Recent Voice Calls
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Per-call duration, audio seconds, Gemini tokens, and estimated INR / USD cost from usageMetrics
            </p>
          </div>
          <PhoneCall
            className="w-5 h-5 text-[#0D6E52] shrink-0"
            aria-hidden="true"
          />
        </div>

        {economics.recentCalls.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            <Activity
              className="w-6 h-6 text-slate-300 mx-auto mb-2"
              aria-hidden="true"
            />
            No voice call usage metrics recorded yet. Complete a Live Voice Guardian call to inspect per-call unit economics.
          </div>
        ) : (
          <div className="overflow-x-auto -mx-2 px-2 mt-2">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Time
                  </th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Call ID
                  </th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Order / Context
                  </th>
                  <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">
                    Duration
                  </th>
                  <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">
                    Audio (In / Out)
                  </th>
                  <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">
                    Tokens
                  </th>
                  <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">
                    Cost (USD)
                  </th>
                  <th className="py-2.5 font-medium text-right whitespace-nowrap">
                    Cost (₹)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {economics.recentCalls.map((call) => {
                  const inr =
                    call.estimatedCostInr > 0
                      ? call.estimatedCostInr
                      : call.estimatedCostUsd * FALLBACK_USD_TO_INR;
                  return (
                    <tr key={call.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3 font-[family-name:var(--font-mono)] text-slate-500 tabular-nums whitespace-nowrap">
                        {call.createdAtLabel}
                      </td>
                      <td className="py-2.5 pr-3 font-[family-name:var(--font-mono)] text-slate-700 whitespace-nowrap">
                        {call.callId ?? call.id}
                      </td>
                      <td className="py-2.5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                        {call.orderId || "Voice Call"}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-700 tabular-nums whitespace-nowrap">
                        {call.duration}s
                      </td>
                      <td className="py-2.5 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-600 tabular-nums whitespace-nowrap">
                        {call.voiceInputSeconds.toFixed(1)}s /{" "}
                        {call.voiceOutputSeconds.toFixed(1)}s
                      </td>
                      <td className="py-2.5 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-700 tabular-nums whitespace-nowrap">
                        {call.tokens.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-600 tabular-nums whitespace-nowrap">
                        ${call.estimatedCostUsd.toFixed(5)}
                      </td>
                      <td className="py-2.5 text-right font-[family-name:var(--font-mono)] font-semibold text-[#0D6E52] tabular-nums whitespace-nowrap">
                        {formatInr(inr)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <Cpu className="w-4 h-4 text-[#0D6E52]" aria-hidden="true" />
            <span>Total Tokens &amp; Agent Spend</span>
          </div>
          <div className="font-[family-name:var(--font-mono)] text-2xl font-semibold text-slate-900 tabular-nums">
            {economics.totalTokens.toLocaleString("en-IN")} tok
          </div>
          <p className="text-xs text-slate-500 tabular-nums">
            {economics.totalPromptTokens.toLocaleString("en-IN")} in ·{" "}
            {economics.totalOutputTokens.toLocaleString("en-IN")} out ·{" "}
            {formatInr(economics.totalCostInr)} total ($
            {economics.totalCostUsd.toFixed(4)})
          </p>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <PhoneCall className="w-4 h-4 text-[#0D6E52]" aria-hidden="true" />
            <span>Live Audio Metering</span>
          </div>
          <div className="font-[family-name:var(--font-mono)] text-2xl font-semibold text-slate-900 tabular-nums">
            {economics.totalVoiceInputSec.toFixed(1)}s /{" "}
            {economics.totalVoiceOutputSec.toFixed(1)}s
          </div>
          <p className="text-xs text-slate-500 tabular-nums">
            {economics.totalVoiceSeconds.toFixed(1)}s total audio ·{" "}
            {economics.totalBargeIns} barge-ins
          </p>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <Database className="w-4 h-4 text-[#0D6E52]" aria-hidden="true" />
            <span>COD Protected &amp; DB Ops</span>
          </div>
          <div className="font-[family-name:var(--font-mono)] text-2xl font-semibold text-slate-900 tabular-nums">
            ₹{economics.codProtectedInr.toLocaleString("en-IN")}
          </div>
          <p className="text-xs text-slate-500 tabular-nums">
            {economics.totalBackendOps.toLocaleString("en-IN")} Firestore ops
            across {orders.length} orders
          </p>
        </div>
      </div>

      <section
        aria-label="All usageMetrics records"
        className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-8"
      >
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
          <div>
            <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-900">
              All Metered Usage Breakdown
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Voice sessions and autonomous agent decisions logged to usageMetrics
            </p>
          </div>
          <ShieldCheck
            className="w-5 h-5 text-[#0D6E52] shrink-0"
            aria-hidden="true"
          />
        </div>

        {metrics.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            <Activity
              className="w-6 h-6 text-slate-300 mx-auto mb-2"
              aria-hidden="true"
            />
            No usage metrics recorded yet. Simulate an order or run a Live voice
            call to view unit economics.
          </div>
        ) : (
          <div className="overflow-x-auto -mx-2 px-2 mt-2">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Time
                  </th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Order / Call
                  </th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Type
                  </th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Model
                  </th>
                  <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">
                    Tokens / Audio
                  </th>
                  <th className="py-2.5 pr-3 font-medium text-right whitespace-nowrap">
                    Cost (USD)
                  </th>
                  <th className="py-2.5 font-medium text-right whitespace-nowrap">
                    Cost (₹)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {metrics.map((m) => {
                  const isVoice =
                    m.type === "voice" || m.category === "voice_call";
                  const inr =
                    m.estimatedCostInr > 0
                      ? m.estimatedCostInr
                      : m.estimatedCostUsd * FALLBACK_USD_TO_INR;
                  return (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3 font-[family-name:var(--font-mono)] text-slate-500 tabular-nums whitespace-nowrap">
                        {m.createdAtLabel}
                      </td>
                      <td className="py-2.5 pr-3 font-[family-name:var(--font-mono)] font-medium text-slate-900 whitespace-nowrap">
                        {m.callId ? `${m.orderId} (${m.callId})` : m.orderId}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-700 whitespace-nowrap">
                        {isVoice ? "voice" : "agent"}
                      </td>
                      <td className="py-2.5 pr-3 font-[family-name:var(--font-mono)] text-slate-600 whitespace-nowrap">
                        {m.modelName}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-700 tabular-nums whitespace-nowrap">
                        {isVoice
                          ? `${m.duration}s (${(m.voiceInputSeconds + m.voiceOutputSeconds).toFixed(1)}s audio · ${m.tokens} tok)`
                          : `${m.tokens} tok`}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-600 tabular-nums whitespace-nowrap">
                        ${m.estimatedCostUsd.toFixed(5)}
                      </td>
                      <td className="py-2.5 text-right font-[family-name:var(--font-mono)] font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {formatInr(inr)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
