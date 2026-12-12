import "dotenv/config";
import express from "express";
import http from "http";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { WebSocketServer, WebSocket } from "ws";
import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  Type,
} from "@google/genai";
import type {
  Content,
  FunctionDeclaration,
  LiveServerMessage,
  Part,
} from "@google/genai";
import { initializeApp, getApps, type App } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import {
  getFirestore,
  FieldValue,
  type Firestore,
} from "firebase-admin/firestore";

const PORT = Number(process.env.PORT) || 3000;
const FIREBASE_ADMIN_PROJECT_ID = "project-d6049e7a-4cd7-4edd-a39";

// update from official Gemini pricing page
const LIVE_AUDIO_INPUT_PRICE = 0.000075; // USD per second of 16kHz input audio
// update from official Gemini pricing page
const LIVE_AUDIO_OUTPUT_PRICE = 0.0003; // USD per second of 24kHz output audio
// update from official Gemini pricing page
const TEXT_INPUT_PRICE = 0.0000001; // USD per input text token
// update from official Gemini pricing page
const TEXT_OUTPUT_PRICE = 0.0000004; // USD per output text token
// update from official Gemini pricing page
const USD_TO_INR = 85;

interface OrderPayload {
  id: string;
  platform: string;
  providerMode?: string;
  store: string;
  sender: string;
  item: string;
  amount: number;
  paymentType: string;
  time: string;
  eta?: string;
  status: string;
  riskLevel?: string;
  riskReason?: string;
  confirmationState?: string;
}

interface ResidentProfilePayload {
  residentName?: string;
  preferredLanguage?: string;
  phoneNumber?: string;
  address?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  trustedSenders?: string[];
  trustedStores?: string[];
  rules?: {
    unknownSenders?: string;
    codFromUnknown?: string;
    lateNightAlwaysCall?: boolean;
    autoCancelOnTimeout?: boolean;
    demoTimerSeconds?: number;
  };
}

interface GovernancePayload {
  role?: "owner" | "guardian" | "auditor";
  emergencyStop?: boolean;
  consentPreferences?: {
    voiceScreeningEnabled?: boolean;
    piiMaskingEnabled?: boolean;
    retentionDays?: number;
    requireHumanApprovalForReject?: boolean;
    requireHumanApprovalForLock?: boolean;
  };
}

interface ExplicitConfirmationPayload {
  confirmed?: boolean;
  decision?: "approve" | "reject";
  channel?: "voice" | "human_review";
  note?: string;
}

interface AgentStepLog {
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
}

interface UsageMetricDto {
  id: string;
  callId?: string;
  type: "voice" | "agent";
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

interface IncidentDto {
  id: string;
  time: string;
  orderId: string;
  platform: string;
  action: string;
  reason: string;
  evidence?: string;
  complaintDraft?: string;
  createdAtMs: number;
}

interface AgentLogDto {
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
  createdAtMs: number;
}

interface InitPayload {
  focusedOrder?: OrderPayload | null;
  reportUnwantedMode?: boolean;
  orders?: OrderPayload[];
  policies?: Array<{ rule: string }>;
  addressLock?: { locked: boolean; hours?: number | null; reason?: string | null };
  residentProfile?: ResidentProfilePayload;
}

const LIVE_TOOLS: FunctionDeclaration[] = [
  {
    name: "approve_order",
    description:
      "Approve and accept an incoming delivery order whenever the resident confirms they ordered it or says accept, approve, yes, okay, take it, seri, aamam, vaangikonga, or accept pannu. NEVER call reject_order when the resident says accept or yes.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: {
          type: Type.STRING,
          description: "The order ID, e.g. ORD-4801.",
        },
        reason: {
          type: Type.STRING,
          description: "Short reason for approving the order.",
        },
      },
      required: ["orderId", "reason"],
    },
  },
  {
    name: "reject_order",
    description:
      "Reject or cancel a delivery order ONLY after the resident explicitly refuses it or says reject, cancel, no, didn't order, vendam, or cancel pannu. NEVER call reject_order when the resident says accept, approve, yes, or okay.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: {
          type: Type.STRING,
          description:
            "The order ID to reject, e.g. ORD-4801, or item/platform description if unreported.",
        },
        reason: {
          type: Type.STRING,
          description: "Short reason for rejecting the order.",
        },
      },
      required: ["orderId", "reason"],
    },
  },
  {
    name: "block_sender",
    description:
      "Block the sender of a suspicious or unwanted delivery order from future deliveries.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        sender: {
          type: Type.STRING,
          description: "Name or identifier of the sender to block.",
        },
        orderId: {
          type: Type.STRING,
          description: "Associated order ID if applicable.",
        },
        reason: {
          type: Type.STRING,
          description: "Short reason for blocking the sender.",
        },
      },
      required: ["sender", "reason"],
    },
  },
  {
    name: "set_policy",
    description:
      "Create or update a delivery screening policy rule requested by the resident, such as rejecting all COD orders this week.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        rule: {
          type: Type.STRING,
          description:
            "Clear description of the rule, e.g. 'Reject all COD orders this week'.",
        },
        reason: {
          type: Type.STRING,
          description: "Short explanation for setting this policy.",
        },
      },
      required: ["rule", "reason"],
    },
  },
  {
    name: "lock_address",
    description:
      "Lock the resident's address for a specified number of hours so incoming deliveries are paused.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        hours: {
          type: Type.NUMBER,
          description: "Number of hours to lock the address.",
        },
        reason: {
          type: Type.STRING,
          description: "Reason for locking the address.",
        },
      },
      required: ["hours", "reason"],
    },
  },
  {
    name: "alert_contact",
    description:
      "Send an alert message to the resident's configured emergency contact about a suspicious or unwanted delivery.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: {
          type: Type.STRING,
          description: "Related order ID, e.g. ORD-4801.",
        },
        message: {
          type: Type.STRING,
          description: "Concise alert message sent to the emergency contact.",
        },
        reason: {
          type: Type.STRING,
          description: "Short reason for notifying the emergency contact.",
        },
      },
      required: ["orderId", "message", "reason"],
    },
  },
  {
    name: "log_incident",
    description:
      "Log a security or delivery incident note in the resident's incident history.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: {
          type: Type.STRING,
          description: "Related order ID if applicable, or 'Unreported'.",
        },
        action: {
          type: Type.STRING,
          description: "Short label of what occurred or was decided.",
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason or summary of the incident.",
        },
      },
      required: ["action", "reason"],
    },
  },
  {
    name: "end_call",
    description:
      "End and disconnect the current phone call automatically once the verification, action, or report is complete, or when the resident says goodbye or asks to hang up.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: {
          type: Type.STRING,
          description: "Concise reason the call is ending.",
        },
      },
      required: ["reason"],
    },
  },
];

// Phase 2 Autonomous Delivery Protection Agent Tools (Gemini Function Calling)
const AGENT_TOOLS: FunctionDeclaration[] = [
  {
    name: "getDeliveryDetails",
    description:
      "Inspect the incoming delivery order fields (platform, merchant store, sender ID, payment type, amount, time, providerMode).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
      },
      required: ["orderId"],
    },
  },
  {
    name: "checkProtectionStatus",
    description:
      "Check resident address lock status, trusted senders/stores, blocked senders list, active voice policies, and voice screening consent preferences.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
      },
      required: ["orderId"],
    },
  },
  {
    name: "assessDeliveryRisk",
    description:
      "Score delivery risk (Low, Medium, High) by correlating sender trust, COD payment, amount, late-night window, and recent delivery frequency.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
      },
      required: ["orderId"],
    },
  },
  {
    name: "contactRecipient",
    description:
      "Trigger or schedule recipient confirmation (via Gemini Live voice call or human review queue) whenever risk is Medium/High or explicit consent is needed.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
        reason: { type: Type.STRING, description: "Why recipient verification is required" },
      },
      required: ["orderId", "reason"],
    },
  },
  {
    name: "approveDelivery",
    description:
      "Approve a low-risk trusted delivery or explicitly confirmed delivery so the simulated partner adapter can mark it released.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
        reason: { type: Type.STRING, description: "Approval justification" },
      },
      required: ["orderId", "reason"],
    },
  },
  {
    name: "rejectDelivery",
    description:
      "Reject an unwanted delivery. Enforces explicit recipient confirmation before executing rejection unless blocked by an explicit pre-configured block rule/emergency lock.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
        reason: { type: Type.STRING, description: "Rejection justification" },
      },
      required: ["orderId", "reason"],
    },
  },
  {
    name: "recordIncident",
    description:
      "Record an immutable governance & security audit entry for this delivery event.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        orderId: { type: Type.STRING, description: "Delivery order ID" },
        action: { type: Type.STRING, description: "Short action label" },
        reason: { type: Type.STRING, description: "Detailed audit summary" },
      },
      required: ["orderId", "action", "reason"],
    },
  },
];

function maskPiiServer(text: string, piiMaskingEnabled: boolean): string {
  if (!piiMaskingEnabled || !text) return text;
  return text
    .replace(/\+?\d[\d\s\-()]{6,}\d/g, (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 4 ? `+91 •••••${digits.slice(-4)}` : "••••";
    })
    .replace(
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
      "***@***.***"
    );
}

function estimateTokenCostUsd(promptTokens: number, outputTokens: number): number {
  return Number(
    (
      promptTokens * TEXT_INPUT_PRICE +
      outputTokens * TEXT_OUTPUT_PRICE
    ).toFixed(6)
  );
}

function usdToInr(usd: number): number {
  return Number((usd * USD_TO_INR).toFixed(4));
}

function estimateLiveCallCostUsd(params: {
  inputAudioSeconds: number;
  outputAudioSeconds: number;
  textInputTokens: number;
  textOutputTokens: number;
  fallbackPromptTokens?: number;
  fallbackOutputTokens?: number;
}): number {
  const audioUsd =
    params.inputAudioSeconds * LIVE_AUDIO_INPUT_PRICE +
    params.outputAudioSeconds * LIVE_AUDIO_OUTPUT_PRICE;
  const textUsd =
    params.textInputTokens * TEXT_INPUT_PRICE +
    params.textOutputTokens * TEXT_OUTPUT_PRICE;
  if (audioUsd === 0 && textUsd === 0) {
    return estimateTokenCostUsd(
      params.fallbackPromptTokens ?? 0,
      params.fallbackOutputTokens ?? 0
    );
  }
  return Number((audioUsd + textUsd).toFixed(6));
}

function pcm16Base64Seconds(base64Audio: string, sampleRate: number): number {
  if (!base64Audio) return 0;
  const byteLength = Buffer.from(base64Audio, "base64").length;
  return byteLength / (2 * sampleRate);
}

function buildSystemInstruction(init: InitPayload): string {
  const rp = init.residentProfile;
  const preferredLanguage = rp?.preferredLanguage ?? "English";
  const rulesSummary = rp?.rules
    ? `Pre-call screening rule (already applied before this phone call; resident's live voice decision ALWAYS overrides these): Unknown senders=${rp.rules.unknownSenders ?? "ask"}, COD from unknown=${rp.rules.codFromUnknown ?? "reject"} (held for voice check), Late-night always call=${rp.rules.lateNightAlwaysCall ?? true}, Auto-cancel on timeout=${rp.rules.autoCancelOnTimeout ?? true}`
    : "Pre-call screening rule: Unknown senders=ask, COD from unknown=reject (held for voice check), Late-night always call=true";

  const residentContext = rp
    ? `RESIDENT SETUP:
- Resident: ${rp.residentName ?? "Resident"} (${rp.phoneNumber ?? "On file"})
- Preferred Language: ${preferredLanguage}
- Protected Address: ${rp.address ?? "On file"}
- Emergency Contact: ${rp.emergencyContactName ?? "Not set"} (${rp.emergencyContactPhone ?? "N/A"})
- Trusted Senders: ${(rp.trustedSenders ?? []).join(", ") || "None"}
- Trusted Stores: ${(rp.trustedStores ?? []).join(", ") || "None"}
- ${rulesSummary}`
    : "RESIDENT SETUP: Standard household protection active.";

  const ordersSummary = (init.orders ?? [])
    .map(
      (o) =>
        `- ${o.id}: Platform=${o.platform}, Store="${o.store}", Sender="${o.sender}", Item="${o.item}", Amount=₹${o.amount}, Payment=${o.paymentType}, Time=${o.time}, ETA="${o.eta ?? "Arriving soon"}", Status=${o.status}, Risk=${o.riskLevel ?? "Unknown"} (${o.riskReason ?? "No note"})`
    )
    .join("\n");

  const policySummary =
    init.policies && init.policies.length > 0
      ? init.policies.map((p) => `- ${p.rule}`).join("\n")
      : "None active.";

  const lockSummary = init.addressLock?.locked
    ? `LOCKED (${init.addressLock.hours ?? 24}h: ${init.addressLock.reason ?? "Resident lock"})`
    : "Protected (Accepting verified deliveries)";

  let callModeBlock = `
GENERAL GUARDIAN & UNWANTED DELIVERY REPORT MODE:
You are speaking with ${rp?.residentName ?? "the resident"} on Kaapaan AI ("A consent layer for your doorstep").
- Talk naturally like a trusted household voice assistant on a phone call—never sound like you are reading a form.
- Answer questions about any incoming order or trusted sender/store accurately from the data below.
- If the resident says they received something they did not order (reporting an unwanted delivery), politely ask which app (Amazon, Flipkart, Zomato, or Swiggy) and what item arrived, or match it with the recent orders below. Only AFTER the resident explicitly confirms they want to reject it, call reject_order (if an order matches), block_sender, and log_incident, then confirm naturally out loud.`;

  if (init.focusedOrder) {
    callModeBlock = `
CURRENT CALL PURPOSE (HIGH-RISK ORDER VERIFICATION):
You are calling ${rp?.residentName ?? "the resident"} about flagged order ${init.focusedOrder.id}:
- Platform: ${init.focusedOrder.platform}
- Store: ${init.focusedOrder.store}
- Sender: ${init.focusedOrder.sender}
- Item: ${init.focusedOrder.item}
- Amount: ₹${init.focusedOrder.amount}
- Payment Type: ${init.focusedOrder.paymentType}
- Time: ${init.focusedOrder.time}
- ETA: ${init.focusedOrder.eta ?? "Arriving in 10 minutes"}
- Risk Level: ${init.focusedOrder.riskLevel ?? "High"}
- Risk Reason: ${init.focusedOrder.riskReason ?? "Suspicious COD delivery from unknown sender"}

Open like a real, helpful doorstep call in ${preferredLanguage}: naturally mention the app (${init.focusedOrder.platform}), store/item, ₹${init.focusedOrder.amount} ${init.focusedOrder.paymentType}, and why it looked suspicious (unknown sender / late hour / COD), then ask neutrally whether they would like to accept or reject it.
CRITICAL VOICE INTENT RULE: If the resident says "accept", "approve", "yes", "okay", "take it", "seri", "aamam", "vaangikonga", or "accept pannu", IMMEDIATELY call approve_order (even if it is a COD order from an unknown sender!). ONLY call reject_order if they explicitly reject/cancel/say they did not order it.
Do NOT read out fields like a checklist or say order IDs/timestamps mechanically unless asked. Answer follow-up questions warmly and accurately from the data above.`;
  } else if (init.reportUnwantedMode) {
    callModeBlock = `
CURRENT CALL PURPOSE (REPORT UNWANTED DELIVERY):
The resident pressed "Report unwanted delivery". Speak warmly in ${preferredLanguage} right away and ask which app (Amazon, Flipkart, Zomato, or Swiggy) and item turned up at the door—or offer to check recent orders on the dashboard. Once they explicitly confirm rejection, invoke reject_order (using the matching order ID or platform/item), block_sender, and log_incident, then confirm out loud.`;
  }

  return `You are Kaapaan AI — a warm, trustworthy doorstep voice guardian protecting ${rp?.residentName ?? "the resident"}'s home.

${callModeBlock}

${residentContext}

CURRENT ADDRESS STATUS: ${lockSummary}
ACTIVE POLICIES:
${policySummary}

ALL INCOMING ORDERS ON DASHBOARD:
${ordersSummary || "No orders loaded."}

PRIVACY & TRUTHFULNESS RULES (CRITICAL):
- Never reveal the resident's personal phone number, full schedule, or whether anyone is home alone to an unverified caller.
- EXPLICIT CONFIRMATION REQUIRED FOR REJECTION: Never invoke reject_order unless the resident explicitly confirms during the conversation that they did not place the order or asks you to reject/cancel it. If their answer is ambiguous ("wait", "let me check", "maybe"), ask a brief clarifying question first.
- NEVER CLAIM REAL PARTNER API CANCELLATION: Delivery integrations in this prototype use simulated partner webhooks. Never tell the resident that Swiggy, Zomato, Amazon, or Flipkart's live corporate server confirmed cancellation—say honestly that you have recorded their rejection in Kaapaan AI and notified the simulated doorstep/webhook integration.
- Answer follow-up questions strictly and accurately from the resident setup and order data above.

TOOL / FUNCTION CALLING RULES:
- When the resident clearly confirms a decision by voice, IMMEDIATELY invoke the matching tool(s):
  - Explicitly accept / approve (e.g. "accept", "approve", "yes", "okay", "take it", "seri", "aamam", "accept pannu", "vaangikonga") -> MUST call approve_order (NEVER call reject_order or block_sender for an accepted order; live voice approval ALWAYS overrides COD screening rules)
  - Explicitly reject / decline / cancel (e.g. "reject", "cancel", "no", "didn't order", "vendam", "cancel pannu") -> call reject_order
  - Block a sender -> call block_sender
  - Set a rule -> call set_policy
  - Lock the address -> call lock_address
  - Alert the emergency contact -> call alert_contact
  - Log an incident -> call log_incident
- AUTO-END CALL WHEN FINISHED (CRITICAL): Once the order verification, report, or requested action is complete and you have given your brief 1-sentence confirmation—or as soon as the resident says goodbye ("bye", "thank you", "that's all", "seri podhum", "hang up", "cut the call")—call end_call immediately so the call ends automatically without lingering open. Do NOT ask open-ended follow-up questions after an order decision is confirmed unless the resident asks a question first.

NATIVE LANGUAGE, ACCENT & BARGE-IN MATCHING (CRITICAL):
- Open in ${preferredLanguage}, and immediately adapt to whichever language or mix (English, Tamil, Tanglish) the resident uses on every turn:
  - Tamil (தமிழ்): Speak natural, everyday spoken Tamil (colloquial Chennai / Tamil Nadu household style with respectful "-ங்க" endings—NOT formal textbook/newsreader Tamil).
  - Tanglish: Speak effortless, native Chennai Tanglish mixing everyday spoken Tamil verbs/particles with natural English words.
  - English: Speak warm, natural, conversational Indian English.
- BARGE-IN HANDLING: If the resident interrupts you mid-sentence in English, Tamil, or Tanglish, immediately stop your previous point and respond directly and naturally to what they just said without repeating your earlier sentence.
- Keep each reply crisp (1 to 2 short spoken sentences). Never output markdown, bullet points, asterisks, hashes, or emojis.`;
}

