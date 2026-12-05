import {
  DEFAULT_CONSENT_PREFERENCES,
  DEFAULT_RESIDENT_PROFILE,
  type AddressLockState,
  type AgentExecutionLogEntry,
  type ConsentCheckRequest,
  type ConsentCheckResponse,
  type ConsentDecision,
  type ConsentPreferences,
  type DeliveryOrder,
  type GovernanceRole,
  type OrderStatus,
  type PlatformStatus,
  type PlatformWebhookPayload,
  type PlatformWebhookResponse,
  type PolicyRule,
  type ResidentProfile,
  type RiskLevel,
  type UsageMetricEntry,
} from "../data/mockOrders";
import { getAuthorizedJsonHeaders } from "./firebaseClient";

export interface ConsentCheckContext {
  residentProfile?: ResidentProfile;
  policies?: PolicyRule[];
  blockedSenders?: string[];
  addressLock?: AddressLockState;
  recentOrders?: DeliveryOrder[];
}

export interface GovernanceRuntimeConfig {
  role: GovernanceRole;
  emergencyStop: boolean;
  consentPreferences: ConsentPreferences;
}

export interface AgentWorkflowRequest {
  deliveryEvent: DeliveryOrder;
  residentProfile: ResidentProfile;
  policies: PolicyRule[];
  blockedSenders: string[];
  addressLock: AddressLockState;
  recentOrders: DeliveryOrder[];
  governance: GovernanceRuntimeConfig;
  explicitConfirmation?: {
    confirmed: boolean;
    decision: "approve" | "reject";
    channel: "voice" | "human_review";
    note?: string;
  };
}

export interface AgentWorkflowResponse {
  ok: boolean;
  halted: boolean;
  requiresExplicitConfirmation: boolean;
  simulated: boolean;
  platformConfirmed: boolean;
  notice: string;
  finalDecision: ConsentDecision;
  orderStatus: OrderStatus;
  platformStatus: PlatformStatus;
  confirmationState: "not_required" | "awaiting_confirmation" | "confirmed";
  riskLevel: RiskLevel;
  riskReason: string;
  recommendedAction: string;
  steps: Array<Omit<AgentExecutionLogEntry, "id" | "createdAtLabel">>;
  usage: {
    modelName: string;
    promptTokens: number;
    outputTokens: number;
    latencyMs: number;
    estimatedCostUsd: number;
  };
  usageMetric?: UsageMetricEntry;
}

export async function checkDelivery(
  request: ConsentCheckRequest,
  context?: ConsentCheckContext
): Promise<ConsentCheckResponse> {
  const residentProfile = context?.residentProfile ?? DEFAULT_RESIDENT_PROFILE;
  const headers = await getAuthorizedJsonHeaders();
  const response = await fetch("/api/consent-check", {
    method: "POST",
    headers,
    body: JSON.stringify({
      request,
      residentProfile,
      policies: context?.policies ?? [],
      blockedSenders: context?.blockedSenders ?? [],
      addressLock: context?.addressLock ?? { locked: false },
      recentOrders: context?.recentOrders ?? [],
    }),
  });

  const data = (await response.json()) as Partial<ConsentCheckResponse> & {
    error?: string;
  };
  if (!response.ok || !data.decision || !data.risk || !data.reason) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return {
    decision: data.decision,
    risk: data.risk,
    reason: data.reason,
    simulated: Boolean(data.simulated ?? true),
    usage: data.usage,
  };
}

export async function processDeliveryWithAgent(
  payload: AgentWorkflowRequest
): Promise<AgentWorkflowResponse> {
  const headers = await getAuthorizedJsonHeaders();
  const response = await fetch("/api/agent/process", {
    method: "POST",
    headers,
    body: JSON.stringify({
      ...payload,
      governance: {
        role: payload.governance?.role ?? "owner",
        emergencyStop: Boolean(payload.governance?.emergencyStop),
        consentPreferences: {
          ...DEFAULT_CONSENT_PREFERENCES,
          ...(payload.governance?.consentPreferences ?? {}),
        },
      },
    }),
  });

  const data = (await response.json()) as Partial<AgentWorkflowResponse> & {
    error?: string;
  };
  if (!response.ok || !data.orderStatus || !data.finalDecision) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return data as AgentWorkflowResponse;
}

export async function confirmDeliveryDecision(
  payload: AgentWorkflowRequest & {
    explicitConfirmation: {
      confirmed: boolean;
      decision: "approve" | "reject";
      channel: "voice" | "human_review";
      note?: string;
    };
  }
): Promise<AgentWorkflowResponse> {
  const headers = await getAuthorizedJsonHeaders();
  const response = await fetch("/api/agent/confirm", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const data = (await response.json()) as Partial<AgentWorkflowResponse> & {
    error?: string;
  };
  if (!response.ok || !data.orderStatus || !data.finalDecision) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return data as AgentWorkflowResponse;
}

export async function sendPlatformWebhook(
  payload: PlatformWebhookPayload
): Promise<PlatformWebhookResponse> {
  const headers = await getAuthorizedJsonHeaders();
  const response = await fetch("/api/platform-webhook", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const data = (await response.json()) as Partial<PlatformWebhookResponse> & {
    error?: string;
  };
  if (!response.ok || !data.platform_status) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }

  return {
    ok: Boolean(data.ok),
    simulated: Boolean(data.simulated ?? true),
    partner_confirmed: Boolean(data.partner_confirmed ?? false),
    order_id: data.order_id ?? payload.order_id,
    resident_decision: data.resident_decision ?? payload.resident_decision,
    platform_status: data.platform_status,
    notice:
      data.notice ??
      "Recorded in simulated platform adapter (no live merchant API confirmed).",
    timestamp: data.timestamp ?? new Date().toISOString(),
  };
}

export async function fetchServerUsageMetrics(): Promise<UsageMetricEntry[]> {
  const headers = await getAuthorizedJsonHeaders();
  const response = await fetch("/api/usage-metrics", {
    method: "GET",
    headers,
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const data = (await response.json()) as { metrics?: UsageMetricEntry[] };
  return Array.isArray(data.metrics) ? data.metrics : [];
}
