import { useMemo, useState } from "react";
import {
  AlertOctagon,
  CheckCircle2,
  Download,
  Eye,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from "lucide-react";
import type {
  AgentExecutionLogEntry,
  ConsentDecisionRecordEntry,
  ConsentPreferences,
  DeliveryOrder,
  GovernanceRole,
} from "../data/mockOrders";

interface GovernancePanelProps {
  role: GovernanceRole;
  persistedRole?: GovernanceRole;
  emergencyStop: boolean;
  consentPreferences: ConsentPreferences;
  pendingOrders: DeliveryOrder[];
  agentLogs: AgentExecutionLogEntry[];
  consentDecisions: ConsentDecisionRecordEntry[];
  savingGovernance: boolean;
  retentionFilteredCount?: number;
  retentionNotice?: string | null;
  onEnforceRetention?: () => void;
  onChangeRole: (role: GovernanceRole) => void;
  onToggleEmergencyStop: () => void;
  onUpdateConsentPreferences: (next: ConsentPreferences) => void;
  onHumanConfirmOrder: (
    order: DeliveryOrder,
    decision: "approve" | "reject"
  ) => void;
}

const ROLE_DESCRIPTIONS: Record<
  GovernanceRole,
  { label: string; summary: string; permissions: string[] }
> = {
  owner: {
    label: "Owner",
    summary: "Full administrative, emergency stop, and confirmation authority.",
    permissions: [
      "Approve & Reject deliveries",
      "Toggle Emergency Stop",
      "Edit Protection Setup & Policies",
      "Manage Consent & PII Masking",
    ],
  },
  guardian: {
    label: "Guardian",
    summary: "Household operator authorized to review and confirm held orders.",
    permissions: [
      "Approve & Reject held deliveries",
      "Run Live Voice screening",
      "Trigger Emergency Stop",
      "View masked audit logs",
    ],
  },
  auditor: {
    label: "Auditor (Read-Only)",
    summary: "Compliance reviewer with read-only access to logs and decisions.",
    permissions: [
      "Read Agent Tool Execution Logs",
      "Export Audit JSON",
      "Blocked from approving/rejecting orders",
      "Blocked from mutating protection rules",
    ],
  },
};

export function GovernancePanel({
  role,
  persistedRole = "guardian",
  emergencyStop,
  consentPreferences,
  pendingOrders,
  agentLogs,
  consentDecisions,
  savingGovernance,
  retentionFilteredCount = 0,
  retentionNotice = null,
  onEnforceRetention,
  onChangeRole,
  onToggleEmergencyStop,
  onUpdateConsentPreferences,
  onHumanConfirmOrder,
}: GovernancePanelProps) {
  const [logSearch, setLogSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "success" | "awaiting_confirmation" | "blocked" | "error"
  >("all");

  const isAuditor = role === "auditor";
  const canConfirmHumanActions = !isAuditor && !emergencyStop;

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return agentLogs.filter((log) => {
      if (statusFilter !== "all" && log.status !== statusFilter) return false;
      if (!q) return true;
      return (
        log.orderId.toLowerCase().includes(q) ||
        log.toolName.toLowerCase().includes(q) ||
        log.stepPhase.toLowerCase().includes(q) ||
        log.outputSummary.toLowerCase().includes(q)
      );
    });
  }, [agentLogs, logSearch, statusFilter]);

  const handleExportAuditJson = () => {
    const bundle = {
      exportedAt: new Date().toISOString(),
      governanceRole: role,
      emergencyStop,
      consentPreferences,
      consentDecisions,
      agentExecutionLogs: agentLogs,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `kaapaan-governance-audit-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="w-full space-y-6">
      {emergencyStop && (
        <div
          role="alert"
          className="w-full rounded-2xl border border-red-300 bg-red-50 px-6 py-4 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertOctagon
              className="w-5 h-5 text-red-600 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-sm font-semibold text-red-900">
                Emergency Stop is active — Autonomous agent actions paused
              </h2>
              <p className="text-xs text-red-800 mt-0.5">
                All incoming deliveries are held automatically without agent
                rejections or simulated partner webhooks until resumed.
              </p>
            </div>
          </div>
          {!isAuditor && (
            <button
              type="button"
              disabled={savingGovernance}
              onClick={onToggleEmergencyStop}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              Resume Agent Operations
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section
          aria-label="Role-based permissions and emergency stop"
          className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-7 space-y-6"
        >
          <div className="flex items-start justify-between gap-4 border-b border-slate-200/80 pb-4">
            <div>
              <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-900">
                Enterprise Governance
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                RBAC enforcement, kill switch, and consent controls
              </p>
            </div>
            <button
              type="button"
              disabled={isAuditor || savingGovernance}
              onClick={onToggleEmergencyStop}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                emergencyStop
                  ? "bg-slate-900 hover:bg-slate-800 text-white"
                  : "bg-red-600 hover:bg-red-700 text-white"
              }`}
            >
              <AlertOctagon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {emergencyStop ? "Disable Emergency Stop" : "Emergency Stop"}
              </span>
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-medium text-slate-700">
                Active operator role (RBAC)
              </span>
              <span className="text-[11px] font-[family-name:var(--font-mono)] text-slate-500">
                {role}
              </span>
            </div>
            <div
              role="group"
              aria-label="Governance role selector"
              className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl"
            >
              {(["owner", "guardian", "auditor"] as GovernanceRole[]).map(
                (r) => {
                  const lockedOwner = r === "owner" && persistedRole !== "owner";
                  return (
                    <button
                      key={r}
                      type="button"
                      disabled={savingGovernance || lockedOwner}
                      title={
                        lockedOwner
                          ? "Owner role can only be assigned by trusted backend provisioning"
                          : undefined
                      }
                      onClick={() => onChangeRole(r)}
                      className={`py-2 px-2.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                        lockedOwner
                          ? "text-slate-400 cursor-not-allowed opacity-60"
                          : "cursor-pointer"
                      } ${
                        role === r
                          ? "bg-white text-slate-900 shadow-sm"
                          : !lockedOwner
                            ? "text-slate-600 hover:text-slate-900"
                            : ""
                      }`}
                    >
                      {r === "owner"
                        ? "Owner (Backend)"
                        : r === "guardian"
                          ? "Guardian"
                          : "Auditor"}
                    </button>
                  );
                }
              )}
            </div>

            <div className="mt-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                {isAuditor ? (
                  <Eye className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                ) : (
                  <UserCheck className="w-3.5 h-3.5 text-[#0D6E52]" aria-hidden="true" />
                )}
                <span>{ROLE_DESCRIPTIONS[role].label}</span>
              </div>
              <p className="text-xs text-slate-600">
                {ROLE_DESCRIPTIONS[role].summary}
              </p>
              <ul className="space-y-1 pt-1">
                {ROLE_DESCRIPTIONS[role].permissions.map((perm) => (
                  <li
                    key={perm}
                    className="text-[11px] text-slate-600 flex items-center gap-1.5"
                  >
                    <span className="w-1 h-1 rounded-full bg-slate-400" />
                    <span>{perm}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200/80 space-y-3">
            <h3 className="text-xs font-semibold text-slate-800">
              Consent &amp; Data Access Restrictions
            </h3>

            <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-800">
                  Require explicit human confirmation to reject
                </div>
                <div className="text-[11px] text-slate-500">
                  Prevents autonomous rejections without resident approval
                </div>
              </div>
              <input
                type="checkbox"
                disabled={isAuditor || savingGovernance}
                checked={consentPreferences.requireHumanApprovalForReject}
                onChange={(e) =>
                  onUpdateConsentPreferences({
                    ...consentPreferences,
                    requireHumanApprovalForReject: e.target.checked,
                  })
                }
                className="w-4 h-4 accent-[#0D6E52]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-800">
                  Mask PII in agent audit logs
                </div>
                <div className="text-[11px] text-slate-500">
                  Redacts phone numbers &amp; emails before Firestore logging
                </div>
              </div>
              <input
                type="checkbox"
                disabled={isAuditor || savingGovernance}
                checked={consentPreferences.piiMaskingEnabled}
                onChange={(e) =>
                  onUpdateConsentPreferences({
                    ...consentPreferences,
                    piiMaskingEnabled: e.target.checked,
                  })
                }
                className="w-4 h-4 accent-[#0D6E52]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-800">
                  Voice screening consent active
                </div>
                <div className="text-[11px] text-slate-500">
                  Allows Gemini Live calls on flagged COD arrivals
                </div>
              </div>
              <input
                type="checkbox"
                disabled={isAuditor || savingGovernance}
                checked={consentPreferences.voiceScreeningEnabled}
                onChange={(e) =>
                  onUpdateConsentPreferences({
                    ...consentPreferences,
                    voiceScreeningEnabled: e.target.checked,
                  })
                }
                className="w-4 h-4 accent-[#0D6E52]"
              />
            </label>

            <div className="px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-medium text-slate-800 block">
                    Log retention window
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {retentionFilteredCount > 0
                      ? `${retentionFilteredCount} older ${retentionFilteredCount === 1 ? "record" : "records"} hidden beyond ${consentPreferences.retentionDays}d`
                      : `Showing records within last ${consentPreferences.retentionDays} days`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {([7, 30, 90] as const).map((days) => (
                      <button
                        key={days}
                        type="button"
                        disabled={isAuditor || savingGovernance}
                        onClick={() =>
                          onUpdateConsentPreferences({
                            ...consentPreferences,
                            retentionDays: days,
                          })
                        }
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                          consentPreferences.retentionDays === days
                            ? "bg-white text-slate-900 shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {days}d
                      </button>
                    ))}
                  </div>
                  {onEnforceRetention && (
                    <button
                      type="button"
                      disabled={isAuditor || savingGovernance}
                      onClick={onEnforceRetention}
                      className="px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 cursor-pointer whitespace-nowrap"
                    >
                      Apply retention
                    </button>
                  )}
                </div>
              </div>
              {retentionNotice && (
                <div className="text-[11px] text-[#0D6E52] font-medium">
                  {retentionNotice}
                </div>
              )}
            </div>
          </div>
        </section>

        <section
          aria-label="Human approval queue for held deliveries"
          className="lg:col-span-7 bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-7 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-4">
            <div>
              <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-900">
                Human Approval Queue
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Sensitive actions (rejecting COD deliveries) require explicit
                confirmation here or via Live Voice
              </p>
            </div>
            <span className="font-[family-name:var(--font-mono)] text-xs font-medium text-slate-700 tabular-nums">
              {pendingOrders.length} awaiting confirmation
            </span>
          </div>

          {pendingOrders.length === 0 ? (
            <div className="py-10 flex flex-col items-center justify-center text-center">
              <ShieldCheck
                className="w-7 h-7 text-slate-300 mb-2"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-slate-700">
                No deliveries waiting for manual confirmation
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md">
                When the autonomous agent flags a COD arrival and holds it for
                explicit consent, it appears here alongside Live Voice review.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {pendingOrders.map((order) => (
                <div
                  key={order.id}
                  className="p-4 rounded-xl border border-amber-200/90 bg-amber-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-[family-name:var(--font-mono)] font-semibold text-slate-900">
                        {order.id}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-medium text-slate-800">
                        {order.platform} (Simulated)
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-[family-name:var(--font-mono)] font-semibold text-slate-900 tabular-nums">
                        ₹{order.amount.toLocaleString("en-IN")} {order.paymentType}
                      </span>
                    </div>
                    <div className="text-xs text-slate-700">
                      {order.item} — <span className="text-slate-500">{order.store}</span>
                    </div>
                    <div className="text-[11px] text-amber-900">
                      {order.riskReason ?? "Awaiting explicit resident confirmation"}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={!canConfirmHumanActions || savingGovernance}
                      onClick={() => onHumanConfirmOrder(order, "approve")}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0D6E52] hover:bg-[#0A5740] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Approve</span>
                    </button>

                    <button
                      type="button"
                      disabled={!canConfirmHumanActions || savingGovernance}
                      onClick={() => onHumanConfirmOrder(order, "reject")}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Confirm Reject</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {consentDecisions.length > 0 && (
            <div className="pt-4 border-t border-slate-200/80">
              <h3 className="text-xs font-semibold text-slate-800 mb-3">
                Recent Immutable Consent Decisions ({consentDecisions.length})
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium whitespace-nowrap">Time</th>
                      <th className="py-2 pr-3 font-medium whitespace-nowrap">Order</th>
                      <th className="py-2 pr-3 font-medium whitespace-nowrap">Decision</th>
                      <th className="py-2 pr-3 font-medium whitespace-nowrap">Channel</th>
                      <th className="py-2 font-medium whitespace-nowrap">Partner API</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {consentDecisions.slice(0, 8).map((dec) => (
                      <tr key={dec.id}>
                        <td className="py-2 pr-3 font-[family-name:var(--font-mono)] text-slate-500 tabular-nums whitespace-nowrap">
                          {dec.createdAtLabel}
                        </td>
                        <td className="py-2 pr-3 font-[family-name:var(--font-mono)] font-medium text-slate-900 whitespace-nowrap">
                          {dec.orderId}
                        </td>
                        <td className="py-2 pr-3 font-medium text-slate-800 whitespace-nowrap">
                          {dec.decision}
                          {dec.explicitConfirmation ? " (Confirmed)" : ""}
                        </td>
                        <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">
                          {dec.channel}
                        </td>
                        <td className="py-2 text-slate-500 whitespace-nowrap">
                          {dec.platformConfirmed
                            ? "Live Confirmed"
                            : "Simulated Webhook"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>

      <section
        aria-label="Agent tool execution history and audit logs"
        className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-900">
                Agent Tool Execution History &amp; Audit Log
              </h2>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52]">
                <Lock className="w-3 h-3" aria-hidden="true" />
                <span>Immutable Firestore Trail</span>
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {agentLogs.length} recorded Gemini tool calls &amp; governance gates
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Filter agent log status"
              className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            >
              {(
                [
                  { key: "all", label: "All" },
                  { key: "success", label: "Executed" },
                  { key: "awaiting_confirmation", label: "Confirm Gate" },
                  { key: "blocked", label: "Blocked" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusFilter(tab.key)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === tab.key
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportAuditJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export Audit JSON</span>
            </button>
          </div>
        </div>

        <div className="py-4">
          <div className="relative">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              placeholder="Search by order ID, tool name (assessDeliveryRisk, rejectDelivery...), or output..."
              className="w-full h-10 pl-10 pr-3.5 text-sm bg-slate-50/70 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#0D6E52]"
            />
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 border-t border-slate-100">
            <ShieldAlert
              className="w-6 h-6 text-slate-300 mx-auto mb-2"
              aria-hidden="true"
            />
            No agent execution logs match this filter yet. Simulate a delivery
            order to see Gemini tool traces recorded here.
          </div>
        ) : (
          <div className="overflow-x-auto -mx-2 px-2">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">Time</th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">Order</th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">
                    Tool &amp; Phase
                  </th>
                  <th className="py-2.5 pr-3 font-medium whitespace-nowrap">Status</th>
                  <th className="py-2.5 pr-3 font-medium">Summary</th>
                  <th className="py-2.5 font-medium text-right whitespace-nowrap">
                    Tokens / Latency
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-3 align-top font-[family-name:var(--font-mono)] text-slate-500 tabular-nums whitespace-nowrap">
                      {log.createdAtLabel}
                    </td>
                    <td className="py-3 pr-3 align-top font-[family-name:var(--font-mono)] font-medium text-slate-900 whitespace-nowrap">
                      {log.orderId}
                    </td>
                    <td className="py-3 pr-3 align-top whitespace-nowrap">
                      <div className="font-[family-name:var(--font-mono)] font-medium text-slate-900">
                        {log.toolName}()
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {log.stepPhase}
                      </div>
                    </td>
                    <td className="py-3 pr-3 align-top whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          log.status === "blocked" || log.status === "error"
                            ? "text-red-700"
                            : log.status === "awaiting_confirmation"
                              ? "text-amber-700"
                              : "text-[#0D6E52]"
                        }`}
                      >
                        {log.status}
                      </span>
                    </td>
                    <td className="py-3 pr-3 align-top text-slate-700 min-w-[240px]">
                      <div>{log.outputSummary}</div>
                      <div className="text-[11px] text-slate-400 font-[family-name:var(--font-mono)] mt-0.5">
                        {log.modelName}
                        {log.piiMasked ? " · PII masked" : ""}
                        {log.simulatedPlatform ? " · Simulated partner" : ""}
                      </div>
                    </td>
                    <td className="py-3 align-top text-right font-[family-name:var(--font-mono)] text-slate-600 tabular-nums whitespace-nowrap">
                      <div>
                        {log.promptTokens + log.outputTokens} tok
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {log.latencyMs} ms
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
