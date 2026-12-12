export type DeliveryPlatform =
  | "Amazon"
  | "Flipkart"
  | "Zomato"
  | "Swiggy"
  | "Other";

export type ProviderMode = "simulated" | "partner_api";
export type PaymentType = "Prepaid" | "COD";
export type RiskLevel = "Low" | "Medium" | "High";
export type PreferredLanguage = "English" | "Tamil" | "Tanglish";
export type GovernanceRole = "owner" | "guardian" | "auditor";
export type ConfirmationState =
  | "not_required"
  | "awaiting_confirmation"
  | "confirmed";

export type OrderStatus =
  | "Verified"
  | "Delivered"
  | "Held, waiting for resident"
  | "Pending Review"
  | "Approved"
  | "Rejected"
  | "Sender Blocked"
  | "Auto-Cancelled";

export type PlatformStatus = "held" | "released" | "cancelled";
export type ConsentDecision = "proceed" | "hold" | "block";
export type ResidentWebhookDecision = "approve" | "reject" | "timeout";

/**
 * Field boundaries synchronized verbatim with firebase-blueprint.json and firestore.rules.
 */
export const FIELD_LIMITS = {
  idPattern: /^[a-zA-Z0-9_-]+$/,
  idMaxLength: 128,
  residentNameMax: 100,
  phoneMax: 32,
  addressMax: 240,
  storeMax: 120,
  senderMax: 120,
  itemMax: 160,
  riskReasonMax: 280,
  incidentReasonMax: 300,
  evidenceMax: 360,
  logSummaryMax: 400,
  trustedSendersMax: 30,
  trustedStoresMax: 30,
  blockedSendersMax: 50,
  activePoliciesMax: 20,
} as const;

export interface ConsentCheckRequest {
  address: string;
  amount: number;
  payment: PaymentType;
  sender_id: string;
  time: string;
  platform: DeliveryPlatform;
}

export interface ConsentCheckResponse {
  decision: ConsentDecision;
  risk: RiskLevel;
  reason: string;
  simulated?: boolean;
  usage?: {
    modelName: string;
    promptTokens: number;
    outputTokens: number;
    latencyMs: number;
  };
}

export interface PlatformWebhookPayload {
  order_id: string;
  resident_decision: ResidentWebhookDecision;
}

export interface PlatformWebhookResponse {
  ok: boolean;
  simulated: boolean;
  partner_confirmed: boolean;
  order_id: string;
  resident_decision: ResidentWebhookDecision;
  platform_status: "released" | "cancelled";
  notice: string;
  timestamp: string;
}

export interface DeliveryOrder {
  id: string;
  firestoreId?: string;
  orderId?: string;
  platform: DeliveryPlatform;
  providerMode?: ProviderMode;
  store: string;
  sender: string;
  item: string;
  amount: number;
  paymentType: PaymentType;
  time: string;
  eta: string;
  status: OrderStatus;
  platformStatus?: PlatformStatus;
  consentDecision?: ConsentDecision;
  riskLevel?: RiskLevel;
  riskReason?: string;
  confirmationState?: ConfirmationState;
  holdExpiresAt?: number | null;
  createdAtMs?: number;
}

export interface ProtectionRules {
  unknownSenders: "ask" | "auto-reject";
  codFromUnknown: "reject" | "ask";
  lateNightAlwaysCall: boolean;
  autoCancelOnTimeout: boolean;
  demoTimerSeconds: 20 | 300;
}

export interface ConsentPreferences {
  voiceScreeningEnabled: boolean;
  piiMaskingEnabled: boolean;
  retentionDays: 7 | 30 | 90;
  requireHumanApprovalForReject: boolean;
  requireHumanApprovalForLock: boolean;
}

export interface ResidentProfile {
  residentName: string;
  preferredLanguage: PreferredLanguage;
  phoneNumber: string;
  address: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  trustedSenders: string[];
  trustedStores: string[];
  rules: ProtectionRules;
  governanceRole?: GovernanceRole;
  emergencyStop?: boolean;
  consentPreferences?: ConsentPreferences;
}

export interface IncidentEntry {
  id: string;
  time: string;
  orderId: string;
  platform?: DeliveryPlatform | "System";
  action: string;
  reason: string;
  evidence?: string;
  complaintDraft?: string;
  createdAtMs?: number;
}

export interface PolicyRule {
  id: string;
  rule: string;
  createdAt: string;
}

export interface AddressLockState {
  locked: boolean;
  hours: number | null;
  reason: string | null;
  lockedAt: string | null;
}

export interface AgentExecutionLogEntry {
  id: string;
  orderId: string;
  toolName: string;
  stepPhase: string;
  status: "success" | "blocked" | "awaiting_confirmation" | "error";
  inputSummary: string;
  outputSummary: string;
  modelName: string;
  promptTokens: number;
  outputTokens: number;
  latencyMs: number;
  piiMasked: boolean;
  simulatedPlatform: boolean;
  createdAtLabel: string;
  createdAtMs?: number;
}

export interface ConsentDecisionRecordEntry {
  id: string;
  deliveryEventId: string;
  orderId: string;
  decision: "approve" | "reject" | "hold" | "block" | "timeout";
  channel: "voice" | "human_review" | "auto_policy" | "timeout";
  explicitConfirmation: boolean;
  reason: string;
  platformConfirmed: boolean;
  providerMode: ProviderMode;
  createdAtLabel: string;
}

export interface UsageMetricEntry {
  id: string;
  callId?: string;
  type?: "voice" | "agent" | string;
  category:
    | "voice_call"
    | "agent_workflow"
    | "consent_check"
    | "risk_scoring"
    | "firestore_op";
  modelName: string;
  promptTokens: number;
  outputTokens: number;
  tokens: number;
  duration: number;
  voiceInputSeconds: number;
  voiceOutputSeconds: number;
  bargeInCount: number;
  backendOpsCount: number;
  latencyMs?: number;
  estimatedCostUsd: number;
  estimatedCostInr: number;
  orderId: string;
  createdAtLabel: string;
  createdAtMs?: number;
}

export const DEFAULT_CONSENT_PREFERENCES: ConsentPreferences = {
  voiceScreeningEnabled: true,
  piiMaskingEnabled: true,
  retentionDays: 30,
  requireHumanApprovalForReject: true,
  requireHumanApprovalForLock: false,
};

export const DEFAULT_RESIDENT_PROFILE: ResidentProfile = {
  residentName: "Ananya S.",
  preferredLanguage: "Tanglish",
  phoneNumber: "+91 98401 55210",
  address: "Flat 4B, Lotus Enclave, Adyar, Chennai 600020",
  emergencyContactName: "Priya R. (Sister)",
  emergencyContactPhone: "+91 98400 12345",
  trustedSenders: [
    "Karthik N. (Resident)",
    "Priya R. (Family)",
    "Divya M. (Resident)",
  ],
  trustedStores: [
    "Appario Retail Pvt Ltd",
    "A2B Veg Restaurant",
    "Chai Point",
  ],
  rules: {
    unknownSenders: "ask",
    codFromUnknown: "reject",
    lateNightAlwaysCall: true,
    autoCancelOnTimeout: true,
    demoTimerSeconds: 20,
  },
  governanceRole: "guardian",
  emergencyStop: false,
  consentPreferences: DEFAULT_CONSENT_PREFERENCES,
};

export const INITIAL_DELIVERY_ORDERS: DeliveryOrder[] = [];