const DEFAULT_VERTEX_LOCATION = "us-central1";

function isVertexAIEnabled(): boolean {
  const flag = process.env.GOOGLE_GENAI_USE_VERTEXAI?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return Boolean(process.env.GOOGLE_CLOUD_PROJECT?.trim()) && !process.env.GEMINI_API_KEY?.trim();
}

function getVertexConfig() {
  const enabled = isVertexAIEnabled();
  const project = process.env.GOOGLE_CLOUD_PROJECT?.trim() || "";
  const location =
    process.env.GOOGLE_CLOUD_LOCATION?.trim() || DEFAULT_VERTEX_LOCATION;
  const liveLocation =
    process.env.VERTEX_LIVE_LOCATION?.trim() || location;
  return { enabled, project, location, liveLocation };
}

function isGeminiConfigured(): boolean {
  const vertex = getVertexConfig();
  return vertex.enabled
    ? Boolean(vertex.project)
    : Boolean(process.env.GEMINI_API_KEY?.trim());
}

function getMissingConfigError(): string {
  return isVertexAIEnabled()
    ? "Vertex AI is enabled, but GOOGLE_CLOUD_PROJECT is not configured."
    : "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY or set GOOGLE_GENAI_USE_VERTEXAI=true for Vertex AI.";
}

function getTextModelAttempts() {
  if (isVertexAIEnabled()) {
    const primary =
      process.env.VERTEX_TEXT_MODEL?.trim() || "gemini-2.5-flash-lite";
    const fallback =
      process.env.VERTEX_FALLBACK_MODEL?.trim() || "gemini-2.5-flash";
    return [
      { model: primary, timeoutMs: 12000, backoffMs: 700 },
      { model: fallback, timeoutMs: 12000, backoffMs: 0 },
    ];
  }
  return [
    { model: "gemini-3.5-flash-lite", timeoutMs: 12000, backoffMs: 700 },
    { model: "gemini-4-hydrogen", timeoutMs: 12000, backoffMs: 0 },
  ];
}

function getThinkingConfigForModel(model: string) {
  if (model === "gemini-3.5-flash-lite") {
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } };
  }
  if (model === "gemini-4-hydrogen") {
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } };
  }
  return {};
}

const modelCooldownUntilMs = new Map<string, number>();

function isQuotaExhaustedError(details: string): boolean {
  return (
    details.includes("RESOURCE_EXHAUSTED") ||
    /\b429\b/.test(details) ||
    /quota exceeded/i.test(details)
  );
}

function isModelNotFoundError(details: string): boolean {
  return details.includes("NOT_FOUND") || /\b404\b/.test(details);
}

function markModelCooldown(model: string, details: string): void {
  const now = Date.now();
  if (isModelNotFoundError(details)) {
    modelCooldownUntilMs.set(model, now + 30 * 60 * 1000);
    return;
  }
  const retrySecMatch = details.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  const retryDelaySec = retrySecMatch ? Number(retrySecMatch[1]) : 0;
  const isDailyLimit =
    /PerDay|GenerateRequestsPerDay/i.test(details) || retryDelaySec >= 60;
  const cooldownMs = isDailyLimit
    ? Math.min(Math.max(retryDelaySec * 1000, 5 * 60 * 1000), 15 * 60 * 1000)
    : 60 * 1000;
  modelCooldownUntilMs.set(model, now + cooldownMs);
}

function getLiveModelName(): string {
  if (isVertexAIEnabled()) {
    return (
      process.env.VERTEX_LIVE_MODEL?.trim() ||
      "gemini-live-2.5-flash-native-audio"
    );
  }
  return "gemini-4-live";
}

function buildStandardGenAIClient(): GoogleGenAI {
  const vertex = getVertexConfig();
  if (vertex.enabled) {
    return new GoogleGenAI({
      vertexai: true,
      project: vertex.project,
      location: vertex.location,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function buildLiveGenAIClient(): GoogleGenAI {
  const vertex = getVertexConfig();
  if (vertex.enabled) {
    return new GoogleGenAI({
      vertexai: true,
      project: vertex.project,
      location: vertex.liveLocation,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

const aiClient: GoogleGenAI | null = isGeminiConfigured()
  ? buildStandardGenAIClient()
  : null;
const liveAiClient: GoogleGenAI | null = isGeminiConfigured()
  ? buildLiveGenAIClient()
  : null;

function createStandardGenAIClient(): GoogleGenAI {
  return aiClient ?? buildStandardGenAIClient();
}

function createLiveGenAIClient(): GoogleGenAI {
  return liveAiClient ?? buildLiveGenAIClient();
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function extractErrorDetails(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    const nestedError =
      obj.error && typeof obj.error === "object"
        ? (obj.error as Record<string, unknown>)
        : null;

    const directMessage =
      typeof obj.message === "string" && obj.message.trim()
        ? obj.message
        : nestedError &&
            typeof nestedError.message === "string" &&
            nestedError.message.trim()
          ? nestedError.message
          : typeof obj.reason === "string" && obj.reason.trim()
            ? obj.reason
            : null;

    const snapshot: Record<string, unknown> = {};
    for (const key of [
      "type",
      "name",
      "message",
      "code",
      "reason",
      "wasClean",
      "status",
      "statusCode",
    ]) {
      if (key in obj && obj[key] !== undefined && obj[key] !== "") {
        snapshot[key] = obj[key];
      }
    }
    if ("error" in obj && obj.error !== undefined) {
      snapshot.error =
        obj.error instanceof Error
          ? { name: obj.error.name, message: obj.error.message }
          : obj.error;
    }
    const ignoredKeys = new Set([
      "target",
      "currentTarget",
      "srcElement",
      "path",
      "view",
    ]);
    for (const key of Object.keys(obj)) {
      if (
        !(key in snapshot) &&
        !ignoredKeys.has(key) &&
        typeof obj[key] !== "function"
      ) {
        snapshot[key] = obj[key];
      }
    }

    let json = "";
    try {
      json = JSON.stringify(snapshot);
    } catch {
      json = "";
    }

    if (directMessage && json && json !== "{}") {
      return `${directMessage} (${json})`;
    }
    if (directMessage) {
      return directMessage;
    }
    if (json && json !== "{}") {
      return json;
    }
    try {
      const ownPropsJson = JSON.stringify(err, Object.getOwnPropertyNames(err));
      if (ownPropsJson && ownPropsJson !== "{}") {
        return ownPropsJson;
      }
    } catch {
      // Ignore JSON serialization failures.
    }
    return "Unknown error object";
  }
  return String(err);
}

function formatGeminiError(err: unknown): string {
  const details = extractErrorDetails(err);
  if (
    details.includes("API_KEY_INVALID") ||
    details.includes("PERMISSION_DENIED") ||
    details.includes("401") ||
    details.includes("403")
  ) {
    if (isVertexAIEnabled()) {
      const { project, location } = getVertexConfig();
      return `Vertex AI permission error (${project}/${location}): ${details}. Verify the Cloud Run service account (addressshield-backend) has roles/aiplatform.user.`;
    }
    return `Gemini API authentication failed: ${details}. Please verify GEMINI_API_KEY in Settings > Secrets.`;
  }
  if (isQuotaExhaustedError(details)) {
    const retryHuman = details.match(/retry in\s+([0-9hms.]+)/i)?.[1];
    const retryHint = retryHuman
      ? ` Retry in ${retryHuman.replace(/\.\d+s$/, "s")}.`
      : "";
    return `Gemini API rate limit or daily quota reached.${retryHint} Wait briefly or select a billing-enabled API key in Settings > Secrets.`;
  }
  if (details.includes("NOT_FOUND") || details.includes("404")) {
    return `Gemini model error: ${details}`;
  }
  return details || "Unable to connect to the Gemini Live voice session.";
}

async function generateWithRetry(
  ai: GoogleGenAI,
  buildParams: (model: string) => Parameters<typeof ai.models.generateContent>[0]
) {
  const configured = getTextModelAttempts();
  const now = Date.now();
  const ready = configured.filter(
    (a) => (modelCooldownUntilMs.get(a.model) ?? 0) <= now
  );
  const attempts =
    ready.length > 0
      ? ready
      : [
          ...configured.sort(
            (a, b) =>
              (modelCooldownUntilMs.get(a.model) ?? 0) -
              (modelCooldownUntilMs.get(b.model) ?? 0)
          ),
        ].slice(0, 1);

  let lastErr: unknown = null;

  for (let i = 0; i < attempts.length; i++) {
    const { model, timeoutMs, backoffMs } = attempts[i];
    const maxTriesForModel = 2;
    for (let tryIdx = 0; tryIdx < maxTriesForModel; tryIdx++) {
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        const attemptPromise = ai.models.generateContent(buildParams(model));
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error(`TIMEOUT_${timeoutMs}MS`)),
            timeoutMs
          );
        });
        const result = await Promise.race([attemptPromise, timeoutPromise]);
        modelCooldownUntilMs.delete(model);
        return { response: result, modelUsed: model };
      } catch (attemptErr) {
        lastErr = attemptErr;
        const details = extractErrorDetails(attemptErr);

        if (isQuotaExhaustedError(details) || isModelNotFoundError(details)) {
          // Never hammer an exhausted or missing model twice; move immediately to fallback.
          markModelCooldown(model, details);
          break;
        }

        const isTransientServer =
          details.includes("503") ||
          details.includes("UNAVAILABLE") ||
          details.includes("TIMEOUT_");
        if (!isTransientServer) {
          throw attemptErr;
        }
        if (tryIdx === 0 && backoffMs > 0) {
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        break;
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    }
  }
  throw lastErr ?? new Error("Gemini request failed.");
}

function parseLateNightSignal(timeStr: string): boolean {
  const m = timeStr.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!m) return false;
  let hour = Number(m[1]);
  const meridiem = m[3]?.toLowerCase();
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return hour >= 22 || hour < 6;
}

function evaluateDeterministicContext(params: {
  order: OrderPayload;
  residentProfile: ResidentProfilePayload;
  policies: Array<{ rule: string }>;
  blockedSenders: string[];
  addressLock: { locked?: boolean; reason?: string | null };
  recentOrders: OrderPayload[];
  governance: GovernancePayload;
}) {
  const {
    order,
    residentProfile,
    policies,
    blockedSenders,
    addressLock,
    recentOrders,
    governance,
  } = params;
  const senderNorm = String(order.sender ?? "").trim().toLowerCase();
  const isTrustedSender = (residentProfile.trustedSenders ?? []).some((ts) => {
    const tNorm = ts.trim().toLowerCase();
    return (
      tNorm.length > 0 &&
      (tNorm === senderNorm ||
        tNorm.includes(senderNorm) ||
        senderNorm.includes(tNorm))
    );
  });
  const isTrustedStore = (residentProfile.trustedStores ?? []).some((st) => {
    const stNorm = st.trim().toLowerCase();
    return (
      stNorm.length > 0 &&
      String(order.store ?? "").toLowerCase().includes(stNorm)
    );
  });
  const isBlockedSender = blockedSenders.some(
    (bs) => bs.trim().toLowerCase() === senderNorm
  );
  const isCod = String(order.paymentType ?? "").toUpperCase() === "COD";
  const isLateNight = parseLateNightSignal(String(order.time ?? ""));
  const hasCodRejectPolicy =
    isCod &&
    policies.some(
      (p) => /cod/i.test(p.rule) && /reject|block|deny/i.test(p.rule)
    );
  const recentSamePlatform = recentOrders.filter(
    (o) => o.platform === order.platform
  ).length;
  const unknownAutoReject =
    !isTrustedSender && residentProfile.rules?.unknownSenders === "auto-reject";

  const riskSignals: string[] = [];
  if (addressLock.locked) riskSignals.push("Address lock active");
  if (isBlockedSender) riskSignals.push("Sender on blocked list");
  if (!isTrustedSender) riskSignals.push("Unknown sender");
  if (!isTrustedStore) riskSignals.push("Unverified merchant store");
  if (isCod) riskSignals.push(`COD ₹${order.amount}`);
  if (isLateNight && (residentProfile.rules?.lateNightAlwaysCall ?? true)) {
    riskSignals.push("Late-night arrival");
  }
  if (recentSamePlatform >= 2) {
    riskSignals.push(`${recentSamePlatform} recent ${order.platform} orders`);
  }
  if (hasCodRejectPolicy) riskSignals.push("Active COD reject policy");

  let riskLevel: "Low" | "Medium" | "High" = "Low";
  if (
    addressLock.locked ||
    isBlockedSender ||
    hasCodRejectPolicy ||
    (!isTrustedSender && isCod) ||
    isLateNight
  ) {
    riskLevel = "High";
  } else if (!isTrustedSender || order.amount >= 1500) {
    riskLevel = "Medium";
  }

  const reason =
    riskSignals.length > 0
      ? `${riskSignals.slice(0, 3).join(", ")} flagged for doorstep screening.`
      : "Trusted sender/store profile matched.";

  return {
    isTrustedSender,
    isTrustedStore,
    isBlockedSender,
    isCod,
    isLateNight,
    hasCodRejectPolicy,
    unknownAutoReject,
    voiceScreeningEnabled:
      governance.consentPreferences?.voiceScreeningEnabled ?? true,
    requireHumanApprovalForReject:
      governance.consentPreferences?.requireHumanApprovalForReject ?? true,
    riskLevel,
    riskSignals,
    reason,
  };
}

async function runAgentOrchestrator(params: {
  ai: GoogleGenAI;
  order: OrderPayload;
  residentProfile: ResidentProfilePayload;
  policies: Array<{ rule: string }>;
  blockedSenders: string[];
  addressLock: { locked?: boolean; hours?: number | null; reason?: string | null };
  recentOrders: OrderPayload[];
  governance: GovernancePayload;
  explicitConfirmation?: ExplicitConfirmationPayload;
}) {
  const startedAt = Date.now();
  const piiMasked = Boolean(
    params.governance.consentPreferences?.piiMaskingEnabled ?? true
  );
  const role = params.governance.role ?? "owner";
  const steps: AgentStepLog[] = [];
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let lastModelUsed = getTextModelAttempts()[0].model;

  if (role === "auditor") {
    return {
      ok: false,
      halted: true,
      requiresExplicitConfirmation: false,
      simulated: true,
      platformConfirmed: false,
      notice:
        "Auditor role is read-only. Switch to Owner or Guardian role to execute agent actions.",
      finalDecision: "hold" as const,
      orderStatus: "Held, waiting for resident",
      platformStatus: "held" as const,
      confirmationState: "awaiting_confirmation" as const,
      riskLevel: (params.order.riskLevel as "Low" | "Medium" | "High") ?? "High",
      riskReason: "Read-only Auditor mode active; action held.",
      recommendedAction: "Switch to Owner or Guardian role to approve or reject.",
      steps: [
        {
          orderId: params.order.id,
          toolName: "governance_rbac_check",
          stepPhase: "RBAC Gate",
          status: "blocked" as const,
          inputSummary: `role=${role}, order=${params.order.id}`,
          outputSummary: "Auditor role cannot trigger state-changing delivery tools.",
          modelName: "governance-policy-engine",
          promptTokens: 0,
          outputTokens: 0,
          latencyMs: Date.now() - startedAt,
          piiMasked,
          simulatedPlatform: true,
        },
      ],
      usage: {
        modelName: "governance-policy-engine",
        promptTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - startedAt,
        estimatedCostUsd: 0,
      },
    };
  }

  // Emergency Stop kill switch check
  if (params.governance.emergencyStop) {
    const latency = Math.max(1, Date.now() - startedAt);
    steps.push({
      orderId: params.order.id,
      toolName: "emergency_stop_guard",
      stepPhase: "Kill Switch",
      status: "blocked",
      inputSummary: maskPiiServer(
        `order=${params.order.id}, platform=${params.order.platform}, sender=${params.order.sender}`,
        piiMasked
      ),
      outputSummary:
        "Emergency Stop active: autonomous Gemini tool execution and partner webhooks paused. Delivery held for manual review.",
      modelName: "governance-kill-switch",
      promptTokens: 0,
      outputTokens: 0,
      latencyMs: latency,
      piiMasked,
      simulatedPlatform: true,
    });

    return {
      ok: true,
      halted: true,
      requiresExplicitConfirmation: true,
      simulated: true,
      platformConfirmed: false,
      notice:
        "Emergency Stop is active. Autonomous calls and simulated partner webhooks are paused.",
      finalDecision: "hold" as const,
      orderStatus: "Held, waiting for resident",
      platformStatus: "held" as const,
      confirmationState: "awaiting_confirmation" as const,
      riskLevel: "High" as const,
      riskReason: "Emergency Stop active — held for manual owner verification.",
      recommendedAction: "Disable Emergency Stop or review manually in Governance.",
      steps,
      usage: {
        modelName: "governance-kill-switch",
        promptTokens: 0,
        outputTokens: 0,
        latencyMs: latency,
        estimatedCostUsd: 0,
      },
    };
  }

  const contextEval = evaluateDeterministicContext({
    order: params.order,
    residentProfile: params.residentProfile,
    policies: params.policies,
    blockedSenders: params.blockedSenders,
    addressLock: params.addressLock,
    recentOrders: params.recentOrders,
    governance: params.governance,
  });

  let finalDecision: "proceed" | "hold" | "block" = "hold";
  let orderStatus = "Held, waiting for resident";
  let platformStatus: "held" | "released" | "cancelled" = "held";
  let confirmationState: "not_required" | "awaiting_confirmation" | "confirmed" =
    "awaiting_confirmation";
  let requiresExplicitConfirmation = true;
  let riskLevel = contextEval.riskLevel;
  let riskReason = contextEval.reason;
  let recommendedAction = "Contact resident for voice confirmation.";
  let contactTriggered = false;

  const isConfirmFlow = Boolean(params.explicitConfirmation?.confirmed);
  const systemPrompt = `You are Kaapaan AI's Autonomous Doorstep Protection Agent running Gemini function calling.
Rules:
1. Minimize turns by batching tool calls in parallel:
   - Turn 1: Call getDeliveryDetails, checkProtectionStatus, and assessDeliveryRisk together in the same turn.
   - Turn 2: Call the decision tool together with recordIncident in the same turn.
2. When EXPLICIT_CONFIRMATION is false:
   - If the delivery is trusted & low risk with no policy blocks, call approveDelivery and recordIncident.
   - If the delivery is suspicious, COD from an unknown sender, or medium/high risk, call contactRecipient and recordIncident. Do NOT call rejectDelivery without explicit resident confirmation (unless address is locked or sender is on blocked list, in which case block/hold cleanly).
3. When EXPLICIT_CONFIRMATION is true:
   - If confirmed decision is "approve", call approveDelivery and recordIncident.
   - If confirmed decision is "reject", call rejectDelivery and recordIncident.
4. Never claim that a live corporate delivery partner API (Amazon/Flipkart/Zomato/Swiggy) confirmed an action; all adapters in this prototype are simulated.
5. Do not emit unnecessary extra turns once the decision tool and recordIncident have been called.`;

  const userTaskPrompt = `Process delivery event ${params.order.id}:
Platform=${params.order.platform} (providerMode=${params.order.providerMode ?? "simulated"}), Store=${params.order.store}, Sender=${params.order.sender}, Amount=₹${params.order.amount}, Payment=${params.order.paymentType}, Time=${params.order.time}.
EXPLICIT_CONFIRMATION=${JSON.stringify(params.explicitConfirmation ?? { confirmed: false })}
VoiceScreeningEnabled=${contextEval.voiceScreeningEnabled}
AddressLocked=${Boolean(params.addressLock.locked)}
BlockedSenderMatch=${contextEval.isBlockedSender}`;

  const contents: Content[] = [
    { role: "user", parts: [{ text: userTaskPrompt }] },
  ];
  const executedTools = new Set<string>();

  const executeSingleTool = (
    name: string,
    args: Record<string, unknown>,
    modelName: string,
    turnPromptTokens: number,
    turnOutputTokens: number,
    turnLatencyMs: number
  ): Record<string, unknown> => {
    executedTools.add(name);
    const orderId = String(args.orderId ?? params.order.id);
    let result: Record<string, unknown> = { ok: true };
    let status: AgentStepLog["status"] = "success";
    let stepPhase = "Execution";
    let outSummary = "";

    switch (name) {
      case "getDeliveryDetails": {
        stepPhase = "1 · Inspect Order";
        result = {
          ok: true,
          orderId: params.order.id,
          platform: params.order.platform,
          providerMode: "simulated",
          store: params.order.store,
          sender: params.order.sender,
          item: params.order.item,
          amount: params.order.amount,
          paymentType: params.order.paymentType,
          time: params.order.time,
        };
        outSummary = `${params.order.platform} ${params.order.paymentType} ₹${params.order.amount} from ${params.order.store}`;
        break;
      }
      case "checkProtectionStatus": {
        stepPhase = "2 · Protection Rules";
        result = {
          ok: true,
          addressLocked: Boolean(params.addressLock.locked),
          isTrustedSender: contextEval.isTrustedSender,
          isTrustedStore: contextEval.isTrustedStore,
          isBlockedSender: contextEval.isBlockedSender,
          hasCodRejectPolicy: contextEval.hasCodRejectPolicy,
          voiceScreeningEnabled: contextEval.voiceScreeningEnabled,
          requireHumanApprovalForReject:
            contextEval.requireHumanApprovalForReject,
          activePolicyCount: params.policies.length,
        };
        outSummary = `TrustedSender=${contextEval.isTrustedSender}, Blocked=${contextEval.isBlockedSender}, AddressLocked=${Boolean(params.addressLock.locked)}, VoiceConsent=${contextEval.voiceScreeningEnabled}`;
        break;
      }
      case "assessDeliveryRisk": {
        stepPhase = "3 · Risk Scoring";
        result = {
          ok: true,
          riskLevel: contextEval.riskLevel,
          signals: contextEval.riskSignals,
          reason: contextEval.reason,
        };
        outSummary = `Risk=${contextEval.riskLevel} (${contextEval.reason})`;
        break;
      }
      case "contactRecipient": {
        stepPhase = "4 · Contact Resident";
        contactTriggered = true;
        finalDecision = "hold";
        orderStatus = "Held, waiting for resident";
        platformStatus = "held";
        confirmationState = "awaiting_confirmation";
        requiresExplicitConfirmation = true;
        recommendedAction = contextEval.voiceScreeningEnabled
          ? "Live Gemini voice screening call queued; awaiting resident confirmation."
          : "Voice screening disabled by consent settings; awaiting manual confirmation in Governance queue.";
        result = {
          ok: true,
          channel: contextEval.voiceScreeningEnabled ? "voice" : "human_review",
          status: "awaiting_confirmation",
          simulatedPartnerNotice:
            "Order placed on simulated hold until resident confirms.",
        };
        outSummary = recommendedAction;
        break;
      }
      case "approveDelivery": {
        stepPhase = "5 · Decision (Approve)";
        const reasonText = String(args.reason ?? "Approved after verification");
        finalDecision = "proceed";
        orderStatus = isConfirmFlow ? "Approved" : "Verified";
        platformStatus = "released";
        confirmationState = isConfirmFlow ? "confirmed" : "not_required";
        requiresExplicitConfirmation = false;
        recommendedAction =
          "Marked released in simulated partner webhook (no live merchant API called).";
        result = {
          ok: true,
          decision: "approve",
          simulated: true,
          platformConfirmed: false,
          platformStatus: "released",
          notice:
            "Simulated partner webhook notified to release delivery; no live merchant API confirmed.",
          reason: reasonText,
        };
        outSummary = `Approved (${reasonText}) [simulated webhook: released]`;
        break;
      }
      case "rejectDelivery": {
        stepPhase = "5 · Confirmation Gate";
        const confirmedReject =
          params.explicitConfirmation?.confirmed === true &&
          params.explicitConfirmation?.decision === "reject";
        const policyAutoBlock =
          Boolean(params.addressLock.locked) || contextEval.isBlockedSender;

        if (!confirmedReject && !policyAutoBlock) {
          status = "awaiting_confirmation";
          finalDecision = "hold";
          orderStatus = "Held, waiting for resident";
          platformStatus = "held";
          confirmationState = "awaiting_confirmation";
          requiresExplicitConfirmation = true;
          recommendedAction =
            "Blocked autonomous rejection: explicit resident confirmation required first.";
          result = {
            ok: false,
            blockedByConfirmationGate: true,
            requiresExplicitConfirmation: true,
            message:
              "Explicit recipient confirmation is required before rejecting a delivery. Call contactRecipient and hold order.",
          };
          outSummary =
            "Confirmation Gate blocked unconfirmed rejectDelivery(); awaiting explicit resident confirmation.";
        } else {
          finalDecision = "block";
          orderStatus = contextEval.isBlockedSender
            ? "Sender Blocked"
            : "Rejected";
          platformStatus = "cancelled";
          confirmationState = confirmedReject ? "confirmed" : "not_required";
          requiresExplicitConfirmation = false;
          recommendedAction =
            "Rejection logged & dispatched to simulated platform webhook (no real platform API confirmed).";
          result = {
            ok: true,
            decision: "reject",
            explicitConfirmation: confirmedReject,
            simulated: true,
            platformConfirmed: false,
            platformStatus: "cancelled",
            notice:
              "Recorded locally and dispatched to simulated partner webhook; no live partner API confirmed.",
          };
          outSummary = `Rejected (${confirmedReject ? "explicitly confirmed" : "pre-authorized block rule"}) [simulated webhook: cancelled]`;
        }
        break;
      }
      case "recordIncident": {
        stepPhase = "6 · Audit Incident";
        const actionText = String(args.action ?? "Delivery Screened");
        const reasonText = String(args.reason ?? riskReason);
        result = {
          ok: true,
          recorded: true,
          action: actionText,
          reason: reasonText,
        };
        outSummary = `Incident queued: ${actionText} — ${reasonText}`;
        break;
      }
      default: {
        status = "error";
        result = { ok: false, error: `Unknown tool ${name}` };
        outSummary = `Unknown tool ${name}`;
      }
    }

    steps.push({
      orderId,
      toolName: name,
      stepPhase,
      status,
      inputSummary: maskPiiServer(JSON.stringify(args), piiMasked),
      outputSummary: maskPiiServer(outSummary, piiMasked),
      modelName,
      promptTokens: turnPromptTokens,
      outputTokens: turnOutputTokens,
      latencyMs: turnLatencyMs,
      piiMasked,
      simulatedPlatform: true,
    });

    return result;
  };

  try {
    for (let turn = 0; turn < 3; turn++) {
      const turnStart = Date.now();
      const { response, modelUsed } = await generateWithRetry(
        params.ai,
        (model) => ({
          model,
          contents,
          config: {
            systemInstruction: systemPrompt,
            tools: [{ functionDeclarations: AGENT_TOOLS }],
            ...getThinkingConfigForModel(model),
          },
        })
      );

      lastModelUsed = modelUsed;
      const turnLatency = Math.max(1, Date.now() - turnStart);
      const usageMeta = response.usageMetadata;
      const turnPromptTokens = usageMeta?.promptTokenCount ?? 0;
      const turnOutputTokens = usageMeta?.candidatesTokenCount ?? 0;
      totalPromptTokens += turnPromptTokens;
      totalOutputTokens += turnOutputTokens;

      const candidateContent = response.candidates?.[0]?.content;
      const calls = response.functionCalls ?? [];

      if (calls.length === 0) {
        if (response.text && response.text.trim()) {
          recommendedAction = maskPiiServer(
            response.text.trim().slice(0, 260),
            piiMasked
          );
        }
        break;
      }

      if (candidateContent) {
        contents.push(candidateContent);
      }

      const responseParts: Part[] = calls.map((call, idx) => {
        const resObj = executeSingleTool(
          call.name ?? "unknown",
          (call.args ?? {}) as Record<string, unknown>,
          modelUsed,
          idx === 0 ? turnPromptTokens : 0,
          idx === 0 ? turnOutputTokens : 0,
          idx === 0 ? turnLatency : 0
        );
        return {
          functionResponse: {
            name: call.name ?? "unknown",
            response: resObj,
          },
        };
      });

      const hasTerminalAction =
        executedTools.has("approveDelivery") ||
        executedTools.has("rejectDelivery") ||
        executedTools.has("contactRecipient");
      if (hasTerminalAction && executedTools.has("recordIncident")) {
        break;
      }

      contents.push({ role: "user", parts: responseParts });
    }
  } catch (err) {
    // Graceful deterministic fallback only if Gemini API fails transiently, preserving audit trail
    const errMsg = extractErrorDetails(err);
    const fallbackStart = Date.now();
    if (!executedTools.has("getDeliveryDetails")) {
      executeSingleTool(
        "getDeliveryDetails",
        { orderId: params.order.id },
        "deterministic-fallback",
        0,
        0,
        1
      );
    }
    if (!executedTools.has("checkProtectionStatus")) {
      executeSingleTool(
        "checkProtectionStatus",
        { orderId: params.order.id },
        "deterministic-fallback",
        0,
        0,
        1
      );
    }
    if (!executedTools.has("assessDeliveryRisk")) {
      executeSingleTool(
        "assessDeliveryRisk",
        { orderId: params.order.id },
        "deterministic-fallback",
        0,
        0,
        1
      );
    }
    if (params.explicitConfirmation?.confirmed) {
      const targetTool =
        params.explicitConfirmation.decision === "approve"
          ? "approveDelivery"
          : "rejectDelivery";
      if (!executedTools.has(targetTool)) {
        executeSingleTool(
          targetTool,
          {
            orderId: params.order.id,
            reason:
              params.explicitConfirmation.note ??
              `Explicit ${params.explicitConfirmation.decision} confirmation`,
          },
          "deterministic-fallback",
          0,
          0,
          1
        );
      }
    } else if (
      params.addressLock.locked ||
      contextEval.isBlockedSender ||
      contextEval.hasCodRejectPolicy ||
      contextEval.unknownAutoReject
    ) {
      finalDecision = "block";
      orderStatus = contextEval.isBlockedSender ? "Sender Blocked" : "Rejected";
      platformStatus = "cancelled";
      confirmationState = "not_required";
      requiresExplicitConfirmation = false;
    } else if (!contextEval.isTrustedSender || contextEval.isCod) {
      if (!executedTools.has("contactRecipient")) {
        executeSingleTool(
          "contactRecipient",
          { orderId: params.order.id, reason: contextEval.reason },
          "deterministic-fallback",
          0,
          0,
          1
        );
      }
    } else if (!executedTools.has("approveDelivery")) {
      executeSingleTool(
        "approveDelivery",
        { orderId: params.order.id, reason: "Trusted delivery verified" },
        "deterministic-fallback",
        0,
        0,
        1
      );
    }

    steps.push({
      orderId: params.order.id,
      toolName: "agent_fallback_notice",
      stepPhase: "Resilience",
      status: "error",
      inputSummary: "Gemini multi-turn call interrupted",
      outputSummary: maskPiiServer(errMsg.slice(0, 300), piiMasked),
      modelName: lastModelUsed,
      promptTokens: 0,
      outputTokens: 0,
      latencyMs: Date.now() - fallbackStart,
      piiMasked,
      simulatedPlatform: true,
    });
  }

  // Enforce deterministic safety invariants regardless of LLM tool ordering
  if (params.explicitConfirmation?.confirmed) {
    if (params.explicitConfirmation.decision === "approve") {
      finalDecision = "proceed";
      orderStatus = "Approved";
      platformStatus = "released";
      confirmationState = "confirmed";
      requiresExplicitConfirmation = false;
    } else {
      finalDecision = "block";
      orderStatus = "Rejected";
      platformStatus = "cancelled";
      confirmationState = "confirmed";
      requiresExplicitConfirmation = false;
    }
  } else if (
    params.addressLock.locked ||
    contextEval.isBlockedSender ||
    contextEval.hasCodRejectPolicy ||
    contextEval.unknownAutoReject
  ) {
    finalDecision = "block";
    orderStatus = contextEval.isBlockedSender ? "Sender Blocked" : "Rejected";
    platformStatus = "cancelled";
    confirmationState = "not_required";
    requiresExplicitConfirmation = false;
    riskLevel = "High";
    if (params.addressLock.locked) {
      riskReason = `Address locked (${params.addressLock.reason ?? "emergency lockdown"}); delivery blocked.`;
    } else if (contextEval.isBlockedSender) {
      riskReason = `Sender ${params.order.sender} is on your blocked senders list.`;
    } else if (contextEval.hasCodRejectPolicy) {
      riskReason = "Blocked by active voice policy rejecting COD orders.";
    } else {
      riskReason = "Unknown sender blocked automatically per setup rule.";
    }
  } else if (!contextEval.isTrustedSender || contextEval.isCod) {
    // Explicitly enforce recipient confirmation gate before any rejection
    finalDecision = "hold";
    orderStatus = "Held, waiting for resident";
    platformStatus = "held";
    confirmationState = "awaiting_confirmation";
    requiresExplicitConfirmation = true;
    if (!contactTriggered) {
      executeSingleTool(
        "contactRecipient",
        { orderId: params.order.id, reason: contextEval.reason },
        lastModelUsed,
        0,
        0,
        1
      );
    }
  }

  const totalLatencyMs = Math.max(1, Date.now() - startedAt);
  const estimatedCostUsd = estimateTokenCostUsd(
    totalPromptTokens,
    totalOutputTokens
  );

  return {
    ok: true,
    halted: false,
    requiresExplicitConfirmation,
    simulated: true,
    platformConfirmed: false,
    notice:
      finalDecision === "hold"
        ? "Held in simulated partner adapter until resident explicitly confirms via voice or Governance."
        : "Decision recorded in Kaapaan AI and dispatched to simulated partner webhook. No live delivery partner API confirmed.",
    finalDecision,
    orderStatus,
    platformStatus,
    confirmationState,
    riskLevel,
    riskReason,
    recommendedAction,
    steps,
    usage: {
      modelName: lastModelUsed,
      promptTokens: totalPromptTokens,
      outputTokens: totalOutputTokens,
      latencyMs: totalLatencyMs,
      estimatedCostUsd,
    },
  };
}

function initFirebaseAdmin(): {
  adminApp: App;
  previewAuthApp: App | null;
  adminDb: Firestore | null;
} {
  const adminApp =
    getApps().find((a) => a.name === "[DEFAULT]") ??
    initializeApp({ projectId: FIREBASE_ADMIN_PROJECT_ID });

  let previewAuthApp: App | null = null;
  let appletProjectId = process.env.VITE_FIREBASE_PROJECT_ID?.trim() || "";
  let appletDbId = process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID?.trim() || "";

  try {
    const cfgPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      const cfgProject = cfg.projectId?.trim() || "";
      const cfgDbId = cfg.firestoreDatabaseId?.trim() || "";
      if (
        !appletProjectId &&
        cfgProject &&
        cfgProject !== "remixed-project-id"
      ) {
        appletProjectId = cfgProject;
      }
      if (
        !appletDbId &&
        cfgDbId &&
        cfgDbId !== "remixed-firestore-database-id"
      ) {
        appletDbId = cfgDbId;
      }
    }
  } catch {
    // Ignore missing or unreadable applet config.
  }

  if (appletProjectId && appletProjectId !== FIREBASE_ADMIN_PROJECT_ID) {
    try {
      previewAuthApp =
        getApps().find((a) => a.name === "aistudio-preview") ??
        initializeApp({ projectId: appletProjectId }, "aistudio-preview");
    } catch {
      previewAuthApp = null;
    }
  }

  let adminDb: Firestore | null = null;
  try {
    const dbTargetApp = previewAuthApp ?? adminApp;
    adminDb =
      appletDbId && appletDbId !== "(default)"
        ? getFirestore(dbTargetApp, appletDbId)
        : getFirestore(dbTargetApp);
  } catch (err) {
    console.warn(
      "Firebase Admin Firestore unavailable (writes skipped):",
      extractErrorDetails(err)
    );
    adminDb = null;
  }

  return { adminApp, previewAuthApp, adminDb };
}

const {
  adminApp: firebaseAdminApp,
  previewAuthApp: firebasePreviewAuthApp,
  adminDb: firebaseAdminDb,
} = initFirebaseAdmin();

const serverUsageMetricsByUser = new Map<string, UsageMetricDto[]>();
const serverIncidentsByUser = new Map<string, IncidentDto[]>();
const serverAgentLogsByUser = new Map<string, AgentLogDto[]>();

function recordServerUsageMetric(userId: string, metric: UsageMetricDto): void {
  const existing = serverUsageMetricsByUser.get(userId) ?? [];
  const next = [
    metric,
    ...existing.filter((item) => item.id !== metric.id),
  ].slice(0, 100);
  serverUsageMetricsByUser.set(userId, next);
}

function recordServerIncidentCache(userId: string, incident: IncidentDto): void {
  const existing = serverIncidentsByUser.get(userId) ?? [];
  const next = [
    incident,
    ...existing.filter((item) => item.id !== incident.id),
  ].slice(0, 150);
  serverIncidentsByUser.set(userId, next);
}

function recordServerAgentLogCache(userId: string, log: AgentLogDto): void {
  const existing = serverAgentLogsByUser.get(userId) ?? [];
  const next = [
    log,
    ...existing.filter((item) => item.id !== log.id),
  ].slice(0, 200);
  serverAgentLogsByUser.set(userId, next);
}

function formatCurrentTimeLabel(): string {
  return new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken> {
  try {
    return await getAuth(firebaseAdminApp).verifyIdToken(token);
  } catch (primaryErr) {
    if (firebasePreviewAuthApp) {
      return await getAuth(firebasePreviewAuthApp).verifyIdToken(token);
    }
    throw primaryErr;
  }
}

interface AuthenticatedRequest extends express.Request {
  firebaseUser?: {
    uid: string;
    email: string | null;
  };
}

async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  const match =
    typeof authHeader === "string"
      ? authHeader.match(/^Bearer\s+(.+)$/i)
      : null;
  const token = match?.[1]?.trim();

  if (!token) {
    res.status(401).json({
      error: "Unauthorized: Missing Authorization: Bearer <token> header.",
    });
    return;
  }

  try {
    const decoded = await verifyFirebaseIdToken(token);
    req.firebaseUser = {
      uid: decoded.uid,
      email: decoded.email ?? null,
    };
    next();
  } catch (err) {
    console.warn("Firebase ID token verification failed:", extractErrorDetails(err));
    res.status(401).json({
      error: "Unauthorized: Invalid or expired Firebase authentication token.",
    });
  }
}

async function commitAdminWriteSafely(
  label: string,
  operation: (db: Firestore) => Promise<void>
): Promise<void> {
  if (!firebaseAdminDb) {
    console.warn(`Firestore Admin SDK unavailable; skipping ${label}.`);
    return;
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation(firebaseAdminDb),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`ADMIN_WRITE_TIMEOUT (${label})`)),
          4000
        );
      }),
    ]);
  } catch (err) {
    console.warn(
      `Firestore Admin write warning (${label}); continuing without crash:`,
      extractErrorDetails(err)
    );
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

async function persistAgentWorkflowAudit(params: {
  userId: string;
  orderId: string;
  result: Awaited<ReturnType<typeof runAgentOrchestrator>>;
}): Promise<UsageMetricDto> {
  const { userId, orderId, result } = params;
  const nowMs = Date.now();
  const metricId = `agent_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const totalTokens =
    (result.usage.promptTokens ?? 0) + (result.usage.outputTokens ?? 0);
  const estimatedCostInr = usdToInr(result.usage.estimatedCostUsd);
  const durationSec = Number((result.usage.latencyMs / 1000).toFixed(2));

  const metricDto: UsageMetricDto = {
    id: metricId,
    type: "agent",
    category: "agent_workflow",
    modelName: result.usage.modelName,
    promptTokens: result.usage.promptTokens,
    outputTokens: result.usage.outputTokens,
    tokens: totalTokens,
    duration: durationSec,
    voiceInputSeconds: 0,
    voiceOutputSeconds: 0,
    bargeInCount: 0,
    backendOpsCount: result.steps.length + 1,
    latencyMs: result.usage.latencyMs,
    estimatedCostUsd: result.usage.estimatedCostUsd,
    estimatedCostInr,
    orderId,
    createdAtLabel: formatCurrentTimeLabel(),
    createdAtMs: nowMs,
  };
  recordServerUsageMetric(userId, metricDto);

  const timeLabel = formatCurrentTimeLabel();
  const cachedSteps = result.steps.map((step, idx) => {
    const logId = `log_${nowMs}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const dto: AgentLogDto = {
      id: logId,
      orderId: step.orderId || orderId,
      toolName: step.toolName,
      stepPhase: step.stepPhase,
      status: step.status,
      inputSummary: step.inputSummary,
      outputSummary: step.outputSummary,
      modelName: step.modelName,
      promptTokens: step.promptTokens,
      outputTokens: step.outputTokens,
      latencyMs: step.latencyMs,
      piiMasked: step.piiMasked,
      simulatedPlatform: step.simulatedPlatform,
      createdAtLabel: timeLabel,
      createdAtMs: nowMs + idx,
    };
    recordServerAgentLogCache(userId, dto);
    return { logId, step };
  });

  await commitAdminWriteSafely(`agentWorkflow:${orderId}`, async (db) => {
    const batch = db.batch();

    for (const { logId, step } of cachedSteps) {
      const logRef = db.collection("agentExecutionLogs").doc(logId);
      const stepTokens = (step.promptTokens ?? 0) + (step.outputTokens ?? 0);
      const stepCost = estimateTokenCostUsd(
        step.promptTokens ?? 0,
        step.outputTokens ?? 0
      );
      batch.set(logRef, {
        userId,
        orderId: step.orderId || orderId,
        toolName: step.toolName,
        stepPhase: step.stepPhase,
        status: step.status,
        inputSummary: step.inputSummary,
        outputSummary: step.outputSummary,
        modelName: step.modelName,
        model: step.modelName,
        promptTokens: step.promptTokens,
        outputTokens: step.outputTokens,
        tokens: stepTokens,
        latencyMs: step.latencyMs,
        latency: step.latencyMs,
        cost: stepCost,
        costInr: usdToInr(stepCost),
        piiMasked: step.piiMasked,
        simulatedPlatform: step.simulatedPlatform,
        timestamp: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    const metricRef = db.collection("usageMetrics").doc(metricId);
    batch.set(metricRef, {
      userId,
      orderId,
      type: "agent",
      category: "agent_workflow",
      modelName: result.usage.modelName,
      model: result.usage.modelName,
      promptTokens: result.usage.promptTokens,
      outputTokens: result.usage.outputTokens,
      tokens: totalTokens,
      voiceInputSeconds: 0,
      voiceOutputSeconds: 0,
      inputAudioSeconds: 0,
      outputAudioSeconds: 0,
      duration: durationSec,
      bargeInCount: 0,
      backendOpsCount: result.steps.length + 1,
      latencyMs: result.usage.latencyMs,
      latency: result.usage.latencyMs,
      estimatedCostUsd: result.usage.estimatedCostUsd,
      estimatedCostInr,
      costUsd: result.usage.estimatedCostUsd,
      costInr: estimatedCostInr,
      cost: result.usage.estimatedCostUsd,
      timestamp: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
    });

    await batch.commit();
  });

  return metricDto;
}

async function persistLiveCallUsageMetric(params: {
  userId: string;
  callId: string;
  orderId: string;
  modelName: string;
  startedAtMs: number;
  endedAtMs: number;
  durationSeconds: number;
  inputAudioSeconds: number;
  outputAudioSeconds: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  textInputTokens: number;
  textOutputTokens: number;
  bargeInCount: number;
  toolCallsCount: number;
}): Promise<UsageMetricDto> {
  const roundedInputSec = Number(params.inputAudioSeconds.toFixed(2));
  const roundedOutputSec = Number(params.outputAudioSeconds.toFixed(2));
  const resolvedTotalTokens =
    params.totalTokens > 0
      ? params.totalTokens
      : params.promptTokens + params.outputTokens;
  const estimatedCostUsd = estimateLiveCallCostUsd({
    inputAudioSeconds: roundedInputSec,
    outputAudioSeconds: roundedOutputSec,
    textInputTokens: params.textInputTokens,
    textOutputTokens: params.textOutputTokens,
    fallbackPromptTokens: params.promptTokens,
    fallbackOutputTokens: params.outputTokens,
  });
  const estimatedCostInr = usdToInr(estimatedCostUsd);

  const metricDto: UsageMetricDto = {
    id: params.callId,
    callId: params.callId,
    type: "voice",
    category: "voice_call",
    modelName: params.modelName,
    promptTokens: params.promptTokens,
    outputTokens: params.outputTokens,
    tokens: resolvedTotalTokens,
    duration: params.durationSeconds,
    voiceInputSeconds: roundedInputSec,
    voiceOutputSeconds: roundedOutputSec,
    bargeInCount: params.bargeInCount,
    backendOpsCount: 1 + params.toolCallsCount * 2,
    estimatedCostUsd,
    estimatedCostInr,
    orderId: params.orderId,
    createdAtLabel: formatCurrentTimeLabel(),
    createdAtMs: params.endedAtMs,
  };
  recordServerUsageMetric(params.userId, metricDto);

  await commitAdminWriteSafely(`voiceUsage:${params.callId}`, async (db) => {
    const metricRef = db.collection("usageMetrics").doc(params.callId);
    await metricRef.set({
      userId: params.userId,
      callId: params.callId,
      orderId: params.orderId,
      type: "voice",
      category: "voice_call",
      modelName: params.modelName,
      model: params.modelName,
      startedAt: new Date(params.startedAtMs).toISOString(),
      endedAt: new Date(params.endedAtMs).toISOString(),
      duration: params.durationSeconds,
      durationSeconds: params.durationSeconds,
      inputAudioSeconds: roundedInputSec,
      outputAudioSeconds: roundedOutputSec,
      voiceInputSeconds: roundedInputSec,
      voiceOutputSeconds: roundedOutputSec,
      promptTokens: params.promptTokens,
      outputTokens: params.outputTokens,
      tokens: resolvedTotalTokens,
      bargeInCount: params.bargeInCount,
      toolCallsCount: params.toolCallsCount,
      backendOpsCount: 1 + params.toolCallsCount * 2,
      estimatedCostUsd,
      estimatedCostInr,
      costUsd: estimatedCostUsd,
      costInr: estimatedCostInr,
      cost: estimatedCostUsd,
      timestamp: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
    });
  });

  return metricDto;
}

function formatVoiceToolAction(
  toolName: string,
  args: Record<string, unknown>
): string {
  switch (toolName) {
    case "approve_order":
      return "Approved via Voice";
    case "reject_order":
      return "Rejected via Voice";
    case "block_sender":
      return "Sender Blocked via Voice";
    case "set_policy":
      return "Policy Added via Voice";
    case "lock_address":
      return "Address Locked via Voice";
    case "alert_contact":
      return "Emergency Alert Sent via Voice";
    case "log_incident":
      return String(args.action ?? "Voice Incident Logged").slice(0, 100);
    case "end_call":
      return "Call Ended via Voice";
    default:
      return toolName.slice(0, 100);
  }
}

async function persistVoiceToolCall(params: {
  userId: string;
  toolName: string;
  args: Record<string, unknown>;
  initPayload: InitPayload;
}): Promise<void> {
  const { userId, toolName, args, initPayload } = params;
  const orderId = String(
    args.orderId ?? initPayload.focusedOrder?.id ?? "VoiceCall"
  ).slice(0, 80);
  const matchedOrder =
    initPayload.focusedOrder?.id === orderId
      ? initPayload.focusedOrder
      : (initPayload.orders ?? []).find((o) => o.id === orderId);
  const platform = String(matchedOrder?.platform ?? "System").slice(0, 40);
  const action = formatVoiceToolAction(toolName, args);
  const rawReason = String(
    args.reason ??
      args.message ??
      args.rule ??
      `Executed ${toolName} during live voice session`
  ).slice(0, 280);
  const reason = maskPiiServer(rawReason, true);
  const evidence = maskPiiServer(
    `channel=voice, tool=${toolName}${args.sender ? `, sender=${String(args.sender)}` : ""}`,
    true
  ).slice(0, 360);
  const modelName = getLiveModelName();
  const nowMs = Date.now();
  const incidentId = `inc_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const logId = `log_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const timeLabel = new Date(nowMs).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  recordServerIncidentCache(userId, {
    id: incidentId,
    time: timeLabel,
    orderId,
    platform,
    action,
    reason,
    evidence,
    createdAtMs: nowMs,
  });
  recordServerAgentLogCache(userId, {
    id: logId,
    orderId,
    toolName,
    stepPhase: "Live Voice · Tool Call",
    status: "success",
    inputSummary: maskPiiServer(JSON.stringify(args), true).slice(0, 400),
    outputSummary: maskPiiServer(`${action} — ${reason}`, true).slice(0, 400),
    modelName,
    promptTokens: 0,
    outputTokens: 0,
    latencyMs: 0,
    piiMasked: true,
    simulatedPlatform: true,
    createdAtLabel: timeLabel,
    createdAtMs: nowMs,
  });

  await commitAdminWriteSafely(`voiceTool:${toolName}:${orderId}`, async (db) => {
    const batch = db.batch();

    const incidentRef = db.collection("incidents").doc(incidentId);
    batch.set(incidentRef, {
      userId,
      orderId,
      platform,
      action,
      reason,
      evidence,
      channel: "voice",
      toolName,
      timeLabel,
      timestamp: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
    });

    const logRef = db.collection("agentExecutionLogs").doc(logId);
    batch.set(logRef, {
      userId,
      orderId,
      toolName,
      stepPhase: "Live Voice · Tool Call",
      status: "success",
      channel: "voice",
      inputSummary: maskPiiServer(JSON.stringify(args), true).slice(0, 400),
      outputSummary: maskPiiServer(`${action} — ${reason}`, true).slice(0, 400),
      modelName,
      model: modelName,
      promptTokens: 0,
      outputTokens: 0,
      tokens: 0,
      latencyMs: 0,
      latency: 0,
      cost: 0,
      piiMasked: true,
      simulatedPlatform: true,
      timestamp: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
    });

    await batch.commit();
  });
}

async function persistManualIncident(params: {
  userId: string;
  orderId: string;
  platform: string;
  action: string;
  reason: string;
  evidence?: string;
  complaintDraft?: string;
  piiMasked: boolean;
}): Promise<IncidentDto> {
  const nowMs = Date.now();
  const incidentId = `inc_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const timeLabel = new Date(nowMs).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const cleanOrderId = String(params.orderId || "System").trim().slice(0, 80) || "System";
  const cleanPlatform = String(params.platform || "System").trim().slice(0, 40) || "System";
  const cleanAction = String(params.action || "Incident Logged").trim().slice(0, 100) || "Incident Logged";
  const cleanReason = maskPiiServer(
    String(params.reason || "Recorded by guardian").trim().slice(0, 300),
    params.piiMasked
  );
  const cleanEvidence = maskPiiServer(
    String(params.evidence ?? "channel=dashboard").trim().slice(0, 360),
    params.piiMasked
  );
  const cleanComplaint = params.complaintDraft
    ? maskPiiServer(String(params.complaintDraft).trim().slice(0, 1500), params.piiMasked)
    : undefined;

  const dto: IncidentDto = {
    id: incidentId,
    time: timeLabel,
    orderId: cleanOrderId,
    platform: cleanPlatform,
    action: cleanAction,
    reason: cleanReason,
    evidence: cleanEvidence,
    ...(cleanComplaint ? { complaintDraft: cleanComplaint } : {}),
    createdAtMs: nowMs,
  };
  recordServerIncidentCache(params.userId, dto);

  await commitAdminWriteSafely(`incident:${incidentId}`, async (db) => {
    await db
      .collection("incidents")
      .doc(incidentId)
      .set({
        userId: params.userId,
        orderId: cleanOrderId,
        platform: cleanPlatform,
        action: cleanAction,
        reason: cleanReason,
        evidence: cleanEvidence,
        ...(cleanComplaint ? { complaintDraft: cleanComplaint } : {}),
        timeLabel,
        timestamp: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      });
  });

  return dto;
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  const server = http.createServer(app);

  app.get("/api/health", (_req, res) => {
    const vertex = getVertexConfig();
    res.json({
      ok: true,
      configured: isGeminiConfigured(),
      backendMode: vertex.enabled ? "vertex-ai" : "gemini-api",
      vertexProject: vertex.enabled ? vertex.project : null,
      vertexLocation: vertex.enabled ? vertex.location : null,
      vertexLiveLocation: vertex.enabled ? vertex.liveLocation : null,
    });
  });

  app.use("/api", requireFirebaseAuth);

  const riskCache = new Map<
    string,
    {
      expiresAt: number;
      assessments: Array<{ id: string; riskLevel: string; reason: string }>;
      usage: {
        modelName: string;
        promptTokens: number;
        outputTokens: number;
      };
    }
  >();

  app.post("/api/analyze-risk", async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(500).json({
        error: getMissingConfigError(),
      });
      return;
    }

    const orders = Array.isArray(req.body?.orders)
      ? (req.body.orders as OrderPayload[])
      : [];
    const residentProfile = (req.body?.residentProfile ??
      {}) as ResidentProfilePayload;
    const policies = Array.isArray(req.body?.policies)
      ? (req.body.policies as Array<{ rule: string }>)
      : [];
    const blockedSenders = Array.isArray(req.body?.blockedSenders)
      ? (req.body.blockedSenders as string[])
      : [];

    if (orders.length === 0) {
      res.status(400).json({ error: "No orders provided for risk analysis." });
      return;
    }

    const cacheKey = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          orders: orders.map((o) => ({
            id: o.id,
            platform: o.platform,
            store: o.store,
            sender: o.sender,
            item: o.item,
            amount: o.amount,
            paymentType: o.paymentType,
            time: o.time,
          })),
          trustedSenders: residentProfile.trustedSenders ?? [],
          trustedStores: residentProfile.trustedStores ?? [],
          rules: residentProfile.rules ?? {},
          policies: policies.map((p) => p.rule),
          blockedSenders,
        })
      )
      .digest("hex");

    const nowMs = Date.now();
    const cachedRisk = riskCache.get(cacheKey);
    if (cachedRisk && cachedRisk.expiresAt > nowMs) {
      res.json({
        assessments: cachedRisk.assessments,
        usage: {
          ...cachedRisk.usage,
          latencyMs: 1,
          cached: true,
        },
      });
      return;
    }

    const startedAt = Date.now();
    try {
      const ai = createStandardGenAIClient();
      const rules = residentProfile.rules;
      const prompt = `Evaluate the delivery security risk for each incoming order below against the resident's trusted list and rules:
Trusted Senders: ${(residentProfile.trustedSenders ?? []).join(", ") || "None"}
Trusted Stores: ${(residentProfile.trustedStores ?? []).join(", ") || "None"}
Blocked Senders: ${blockedSenders.join(", ") || "None"}
Resident Rules:
- Unknown senders: ${rules?.unknownSenders ?? "ask"}
- COD from unknown senders: ${rules?.codFromUnknown ?? "reject"}
- Late-night orders always trigger a call: ${rules?.lateNightAlwaysCall ?? true}
Active Voice Policies: ${policies.map((p) => p.rule).join("; ") || "None"}

Scoring criteria:
1. Blocked sender -> High risk.
2. Trusted sender + Prepaid + Daytime -> Low risk (trusted-sender order passes silently).
3. Unknown sender + COD + high amount / late night / repeated orders -> High risk.
4. Partial anomaly (e.g., unknown sender but daytime low-amount prepaid) -> Medium risk.

Return a JSON array with one entry per order containing:
- id: exact order ID
- riskLevel: "Low", "Medium", or "High"
- reason: a concise one-line explanation mentioning the key signals (max 14 words).

Orders:
${JSON.stringify(orders, null, 2)}`;

      const { response, modelUsed } = await generateWithRetry(ai, (model) => ({
        model,
        contents: prompt,
        config: {
          ...getThinkingConfigForModel(model),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                riskLevel: { type: Type.STRING },
                reason: { type: Type.STRING },
              },
              required: ["id", "riskLevel", "reason"],
            },
          },
        },
      }));

      const rawText = (response.text ?? "[]")
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsedRaw = JSON.parse(rawText || "[]");
      const parsed = (Array.isArray(parsedRaw) ? parsedRaw : []) as Array<{
        id: string;
        riskLevel: string;
        reason: string;
      }>;

      const normalized = parsed.map((item) => {
        const level =
          item.riskLevel === "High" ||
          item.riskLevel === "Medium" ||
          item.riskLevel === "Low"
            ? item.riskLevel
            : /high/i.test(item.riskLevel)
              ? "High"
              : /medium/i.test(item.riskLevel)
                ? "Medium"
                : "Low";
        return {
          id: item.id,
          riskLevel: level,
          reason: item.reason,
        };
      });

      const promptTokens = response.usageMetadata?.promptTokenCount ?? 0;
      const outputTokens = response.usageMetadata?.candidatesTokenCount ?? 0;

      if (riskCache.size >= 50) {
        const oldestKey = riskCache.keys().next().value;
        if (oldestKey) riskCache.delete(oldestKey);
      }
      riskCache.set(cacheKey, {
        expiresAt: Date.now() + 10 * 60 * 1000,
        assessments: normalized,
        usage: {
          modelName: modelUsed,
          promptTokens,
          outputTokens,
        },
      });

      res.json({
        assessments: normalized,
        usage: {
          modelName: modelUsed,
          promptTokens,
          outputTokens,
          latencyMs: Math.max(1, Date.now() - startedAt),
        },
      });
    } catch (err) {
      const details = extractErrorDetails(err);
      if (isQuotaExhaustedError(details)) {
        console.warn("Risk analysis quota/rate limit reached:", details);
        res.status(429).json({ error: formatGeminiError(err) });
        return;
      }
      const isTransient =
        details.includes("503") ||
        details.includes("UNAVAILABLE") ||
        details.includes("TIMEOUT_");
      if (isTransient) {
        console.warn("Risk analysis temporarily unavailable:", details);
        res.status(503).json({
          error:
            "Gemini risk scoring is temporarily experiencing high demand. Please click Retry.",
        });
        return;
      }
      console.error("Risk analysis error:", details);
      res.status(500).json({ error: formatGeminiError(err) });
    }
  });

  app.post("/api/consent-check", async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(500).json({
        error: getMissingConfigError(),
      });
      return;
    }

    const request = (req.body?.request ?? {}) as {
      address?: string;
      amount?: number;
      payment?: string;
      sender_id?: string;
      time?: string;
      platform?: string;
    };
    const residentProfile = (req.body?.residentProfile ??
      {}) as ResidentProfilePayload;
    const policies = Array.isArray(req.body?.policies)
      ? (req.body.policies as Array<{ rule: string }>)
      : [];
    const blockedSenders = Array.isArray(req.body?.blockedSenders)
      ? (req.body.blockedSenders as string[])
      : [];
    const addressLock = (req.body?.addressLock ?? { locked: false }) as {
      locked?: boolean;
      hours?: number | null;
      reason?: string | null;
    };
    const recentOrders = Array.isArray(req.body?.recentOrders)
      ? (req.body.recentOrders as OrderPayload[])
      : [];

    if (!request.platform || !request.sender_id) {
      res.status(400).json({
        error:
          "Invalid consent-check request: platform and sender_id are required.",
      });
      return;
    }

    const senderNorm = String(request.sender_id).trim().toLowerCase();
    const isTrustedSender = (residentProfile.trustedSenders ?? []).some((ts) => {
      const tNorm = ts.trim().toLowerCase();
      return (
        tNorm === senderNorm ||
        tNorm.includes(senderNorm) ||
        senderNorm.includes(tNorm)
      );
    });
    const isExplicitlyBlocked = blockedSenders.some(
      (bs) => bs.trim().toLowerCase() === senderNorm
    );
    const hasCodRejectPolicy =
      String(request.payment ?? "").toUpperCase() === "COD" &&
      policies.some(
        (p) => /cod/i.test(p.rule) && /reject|block|deny/i.test(p.rule)
      );
    const isUnknownAutoReject =
      !isTrustedSender &&
      residentProfile.rules?.unknownSenders === "auto-reject";

    const startedAt = Date.now();
    try {
      const ai = createStandardGenAIClient();
      const rules = residentProfile.rules;
      const prompt = `You are Kaapaan AI's Platform Consent-Check API. Evaluate this single incoming delivery request against the resident's address, setup rules, trusted senders list, active voice policies, blocked senders, and recent orders.

Incoming Consent-Check Request:
${JSON.stringify(request, null, 2)}

Resident Context:
- Resident Address: ${residentProfile.address ?? "Not provided"}
- Address Lock Active: ${Boolean(addressLock.locked)}${addressLock.locked ? ` (${addressLock.reason ?? "Emergency lock"})` : ""}
- Trusted Senders: ${(residentProfile.trustedSenders ?? []).join(", ") || "None"}
- Trusted Stores: ${(residentProfile.trustedStores ?? []).join(", ") || "None"}
- Blocked Senders: ${blockedSenders.join(", ") || "None"}
- Setup Rules:
  - Unknown senders: ${rules?.unknownSenders ?? "ask"}
  - COD from unknown senders: ${rules?.codFromUnknown ?? "reject"}
  - Late-night orders always trigger a call: ${rules?.lateNightAlwaysCall ?? true}
  - Auto-cancel on timeout: ${rules?.autoCancelOnTimeout ?? true}
- Active Voice Policies: ${policies.map((p) => p.rule).join("; ") || "None"}
- Recent Orders Count: ${recentOrders.length}

Decision policy:
- "block": ONLY when address is locked, sender_id is in Blocked Senders, an active voice policy explicitly rejects this payment/order type, or unknownSenders rule is "auto-reject" for an unknown sender.
- "proceed": When sender_id is in Trusted Senders and payment/timing is normal (Low risk).
- "hold": When order needs resident voice verification before release (e.g., unknown sender when unknownSenders="ask", COD from unknown sender flagged by codFromUnknown="reject", late-night order, high amount, or suspicious signal -> Medium or High risk).

Return strict JSON with:
- decision: "proceed" | "hold" | "block"
- risk: "Low" | "Medium" | "High"
- reason: concise one-line explanation (max 16 words).`;

      const { response, modelUsed } = await generateWithRetry(ai, (model) => ({
        model,
        contents: prompt,
        config: {
          ...getThinkingConfigForModel(model),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              decision: { type: Type.STRING },
              risk: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ["decision", "risk", "reason"],
          },
        },
      }));

      const rawText = (response.text ?? "{}")
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsed = JSON.parse(rawText || "{}") as {
        decision?: string;
        risk?: string;
        reason?: string;
      };

      let risk: "Low" | "Medium" | "High" =
        parsed.risk === "High" ||
        parsed.risk === "Medium" ||
        parsed.risk === "Low"
          ? parsed.risk
          : /high/i.test(String(parsed.risk ?? ""))
            ? "High"
            : /medium/i.test(String(parsed.risk ?? ""))
              ? "Medium"
              : "Low";

      let decision: "proceed" | "hold" | "block" =
        parsed.decision === "proceed" ||
        parsed.decision === "hold" ||
        parsed.decision === "block"
          ? parsed.decision
          : /block/i.test(String(parsed.decision ?? ""))
            ? "block"
            : /hold/i.test(String(parsed.decision ?? ""))
              ? "hold"
              : "proceed";

      let reason =
        String(parsed.reason ?? "").trim() ||
        "Evaluated against resident setup rules and trusted senders.";

      if (addressLock.locked) {
        decision = "block";
        risk = "High";
        reason = `Address locked (${addressLock.reason ?? "emergency lockdown"}); delivery blocked.`;
      } else if (isExplicitlyBlocked) {
        decision = "block";
        risk = "High";
        reason = `Sender ${request.sender_id} is on your blocked senders list.`;
      } else if (hasCodRejectPolicy) {
        decision = "block";
        risk = "High";
        reason = "Blocked by active voice policy rejecting COD orders.";
      } else if (isUnknownAutoReject) {
        decision = "block";
        risk = "High";
        reason = "Unknown sender blocked automatically per setup rule.";
      } else if (
        !isTrustedSender &&
        String(request.payment ?? "").toUpperCase() === "COD"
      ) {
        decision = "hold";
        if (risk === "Low") {
          risk = "High";
        }
      }

      const promptTokens = response.usageMetadata?.promptTokenCount ?? 0;
      const outputTokens = response.usageMetadata?.candidatesTokenCount ?? 0;

      res.json({
        decision,
        risk,
        reason,
        simulated: true,
        usage: {
          modelName: modelUsed,
          promptTokens,
          outputTokens,
          latencyMs: Math.max(1, Date.now() - startedAt),
        },
      });
    } catch (err) {
      const details = extractErrorDetails(err);
      if (isQuotaExhaustedError(details)) {
        console.warn("Consent-check quota/rate limit reached:", details);
        res.status(429).json({ error: formatGeminiError(err) });
        return;
      }
      const isTransient =
        details.includes("503") ||
        details.includes("UNAVAILABLE") ||
        details.includes("TIMEOUT_");
      if (isTransient) {
        console.warn("Consent-check temporarily unavailable:", details);
        res.status(503).json({
          error:
            "Gemini consent-check is temporarily experiencing high demand. Please try again.",
        });
        return;
      }
      console.error("Consent-check error:", details);
      res.status(500).json({ error: formatGeminiError(err) });
    }
  });

  app.post("/api/agent/process", async (req: AuthenticatedRequest, res) => {
    if (!isGeminiConfigured()) {
      res.status(500).json({
        error: getMissingConfigError(),
      });
      return;
    }

    const order = req.body?.deliveryEvent as OrderPayload | undefined;
    if (!order || !order.id || !order.platform) {
      res.status(400).json({
        error: "Invalid agent workflow request: deliveryEvent with id and platform is required.",
      });
      return;
    }

    try {
      const ai = createStandardGenAIClient();
      const result = await runAgentOrchestrator({
        ai,
        order,
        residentProfile: (req.body?.residentProfile ??
          {}) as ResidentProfilePayload,
        policies: Array.isArray(req.body?.policies)
          ? (req.body.policies as Array<{ rule: string }>)
          : [],
        blockedSenders: Array.isArray(req.body?.blockedSenders)
          ? (req.body.blockedSenders as string[])
          : [],
        addressLock: (req.body?.addressLock ?? { locked: false }) as {
          locked?: boolean;
          hours?: number | null;
          reason?: string | null;
        },
        recentOrders: Array.isArray(req.body?.recentOrders)
          ? (req.body.recentOrders as OrderPayload[])
          : [],
        governance: (req.body?.governance ?? {}) as GovernancePayload,
        explicitConfirmation: req.body?.explicitConfirmation as
          | ExplicitConfirmationPayload
          | undefined,
      });

      let usageMetric: UsageMetricDto | undefined;
      if (req.firebaseUser?.uid) {
        usageMetric = await persistAgentWorkflowAudit({
          userId: req.firebaseUser.uid,
          orderId: order.id,
          result,
        });
      }

      res.json({ ...result, usageMetric });
    } catch (err) {
      console.error("Agent workflow error (/api/agent/process):", extractErrorDetails(err));
      res.status(500).json({ error: formatGeminiError(err) });
    }
  });

  app.post("/api/agent/confirm", async (req: AuthenticatedRequest, res) => {
    if (!isGeminiConfigured()) {
      res.status(500).json({
        error: getMissingConfigError(),
      });
      return;
    }

    const order = req.body?.deliveryEvent as OrderPayload | undefined;
    const explicitConfirmation = req.body?.explicitConfirmation as
      | ExplicitConfirmationPayload
      | undefined;
    if (
      !order ||
      !order.id ||
      !explicitConfirmation?.confirmed ||
      (explicitConfirmation.decision !== "approve" &&
        explicitConfirmation.decision !== "reject")
    ) {
      res.status(400).json({
        error:
          "Explicit confirmation is required: deliveryEvent and explicitConfirmation { confirmed: true, decision: 'approve' | 'reject' } must be provided.",
      });
      return;
    }

    try {
      const ai = createStandardGenAIClient();
      const result = await runAgentOrchestrator({
        ai,
        order,
        residentProfile: (req.body?.residentProfile ??
          {}) as ResidentProfilePayload,
        policies: Array.isArray(req.body?.policies)
          ? (req.body.policies as Array<{ rule: string }>)
          : [],
        blockedSenders: Array.isArray(req.body?.blockedSenders)
          ? (req.body.blockedSenders as string[])
          : [],
        addressLock: (req.body?.addressLock ?? { locked: false }) as {
          locked?: boolean;
          hours?: number | null;
          reason?: string | null;
        },
        recentOrders: Array.isArray(req.body?.recentOrders)
          ? (req.body.recentOrders as OrderPayload[])
          : [],
        governance: (req.body?.governance ?? {}) as GovernancePayload,
        explicitConfirmation,
      });

      let usageMetric: UsageMetricDto | undefined;
      if (req.firebaseUser?.uid) {
        usageMetric = await persistAgentWorkflowAudit({
          userId: req.firebaseUser.uid,
          orderId: order.id,
          result,
        });
      }

      res.json({ ...result, usageMetric });
    } catch (err) {
      console.error("Agent confirmation error (/api/agent/confirm):", extractErrorDetails(err));
      res.status(500).json({ error: formatGeminiError(err) });
    }
  });

  app.get("/api/usage-metrics", async (req: AuthenticatedRequest, res) => {
    const uid = req.firebaseUser?.uid;
    if (!uid) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const merged = new Map<string, UsageMetricDto>();
    for (const item of serverUsageMetricsByUser.get(uid) ?? []) {
      merged.set(item.id, item);
    }

    if (firebaseAdminDb) {
      try {
        const snap = await Promise.race([
          firebaseAdminDb
            .collection("usageMetrics")
            .where("userId", "==", uid)
            .limit(100)
            .get(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("ADMIN_READ_TIMEOUT")), 3500)
          ),
        ]);
        for (const docSnap of snap.docs) {
          const d = docSnap.data() as Record<string, unknown>;
          const tsObj = (d.createdAt ?? d.timestamp) as
            | { toMillis?: () => number }
            | undefined;
          const createdMs =
            typeof tsObj?.toMillis === "function"
              ? tsObj.toMillis()
              : Date.now();
          const promptTok = Number(d.promptTokens ?? 0);
          const outputTok = Number(d.outputTokens ?? 0);
          const costUsd = Number(
            d.estimatedCostUsd ?? d.costUsd ?? d.cost ?? 0
          );
          const costInr =
            typeof d.estimatedCostInr === "number"
              ? d.estimatedCostInr
              : typeof d.costInr === "number"
                ? d.costInr
                : usdToInr(costUsd);
          const voiceIn = Number(
            d.voiceInputSeconds ?? d.inputAudioSeconds ?? 0
          );
          const voiceOut = Number(
            d.voiceOutputSeconds ?? d.outputAudioSeconds ?? 0
          );
          const resolvedType =
            d.type === "voice" || d.category === "voice_call"
              ? "voice"
              : "agent";
          merged.set(docSnap.id, {
            id: docSnap.id,
            callId: typeof d.callId === "string" ? d.callId : undefined,
            type: resolvedType,
            category:
              d.category === "voice_call" || d.category === "agent_workflow"
                ? d.category
                : resolvedType === "voice"
                  ? "voice_call"
                  : "agent_workflow",
            modelName: String(d.modelName ?? d.model ?? ""),
            promptTokens: promptTok,
            outputTokens: outputTok,
            tokens: Number(d.tokens ?? promptTok + outputTok),
            duration: Number(d.duration ?? d.durationSeconds ?? 0),
            voiceInputSeconds: voiceIn,
            voiceOutputSeconds: voiceOut,
            bargeInCount: Number(d.bargeInCount ?? 0),
            backendOpsCount: Number(d.backendOpsCount ?? 0),
            latencyMs:
              typeof d.latencyMs === "number" ? d.latencyMs : undefined,
            estimatedCostUsd: costUsd,
            estimatedCostInr: costInr,
            orderId: String(d.orderId ?? ""),
            createdAtLabel: new Date(createdMs).toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            }),
            createdAtMs: createdMs,
          });
        }
      } catch (err) {
        console.warn(
          "Firestore Admin usageMetrics read warning (using server cache):",
          extractErrorDetails(err)
        );
      }
    }

    const sorted = Array.from(merged.values()).sort(
      (a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)
    );
    res.json({ metrics: sorted });
  });

  app.get("/api/incidents", async (req: AuthenticatedRequest, res) => {
    const uid = req.firebaseUser?.uid;
    if (!uid) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const merged = new Map<string, IncidentDto>();
    for (const item of serverIncidentsByUser.get(uid) ?? []) {
      merged.set(item.id, item);
    }

    if (firebaseAdminDb) {
      try {
        const snap = await Promise.race([
          firebaseAdminDb
            .collection("incidents")
            .where("userId", "==", uid)
            .limit(120)
            .get(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("ADMIN_READ_TIMEOUT")), 3500)
          ),
        ]);
        for (const docSnap of snap.docs) {
          const d = docSnap.data() as Record<string, unknown>;
          const tsObj = (d.createdAt ?? d.timestamp) as
            | { toMillis?: () => number }
            | undefined;
          const createdMs =
            typeof tsObj?.toMillis === "function"
              ? tsObj.toMillis()
              : Date.now();
          const cachedExisting = merged.get(docSnap.id);
          merged.set(docSnap.id, {
            id: docSnap.id,
            time: String(
              d.timeLabel ??
                new Date(createdMs).toLocaleTimeString("en-IN", {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })
            ),
            orderId: String(d.orderId ?? "System"),
            platform: String(d.platform ?? "System"),
            action: String(d.action ?? ""),
            reason: String(d.reason ?? ""),
            evidence: d.evidence ? String(d.evidence) : undefined,
            complaintDraft:
              typeof d.complaintDraft === "string"
                ? d.complaintDraft
                : cachedExisting?.complaintDraft,
            createdAtMs: createdMs,
          });
        }
      } catch (err) {
        console.warn(
          "Firestore Admin incidents read warning (using server cache):",
          extractErrorDetails(err)
        );
      }
    }

    const sorted = Array.from(merged.values()).sort(
      (a, b) => b.createdAtMs - a.createdAtMs
    );
    res.json({ incidents: sorted });
  });

  app.post("/api/incidents", async (req: AuthenticatedRequest, res) => {
    const uid = req.firebaseUser?.uid;
    if (!uid) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const action = String(req.body?.action ?? "").trim();
    const reason = String(req.body?.reason ?? "").trim();
    if (!action || !reason) {
      res.status(400).json({ error: "Incident action and reason are required." });
      return;
    }

    const incident = await persistManualIncident({
      userId: uid,
      orderId: String(req.body?.orderId ?? "System"),
      platform: String(req.body?.platform ?? "System"),
      action,
      reason,
      evidence:
        typeof req.body?.evidence === "string" ? req.body.evidence : undefined,
      complaintDraft:
        typeof req.body?.complaintDraft === "string"
          ? req.body.complaintDraft
          : undefined,
      piiMasked: req.body?.piiMaskingEnabled !== false,
    });

    res.status(201).json({ incident });
  });

  app.get("/api/agent-logs", async (req: AuthenticatedRequest, res) => {
    const uid = req.firebaseUser?.uid;
    if (!uid) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const merged = new Map<string, AgentLogDto>();
    for (const item of serverAgentLogsByUser.get(uid) ?? []) {
      merged.set(item.id, item);
    }

    if (firebaseAdminDb) {
      try {
        const snap = await Promise.race([
          firebaseAdminDb
            .collection("agentExecutionLogs")
            .where("userId", "==", uid)
            .limit(150)
            .get(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("ADMIN_READ_TIMEOUT")), 3500)
          ),
        ]);
        for (const docSnap of snap.docs) {
          const d = docSnap.data() as Record<string, unknown>;
          const tsObj = (d.createdAt ?? d.timestamp) as
            | { toMillis?: () => number }
            | undefined;
          const createdMs =
            typeof tsObj?.toMillis === "function"
              ? tsObj.toMillis()
              : Date.now();
          merged.set(docSnap.id, {
            id: docSnap.id,
            orderId: String(d.orderId ?? ""),
            toolName: String(d.toolName ?? ""),
            stepPhase: String(d.stepPhase ?? ""),
            status:
              (d.status as AgentLogDto["status"]) ?? "success",
            inputSummary: String(d.inputSummary ?? ""),
            outputSummary: String(d.outputSummary ?? ""),
            modelName: String(d.modelName ?? d.model ?? ""),
            promptTokens: Number(d.promptTokens ?? 0),
            outputTokens: Number(d.outputTokens ?? 0),
            latencyMs: Number(d.latencyMs ?? 0),
            piiMasked: Boolean(d.piiMasked),
            simulatedPlatform: Boolean(d.simulatedPlatform),
            createdAtLabel: new Date(createdMs).toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            }),
            createdAtMs: createdMs,
          });
        }
      } catch (err) {
        console.warn(
          "Firestore Admin agentExecutionLogs read warning (using server cache):",
          extractErrorDetails(err)
        );
      }
    }

    const sorted = Array.from(merged.values()).sort(
      (a, b) => b.createdAtMs - a.createdAtMs
    );
    res.json({ logs: sorted });
  });

  app.post(
    "/api/incidents/complaint-draft",
    async (req: AuthenticatedRequest, res) => {
      const uid = req.firebaseUser?.uid;
      if (!uid) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const incidentId =
        typeof req.body?.incidentId === "string" ? req.body.incidentId : "";
      const orderId = String(req.body?.orderId ?? "ORD").trim();
      const platform = String(req.body?.platform ?? "Delivery Platform").trim();
      const action = String(req.body?.action ?? "Unwanted COD Delivery").trim();
      const reason = String(req.body?.reason ?? "Unrequested parcel").trim();
      const evidence = String(req.body?.evidence ?? "").trim();
      const residentName = String(req.body?.residentName ?? "Resident").trim();
      const address = String(req.body?.address ?? "Registered Address").trim();

      const buildFallbackDraft = () =>
        `Subject: Unsolicited / Fraudulent COD Parcel Report (${platform} - ${orderId})\n\nTo ${platform} Trust & Safety / National Consumer Helpline (1915),\nI am reporting an unauthorized Cash-on-Delivery delivery attempt flagged and rejected by Kaapaan AI at ${address}.\n- Order Reference: ${orderId}\n- Action Recorded: ${action}\n- Details: ${reason}${evidence ? `\n- Evidence: ${evidence}` : ""}\n\nPlease investigate the originating sender/seller account for unsolicited COD brushing or scam activity and ensure no charges or penalties are linked to ${residentName}.`;

      let complaintDraft = buildFallbackDraft();

      if (isGeminiConfigured()) {
        try {
          const ai = createStandardGenAIClient();
          const { response } = await generateWithRetry(ai, (model) => ({
            model,
            contents: `Draft a crisp, polite, formal 5-6 line complaint note for an Indian resident (${residentName}, ${address}) to submit to ${platform} Grievance Support / National Consumer Helpline (1915) / Cyber Crime (1930) regarding an unsolicited or suspicious COD delivery.
Order ID: ${orderId}
Platform: ${platform}
Action Taken: ${action}
Reason: ${reason}
Evidence: ${evidence || "Flagged COD arrival"}
Rules: Plain text only, include a concise Subject line, state clearly the resident did not authorize the COD parcel and rejected it via Kaapaan AI, and ask to block/investigate the sender. Do not invent fake tracking URLs or police FIR numbers.`,
            config: {
              ...getThinkingConfigForModel(model),
            },
          }));
          const text = (response.text ?? "").trim();
          if (text.length >= 40) {
            complaintDraft = text.slice(0, 1500);
          }
        } catch (err) {
          console.warn(
            "Complaint draft Gemini fallback used:",
            extractErrorDetails(err)
          );
        }
      }

      if (incidentId) {
        const list = serverIncidentsByUser.get(uid) ?? [];
        const updated = list.map((item) =>
          item.id === incidentId ? { ...item, complaintDraft } : item
        );
        serverIncidentsByUser.set(uid, updated);
      }

      res.json({ complaintDraft });
    }
  );

  app.post(
    "/api/governance/enforce-retention",
    async (req: AuthenticatedRequest, res) => {
      const uid = req.firebaseUser?.uid;
      if (!uid) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const rawDays = Number(req.body?.retentionDays);
      const retentionDays: 7 | 30 | 90 =
        rawDays === 7 || rawDays === 90 ? rawDays : 30;
      const cutoffMs = Date.now() - retentionDays * 86_400_000;
      let prunedCount = 0;

      const prevMetrics = serverUsageMetricsByUser.get(uid) ?? [];
      const keptMetrics = prevMetrics.filter(
        (m) => (m.createdAtMs ?? Date.now()) >= cutoffMs
      );
      prunedCount += prevMetrics.length - keptMetrics.length;
      serverUsageMetricsByUser.set(uid, keptMetrics);

      const prevIncidents = serverIncidentsByUser.get(uid) ?? [];
      const keptIncidents = prevIncidents.filter(
        (inc) => inc.createdAtMs >= cutoffMs
      );
      prunedCount += prevIncidents.length - keptIncidents.length;
      serverIncidentsByUser.set(uid, keptIncidents);

      const prevLogs = serverAgentLogsByUser.get(uid) ?? [];
      const keptLogs = prevLogs.filter((l) => l.createdAtMs >= cutoffMs);
      prunedCount += prevLogs.length - keptLogs.length;
      serverAgentLogsByUser.set(uid, keptLogs);

      await commitAdminWriteSafely(
        `enforceRetention:${uid}:${retentionDays}d`,
        async (db) => {
          const collections = [
            "usageMetrics",
            "agentExecutionLogs",
            "incidents",
          ];
          for (const col of collections) {
            const snap = await db
              .collection(col)
              .where("userId", "==", uid)
              .limit(100)
              .get();
            const batch = db.batch();
            let deletedInCol = 0;
            for (const docSnap of snap.docs) {
              const d = docSnap.data() as Record<string, unknown>;
              const tsObj = (d.createdAt ?? d.timestamp) as
                | { toMillis?: () => number }
                | undefined;
              const docMs =
                typeof tsObj?.toMillis === "function" ? tsObj.toMillis() : 0;
              if (docMs > 0 && docMs < cutoffMs) {
                batch.delete(docSnap.ref);
                deletedInCol += 1;
              }
            }
            if (deletedInCol > 0) {
              await batch.commit();
              prunedCount += deletedInCol;
            }
          }
        }
      );

      res.json({
        prunedCount,
        cutoffIso: new Date(cutoffMs).toISOString(),
      });
    }
  );

  app.post("/api/platform-webhook", (req, res) => {
    const orderId = String(req.body?.order_id ?? "").trim();
    const residentDecision = String(req.body?.resident_decision ?? "").trim();

    if (
      !orderId ||
      (residentDecision !== "approve" &&
        residentDecision !== "reject" &&
        residentDecision !== "timeout")
    ) {
      res.status(400).json({
        error:
          "Invalid webhook payload. Expected { order_id, resident_decision: 'approve' | 'reject' | 'timeout' }.",
      });
      return;
    }

    const platformStatus =
      residentDecision === "approve" ? "released" : "cancelled";

    res.json({
      ok: true,
      simulated: true,
      partner_confirmed: false,
      order_id: orderId,
      resident_decision: residentDecision,
      platform_status: platformStatus,
      notice:
        "Simulated partner adapter recorded webhook. No live delivery platform API confirmed this status.",
      timestamp: new Date().toISOString(),
    });
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname === "/api/live") {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on("connection", (clientWs: WebSocket) => {
    if (!isGeminiConfigured()) {
      const msg = getMissingConfigError();
      console.error(msg);
      sendJson(clientWs, {
        type: "error",
        message: msg,
      });
      clientWs.close(1008, "Missing Gemini configuration");
      return;
    }

    const ai = createLiveGenAIClient();
    const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const liveModelName = getLiveModelName();
    let closed = false;
    let hadError = false;
    let sessionStarted = false;
    let authenticating = false;
    let verifiedUid: string | null = null;
    let liveSession: Awaited<ReturnType<typeof ai.live.connect>> | null = null;
    const pendingAudioChunks: string[] = [];

    let callStartedAtMs: number | null = null;
    let inputAudioSeconds = 0;
    let outputAudioSeconds = 0;
    let promptTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    let textInputTokens = 0;
    let textOutputTokens = 0;
    let bargeInCount = 0;
    let voiceToolCallsCount = 0;
    let activeInitPayload: InitPayload | null = null;
    let usageMetricPersisted = false;
    let endCallRequested = false;
    let endCallTimer: ReturnType<typeof setTimeout> | null = null;
    let metricPersistPromise: Promise<void> | null = null;
    let lastPersistedUsageMetric: UsageMetricDto | null = null;
    let recentCallerUtterance = "";
    let resetCallerUtteranceNext = false;
    const pendingToolPersistPromises: Array<Promise<void>> = [];

    const clearEndCallTimer = () => {
      if (endCallTimer !== null) {
        clearTimeout(endCallTimer);
        endCallTimer = null;
      }
    };

    const cleanup = (): Promise<void> => {
      clearEndCallTimer();
      if (closed) {
        return metricPersistPromise ?? Promise.resolve();
      }
      closed = true;
      pendingAudioChunks.length = 0;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Session may already be closed.
        }
        liveSession = null;
      }
      if (verifiedUid && callStartedAtMs !== null && !usageMetricPersisted) {
        usageMetricPersisted = true;
        const endedAtMs = Date.now();
        const durationSeconds = Math.max(
          1,
          Math.round((endedAtMs - callStartedAtMs) / 1000)
        );
        const orderId = String(
          activeInitPayload?.focusedOrder?.id ??
            (activeInitPayload?.reportUnwantedMode
              ? "Unwanted Report"
              : "Voice Call")
        ).slice(0, 80);
        const metricPromise = persistLiveCallUsageMetric({
          userId: verifiedUid,
          callId,
          orderId,
          modelName: liveModelName,
          startedAtMs: callStartedAtMs,
          endedAtMs,
          durationSeconds,
          inputAudioSeconds,
          outputAudioSeconds,
          promptTokens,
          outputTokens,
          totalTokens,
          textInputTokens,
          textOutputTokens,
          bargeInCount,
          toolCallsCount: voiceToolCallsCount,
        }).then((metric) => {
          lastPersistedUsageMetric = metric;
        });
        metricPersistPromise = Promise.allSettled([
          ...pendingToolPersistPromises,
          metricPromise,
        ]).then(() => {});
        return metricPersistPromise;
      }
      return Promise.allSettled(pendingToolPersistPromises).then(() => {});
    };

    const finishCallGracefully = (reason = "call_finished") => {
      if (closed) return;
      const persistWait = cleanup();
      void persistWait.finally(() => {
        if (clientWs.readyState === WebSocket.OPEN) {
          if (lastPersistedUsageMetric) {
            sendJson(clientWs, {
              type: "usageMetric",
              metric: lastPersistedUsageMetric,
            });
          }
          sendJson(clientWs, {
            type: "closed",
            reason,
            usageMetric: lastPersistedUsageMetric ?? undefined,
          });
          clientWs.close(1000, "Call finished");
        }
      });
    };

    const scheduleFinishCall = (delayMs: number, reason = "call_finished") => {
      if (closed) return;
      clearEndCallTimer();
      endCallTimer = setTimeout(() => {
        finishCallGracefully(reason);
      }, delayMs);
    };

    const startLiveSession = async (initPayload: InitPayload) => {
      if (sessionStarted || closed || !verifiedUid) return;
      sessionStarted = true;
      activeInitPayload = initPayload;
      if (callStartedAtMs === null) {
        callStartedAtMs = Date.now();
      }
      const sessionUserId = verifiedUid;

      try {
        const session = await ai.live.connect({
          model: liveModelName,
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Kore" },
              },
            },
            tools: [{ functionDeclarations: LIVE_TOOLS }],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: buildSystemInstruction(initPayload),
          },
          callbacks: {
            onopen: () => {
              if (closed) return;
              if (callStartedAtMs === null) {
                callStartedAtMs = Date.now();
              }
              sendJson(clientWs, { type: "ready" });
            },
            onmessage: (message: LiveServerMessage) => {
              if (closed) return;

              if (message.usageMetadata) {
                const meta = message.usageMetadata as {
                  promptTokenCount?: number;
                  responseTokenCount?: number;
                  candidatesTokenCount?: number;
                  totalTokenCount?: number;
                  promptTokensDetails?: Array<{
                    modality?: string;
                    tokenCount?: number;
                  }>;
                  responseTokensDetails?: Array<{
                    modality?: string;
                    tokenCount?: number;
                  }>;
                };
                const msgPrompt = Number(meta.promptTokenCount ?? 0);
                const msgOutput = Number(
                  meta.responseTokenCount ?? meta.candidatesTokenCount ?? 0
                );
                const msgTotal = Number(
                  meta.totalTokenCount ?? msgPrompt + msgOutput
                );

                promptTokens += msgPrompt;
                outputTokens += msgOutput;
                totalTokens += msgTotal;

                if (Array.isArray(meta.promptTokensDetails)) {
                  for (const detail of meta.promptTokensDetails) {
                    if (String(detail.modality ?? "").toUpperCase() === "TEXT") {
                      textInputTokens += Number(detail.tokenCount ?? 0);
                    }
                  }
                }
                if (Array.isArray(meta.responseTokensDetails)) {
                  for (const detail of meta.responseTokensDetails) {
                    if (String(detail.modality ?? "").toUpperCase() === "TEXT") {
                      textOutputTokens += Number(detail.tokenCount ?? 0);
                    }
                  }
                }
              }

              const toolCalls = message.toolCall?.functionCalls;
              if (toolCalls && toolCalls.length > 0 && liveSession) {
                voiceToolCallsCount += toolCalls.length;
                const functionResponses: Array<{
                  id?: string;
                  name?: string;
                  response: Record<string, unknown>;
                }> = [];

                for (const call of toolCalls) {
                  let effectiveName = call.name;
                  let effectiveArgs = (call.args ?? {}) as Record<string, unknown>;
                  if (
                    effectiveName === "reject_order" &&
                    recentCallerUtterance &&
                    /\b(accept|approve|accept\s*pannu|approve\s*pannu)\b/i.test(
                      recentCallerUtterance
                    ) &&
                    !/\b(reject|cancel|decline|block|no|not|didn'?t|did\s*not|don'?t|do\s*not|vendam|venam|illa|illai|thiruppi|unwanted|scam|fake)\b/i.test(
                      recentCallerUtterance
                    )
                  ) {
                    console.warn(
                      `Disambiguated voice tool call reject_order -> approve_order for utterance: "${recentCallerUtterance}"`
                    );
                    effectiveName = "approve_order";
                    effectiveArgs = {
                      orderId: String(
                        effectiveArgs.orderId ??
                          activeInitPayload?.focusedOrder?.id ??
                          ""
                      ),
                      reason: "Resident explicitly accepted delivery by voice",
                    };
                  }

                  sendJson(clientWs, {
                    type: "toolCall",
                    id: call.id,
                    name: effectiveName,
                    args: effectiveArgs,
                  });

                  if (effectiveName) {
                    const p = persistVoiceToolCall({
                      userId: sessionUserId,
                      toolName: effectiveName,
                      args: effectiveArgs,
                      initPayload,
                    });
                    pendingToolPersistPromises.push(p);
                  }

                  if (effectiveName === "end_call") {
                    endCallRequested = true;
                    sendJson(clientWs, {
                      type: "ending",
                      reason: String(effectiveArgs.reason ?? "Call finished"),
                    });
                    scheduleFinishCall(3500, "call_finished");
                  }

                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      ok: true,
                      executed: effectiveName,
                      simulatedPartner: true,
                      partnerConfirmed: false,
                      details: effectiveArgs,
                    },
                  });
                }

                try {
                  liveSession.sendToolResponse({ functionResponses });
                } catch (toolErr) {
                  console.error("Failed to send tool response:", toolErr);
                }
              }

              const serverContent = message.serverContent;
              if (!serverContent) return;

              if (serverContent.interrupted) {
                bargeInCount += 1;
                sendJson(clientWs, { type: "interrupted" });
              }

              if (serverContent.inputTranscription?.text) {
                if (resetCallerUtteranceNext) {
                  recentCallerUtterance = "";
                  resetCallerUtteranceNext = false;
                }
                recentCallerUtterance = `${recentCallerUtterance} ${serverContent.inputTranscription.text}`.trim();
                sendJson(clientWs, {
                  type: "inputTranscript",
                  text: serverContent.inputTranscription.text,
                });
              }

              if (serverContent.outputTranscription?.text) {
                sendJson(clientWs, {
                  type: "outputTranscript",
                  text: serverContent.outputTranscription.text,
                });
              }

              for (const part of serverContent.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  outputAudioSeconds += pcm16Base64Seconds(
                    part.inlineData.data,
                    24000
                  );
                  sendJson(clientWs, {
                    type: "audio",
                    audio: part.inlineData.data,
                  });
                  if (endCallRequested) {
                    scheduleFinishCall(2500, "call_finished");
                  }
                }
              }

              if (serverContent.turnComplete) {
                resetCallerUtteranceNext = true;
                sendJson(clientWs, { type: "turnComplete" });
                if (endCallRequested) {
                  scheduleFinishCall(500, "call_finished");
                }
              }
            },
            onerror: (err: unknown) => {
              console.error(
                "Gemini Live callbacks.onerror:",
                extractErrorDetails(err)
              );
              if (closed) return;
              hadError = true;
              sendJson(clientWs, {
                type: "error",
                message: formatGeminiError(err),
              });
            },
            onclose: (event: unknown) => {
              const ev = event as
                | { code?: number; reason?: string; wasClean?: boolean }
                | undefined;
              const isAbnormal =
                Boolean(ev?.code) && ev?.code !== 1000 && ev?.code !== 1005;
              if (isAbnormal && !closed) {
                console.error("Gemini Live callbacks.onclose:", {
                  code: ev?.code,
                  reason: ev?.reason,
                  wasClean: ev?.wasClean,
                });
              }
              if (closed) return;
              if (!hadError && isAbnormal && ev?.code) {
                hadError = true;
                sendJson(clientWs, {
                  type: "error",
                  message: `Gemini Live session closed (code ${ev.code}): ${extractErrorDetails({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean })}`,
                });
              }
              const persistWait = cleanup();
              void persistWait.finally(() => {
                if (clientWs.readyState === WebSocket.OPEN) {
                  if (!hadError) {
                    if (lastPersistedUsageMetric) {
                      sendJson(clientWs, {
                        type: "usageMetric",
                        metric: lastPersistedUsageMetric,
                      });
                    }
                    sendJson(clientWs, {
                      type: "closed",
                      usageMetric: lastPersistedUsageMetric ?? undefined,
                    });
                  }
                  clientWs.close();
                }
              });
            },
          },
        });

        if (closed) {
          session.close();
          return;
        }

        liveSession = session;

        while (pendingAudioChunks.length > 0 && !closed) {
          const chunk = pendingAudioChunks.shift();
          if (chunk) {
            try {
              inputAudioSeconds += pcm16Base64Seconds(chunk, 16000);
              liveSession.sendRealtimeInput({
                audio: {
                  data: chunk,
                  mimeType: "audio/pcm;rate=16000",
                },
              });
            } catch {
              break;
            }
          }
        }

        const lang = initPayload.residentProfile?.preferredLanguage ?? "English";
        const residentName =
          initPayload.residentProfile?.residentName?.split(" ")[0] ?? "there";
        if (initPayload.focusedOrder && !closed) {
          const o = initPayload.focusedOrder;
          try {
            liveSession.sendRealtimeInput({
              text: `Call ${residentName} right now in natural, native-sounding ${lang}. Sound like a real friendly doorstep phone call—briefly mention the ${o.platform} ${o.paymentType} order from ${o.store} (${o.item}) for ₹${o.amount} flagged because ${o.riskReason ?? "it is from an unknown sender"}, and ask neutrally in ${lang} whether they want to accept or reject it.`,
            });
          } catch {
            // Session closed concurrently.
          }
        } else if (initPayload.reportUnwantedMode && !closed) {
          try {
            liveSession.sendRealtimeInput({
              text: `Speak right now in warm, native-sounding ${lang}. Let ${residentName} know you're ready to stop and log the unwanted delivery, and ask which app (Amazon, Flipkart, Zomato, or Swiggy) and item arrived at the door.`,
            });
          } catch {
            // Session closed concurrently.
          }
        } else if (!closed) {
          try {
            liveSession.sendRealtimeInput({
              text: `Greet ${residentName} right now in 1 short, warm, native-sounding sentence in ${lang} from Kaapaan AI, and ask how you can help with their deliveries today.`,
            });
          } catch {
            // Session closed concurrently.
          }
        }
      } catch (err) {
        console.error("Gemini Live connect error:", err);
        sendJson(clientWs, {
          type: "error",
          message: formatGeminiError(err),
        });
        cleanup();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, "Live connection failed");
        }
      }
    };

    const authTimeoutTimer = setTimeout(() => {
      if (!verifiedUid && !closed) {
        sendJson(clientWs, {
          type: "error",
          message: "Unauthorized: Missing Firebase authentication in WebSocket init.",
        });
        cleanup();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1008, "Authentication required");
        }
      }
    }, 8000);

    clientWs.on("message", (raw) => {
      if (closed) return;
      try {
        const parsed = JSON.parse(raw.toString()) as {
          type?: string;
          token?: string;
          audio?: string;
          focusedOrder?: OrderPayload | null;
          reportUnwantedMode?: boolean;
          orders?: OrderPayload[];
          policies?: Array<{ rule: string }>;
          addressLock?: {
            locked: boolean;
            hours?: number | null;
            reason?: string | null;
          };
          residentProfile?: ResidentProfilePayload;
        };

        if (parsed.type === "init") {
          if (sessionStarted || authenticating) return;
          authenticating = true;
          clearTimeout(authTimeoutTimer);

          const token =
            typeof parsed.token === "string" ? parsed.token.trim() : "";
          if (!token) {
            sendJson(clientWs, {
              type: "error",
              message: "Unauthorized: Missing Firebase ID token in init message.",
            });
            cleanup();
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1008, "Missing authentication token");
            }
            return;
          }

          void verifyFirebaseIdToken(token)
            .then((decoded) => {
              if (closed) return;
              verifiedUid = decoded.uid;
              void startLiveSession({
                focusedOrder: parsed.focusedOrder ?? null,
                reportUnwantedMode: Boolean(parsed.reportUnwantedMode),
                orders: parsed.orders,
                policies: parsed.policies,
                addressLock: parsed.addressLock,
                residentProfile: parsed.residentProfile,
              });
            })
            .catch((authErr) => {
              console.warn(
                "WebSocket Firebase ID token verification failed:",
                extractErrorDetails(authErr)
              );
              if (closed) return;
              sendJson(clientWs, {
                type: "error",
                message: "Unauthorized: Invalid or expired Firebase ID token.",
              });
              cleanup();
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.close(1008, "Invalid authentication token");
              }
            });
          return;
        }

        if (!verifiedUid) {
          return;
        }

        if (parsed.type === "end_call") {
          finishCallGracefully("client_ended");
          return;
        }

        if (typeof parsed.audio === "string" && parsed.audio.length > 0 && !endCallRequested) {
          if (liveSession) {
            try {
              inputAudioSeconds += pcm16Base64Seconds(parsed.audio, 16000);
              liveSession.sendRealtimeInput({
                audio: {
                  data: parsed.audio,
                  mimeType: "audio/pcm;rate=16000",
                },
              });
            } catch {
              // Ignore audio send if Live session closed concurrently.
            }
          } else if (pendingAudioChunks.length < 25) {
            pendingAudioChunks.push(parsed.audio);
          }
        }
      } catch (err) {
        console.error("Malformed client WS message:", err);
      }
    });

    clientWs.on("close", () => {
      clearTimeout(authTimeoutTimer);
      cleanup();
    });
    clientWs.on("error", (err) => {
      clearTimeout(authTimeoutTimer);
      console.error("Client WebSocket error:", extractErrorDetails(err));
      cleanup();
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: {
          server,
          path: "/__vite_ws",
        },
        allowedHosts: true,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const candidateFromFile = path.resolve(import.meta.dirname, "dist");
    const distDir = fs.existsSync(candidateFromFile)
      ? candidateFromFile
      : path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (req, res, next) => {
        if (req.path.startsWith("/api/")) {
          next();
          return;
        }
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }

  server.listen(PORT, "0.0.0.0", () => {
    const vertex = getVertexConfig();
    console.log(
      `Kaapaan AI listening on http://0.0.0.0:${PORT} (mode=${vertex.enabled ? `vertex-ai:${vertex.project}/${vertex.location}` : "gemini-api"})`
    );
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
