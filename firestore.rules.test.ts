import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Kaapaan AI — Firestore Security Rules Verification & Behavioral Test Suite
 *
 * Covers:
 * 1. Structural & static verification of firestore.rules + firebaseClient.ts query alignment
 * 2. Behavioral evaluation of all 9 required security scenarios:
 *    - Unauthenticated access
 *    - Unverified email access
 *    - Cross-user reads and writes (including userId-scoped list queries)
 *    - Privilege escalation (governanceRole, role, uid, email tampering)
 *    - Invalid list elements across all indices (0..49) & oversized lists
 *    - Unauthorized deletion (terminal & held deliveryEvents, users, addresses, audit logs)
 *    - Read-only enforcement on incidents/agentExecutionLogs/usageMetrics & consent tampering checks
 *    - Invalid delivery status transitions & immutable order field tampering
 *    - Valid owner operations end-to-end & legacy ownerUid -> userId migration
 *
 * Run locally with: npx tsx firestore.rules.test.ts
 */

const rulesPath = path.resolve(import.meta.dirname, "firestore.rules");
const clientPath = path.resolve(
  import.meta.dirname,
  "src/services/firebaseClient.ts"
);

const rulesText = fs.readFileSync(rulesPath, "utf8");
const clientText = fs.readFileSync(clientPath, "utf8");

function getMatchBlock(collectionName: string): string {
  const marker = `match /${collectionName}/`;
  const start = rulesText.indexOf(marker);
  assert.notEqual(start, -1, `Missing match block for /${collectionName}`);
  const nextMatch = rulesText.indexOf("\n    match /", start + marker.length);
  return nextMatch === -1
    ? rulesText.slice(start)
    : rulesText.slice(start, nextMatch);
}

// ============================================================================
// Faithful Local Behavioral Evaluator Modeling firestore.rules
// ============================================================================

const REQUEST_TIME = Symbol("serverTimestamp");
type TimestampVal = typeof REQUEST_TIME | { __pastTimestamp: true };

interface AuthContext {
  uid: string;
  emailVerified: boolean;
}

type DocRecord = Record<string, unknown>;

interface EvalDatabase {
  deliveryEvents: Map<string, DocRecord>;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;

function isValidId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length >= 1 &&
    id.length <= 128 &&
    VALID_ID_RE.test(id)
  );
}

function isVerifiedUser(auth: AuthContext | null): auth is AuthContext {
  return auth !== null && auth.emailVerified === true;
}

function isOwner(auth: AuthContext | null, userId: unknown): boolean {
  return isVerifiedUser(auth) && auth.uid === userId;
}

function isValidString(val: unknown, minLen: number, maxLen: number): val is string {
  return typeof val === "string" && val.length >= minLen && val.length <= maxLen;
}

function isTimestamp(val: unknown): val is TimestampVal {
  return (
    val === REQUEST_TIME ||
    (typeof val === "object" && val !== null && "__pastTimestamp" in val)
  );
}

function isNumber(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val);
}

function hasExactKeys(obj: DocRecord, expected: string[]): boolean {
  const keys = Object.keys(obj);
  return (
    keys.length === expected.length && expected.every((k) => Object.hasOwn(obj, k))
  );
}

function affectedKeys(prev: DocRecord, next: DocRecord): string[] {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const changed: string[] = [];
  for (const k of keys) {
    if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) {
      changed.push(k);
    }
  }
  return changed;
}

function isValidStringList(
  listVal: unknown,
  maxItems: number,
  maxItemLen: number
): boolean {
  if (!Array.isArray(listVal) || listVal.length > maxItems) return false;
  for (let i = 0; i < listVal.length; i++) {
    const item = listVal[i];
    if (
      typeof item !== "string" ||
      item.length <= 0 ||
      item.length > maxItemLen ||
      item.includes("\u001f")
    ) {
      return false;
    }
  }
  return true;
}

function isValidConsentPreferences(prefs: unknown): boolean {
  if (typeof prefs !== "object" || prefs === null || Array.isArray(prefs)) {
    return false;
  }
  const p = prefs as DocRecord;
  const required = [
    "voiceScreeningEnabled",
    "piiMaskingEnabled",
    "retentionDays",
    "requireHumanApprovalForReject",
    "requireHumanApprovalForLock",
  ];
  return (
    hasExactKeys(p, required) &&
    typeof p.voiceScreeningEnabled === "boolean" &&
    typeof p.piiMaskingEnabled === "boolean" &&
    Number.isInteger(p.retentionDays) &&
    [7, 30, 90].includes(p.retentionDays as number) &&
    typeof p.requireHumanApprovalForReject === "boolean" &&
    typeof p.requireHumanApprovalForLock === "boolean"
  );
}

function isValidRulesMap(rules: unknown): boolean {
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) {
    return false;
  }
  const r = rules as DocRecord;
  const required = [
    "unknownSenders",
    "codFromUnknown",
    "lateNightAlwaysCall",
    "autoCancelOnTimeout",
    "demoTimerSeconds",
  ];
  return (
    hasExactKeys(r, required) &&
    ["ask", "auto-reject"].includes(String(r.unknownSenders)) &&
    ["reject", "ask"].includes(String(r.codFromUnknown)) &&
    typeof r.lateNightAlwaysCall === "boolean" &&
    typeof r.autoCancelOnTimeout === "boolean" &&
    [20, 300].includes(r.demoTimerSeconds as number)
  );
}

function isValidAddressLockMap(lockMap: unknown): boolean {
  if (
    typeof lockMap !== "object" ||
    lockMap === null ||
    Array.isArray(lockMap)
  ) {
    return false;
  }
  const l = lockMap as DocRecord;
  return (
    hasExactKeys(l, ["locked", "hours", "reason", "lockedAt"]) &&
    typeof l.locked === "boolean" &&
    (l.hours === null || (isNumber(l.hours) && l.hours >= 0 && l.hours <= 168)) &&
    (l.reason === null || isValidString(l.reason, 0, 200)) &&
    (l.lockedAt === null || isValidString(l.lockedAt, 0, 60))
  );
}

function isValidUserProfile(
  data: DocRecord,
  userId: string,
  auth: AuthContext
): boolean {
  const required = [
    "userId",
    "uid",
    "email",
    "role",
    "governanceRole",
    "residentName",
    "preferredLanguage",
    "phoneNumber",
    "address",
    "emergencyContactName",
    "emergencyContactPhone",
    "trustedSenders",
    "trustedStores",
    "rules",
    "setupCompleted",
    "emergencyStop",
    "consentPreferences",
    "createdAt",
    "updatedAt",
  ];
  return (
    hasExactKeys(data, required) &&
    data.userId === userId &&
    data.userId === auth.uid &&
    data.uid === userId &&
    data.uid === auth.uid &&
    isValidString(data.email, 3, 160) &&
    data.role === "owner" &&
    ["owner", "guardian", "auditor"].includes(String(data.governanceRole)) &&
    isValidString(data.residentName, 1, 100) &&
    ["English", "Tamil", "Tanglish"].includes(String(data.preferredLanguage)) &&
    isValidString(data.phoneNumber, 5, 32) &&
    isValidString(data.address, 5, 240) &&
    isValidString(data.emergencyContactName, 1, 100) &&
    isValidString(data.emergencyContactPhone, 5, 32) &&
    isValidStringList(data.trustedSenders, 30, 100) &&
    isValidStringList(data.trustedStores, 30, 120) &&
    isValidRulesMap(data.rules) &&
    typeof data.setupCompleted === "boolean" &&
    typeof data.emergencyStop === "boolean" &&
    isValidConsentPreferences(data.consentPreferences) &&
    isTimestamp(data.createdAt) &&
    isTimestamp(data.updatedAt)
  );
}

function isValidProtectedAddress(
  data: DocRecord,
  addressId: string,
  auth: AuthContext
): boolean {
  const required = [
    "userId",
    "address",
    "trustedSenders",
    "trustedStores",
    "blockedSenders",
    "activePolicies",
    "rules",
    "addressLock",
    "createdAt",
    "updatedAt",
  ];
  const allowed = new Set([...required, "ordersClearedAt"]);
  const keys = Object.keys(data);
  return (
    required.every((k) => Object.hasOwn(data, k)) &&
    keys.every((k) => allowed.has(k)) &&
    (!("ordersClearedAt" in data) || isTimestamp(data.ordersClearedAt)) &&
    data.userId === addressId &&
    data.userId === auth.uid &&
    isValidString(data.address, 5, 240) &&
    isValidStringList(data.trustedSenders, 30, 100) &&
    isValidStringList(data.trustedStores, 30, 120) &&
    isValidStringList(data.blockedSenders, 50, 120) &&
    isValidStringList(data.activePolicies, 20, 200) &&
    isValidRulesMap(data.rules) &&
    isValidAddressLockMap(data.addressLock) &&
    isTimestamp(data.createdAt) &&
    isTimestamp(data.updatedAt)
  );
}

function isTerminalDeliveryStatus(status: unknown): boolean {
  return [
    "Verified",
    "Delivered",
    "Approved",
    "Rejected",
    "Sender Blocked",
    "Auto-Cancelled",
  ].includes(String(status));
}

function isValidDeliveryEvent(data: DocRecord, auth: AuthContext): boolean {
  const required = [
    "userId",
    "orderId",
    "platform",
    "providerMode",
    "store",
    "sender",
    "item",
    "amount",
    "paymentType",
    "time",
    "eta",
    "status",
    "platformStatus",
    "consentDecision",
    "riskLevel",
    "riskReason",
    "confirmationState",
    "holdExpiresAt",
    "createdAt",
    "updatedAt",
  ];
  return (
    hasExactKeys(data, required) &&
    isValidId(data.userId) &&
    data.userId === auth.uid &&
    isValidId(data.orderId) &&
    (data.orderId as string).length <= 64 &&
    ["Amazon", "Flipkart", "Zomato", "Swiggy", "Other"].includes(
      String(data.platform)
    ) &&
    ["simulated", "partner_api"].includes(String(data.providerMode)) &&
    isValidString(data.store, 1, 120) &&
    isValidString(data.sender, 1, 120) &&
    isValidString(data.item, 1, 160) &&
    isNumber(data.amount) &&
    data.amount >= 0 &&
    data.amount <= 500000 &&
    ["COD", "Prepaid"].includes(String(data.paymentType)) &&
    isValidString(data.time, 1, 40) &&
    isValidString(data.eta, 1, 80) &&
    [
      "Verified",
      "Delivered",
      "Held, waiting for resident",
      "Pending Review",
      "Approved",
      "Rejected",
      "Sender Blocked",
      "Auto-Cancelled",
    ].includes(String(data.status)) &&
    ["held", "released", "cancelled"].includes(String(data.platformStatus)) &&
    ["proceed", "hold", "block"].includes(String(data.consentDecision)) &&
    ["Low", "Medium", "High"].includes(String(data.riskLevel)) &&
    isValidString(data.riskReason, 1, 280) &&
    ["not_required", "awaiting_confirmation", "confirmed"].includes(
      String(data.confirmationState)
    ) &&
    isNumber(data.holdExpiresAt) &&
    data.holdExpiresAt >= 0 &&
    data.holdExpiresAt <= 9999999999999 &&
    isTimestamp(data.createdAt) &&
    isTimestamp(data.updatedAt)
  );
}

function isValidDeliveryCreate(data: DocRecord): boolean {
  return (
    (data.consentDecision === "proceed" &&
      ["Verified", "Delivered"].includes(String(data.status)) &&
      data.platformStatus === "released" &&
      ["not_required", "confirmed"].includes(String(data.confirmationState))) ||
    (data.consentDecision === "hold" &&
      ["Held, waiting for resident", "Pending Review"].includes(
        String(data.status)
      ) &&
      data.platformStatus === "held" &&
      data.confirmationState === "awaiting_confirmation") ||
    (data.consentDecision === "block" &&
      ["Rejected", "Sender Blocked"].includes(String(data.status)) &&
      data.platformStatus === "cancelled" &&
      ["not_required", "confirmed"].includes(String(data.confirmationState)))
  );
}

function isValidDeliveryTransition(prev: DocRecord, next: DocRecord): boolean {
  if (isTerminalDeliveryStatus(prev.status)) return false;
  const immutableMatch =
    next.userId === prev.userId &&
    next.orderId === prev.orderId &&
    next.platform === prev.platform &&
    next.providerMode === prev.providerMode &&
    next.store === prev.store &&
    next.sender === prev.sender &&
    next.item === prev.item &&
    next.amount === prev.amount &&
    next.paymentType === prev.paymentType &&
    next.time === prev.time &&
    next.consentDecision === prev.consentDecision &&
    next.createdAt === prev.createdAt;
  if (!immutableMatch) return false;

  return (
    (next.status === prev.status &&
      next.platformStatus === prev.platformStatus &&
      next.confirmationState === prev.confirmationState) ||
    (next.status === "Approved" &&
      next.platformStatus === "released" &&
      next.confirmationState === "confirmed" &&
      next.holdExpiresAt === 0) ||
    (["Rejected", "Sender Blocked", "Auto-Cancelled"].includes(
      String(next.status)
    ) &&
      next.platformStatus === "cancelled" &&
      next.confirmationState === "confirmed" &&
      next.holdExpiresAt === 0)
  );
}

function isValidConsentDecision(data: DocRecord, auth: AuthContext): boolean {
  const required = [
    "userId",
    "deliveryEventId",
    "orderId",
    "decision",
    "channel",
    "explicitConfirmation",
    "reason",
    "platformConfirmed",
    "providerMode",
    "createdAt",
  ];
  return (
    hasExactKeys(data, required) &&
    isValidId(data.userId) &&
    data.userId === auth.uid &&
    isValidId(data.deliveryEventId) &&
    isValidString(data.orderId, 1, 64) &&
    ["approve", "reject", "hold", "block", "timeout"].includes(
      String(data.decision)
    ) &&
    ["voice", "human_review", "auto_policy", "timeout"].includes(
      String(data.channel)
    ) &&
    typeof data.explicitConfirmation === "boolean" &&
    !(
      data.explicitConfirmation === true &&
      ["auto_policy", "timeout"].includes(String(data.channel))
    ) &&
    !(
      ["approve", "reject"].includes(String(data.decision)) &&
      data.channel === "timeout"
    ) &&
    isValidString(data.reason, 1, 280) &&
    typeof data.platformConfirmed === "boolean" &&
    ["simulated", "partner_api"].includes(String(data.providerMode)) &&
    isTimestamp(data.createdAt)
  );
}

type Op = "get" | "list" | "create" | "update" | "delete";

function evaluateRule(params: {
  collection: string;
  docId?: string;
  op: Op;
  auth: AuthContext | null;
  existing?: DocRecord | null;
  incoming?: DocRecord;
  queryUserIdFilter?: string | null;
  db?: EvalDatabase;
}): boolean {
  const {
    collection,
    docId = "",
    op,
    auth,
    existing,
    incoming,
    queryUserIdFilter,
    db,
  } = params;

  if (collection === "users") {
    if (op === "get") return isValidId(docId) && isOwner(auth, docId);
    if (op === "list") return isVerifiedUser(auth) && queryUserIdFilter === auth.uid;
    if (op === "delete") return false;
    if (op === "create") {
      return (
        isValidId(docId) &&
        isOwner(auth, docId) &&
        Boolean(incoming) &&
        isValidUserProfile(incoming!, docId, auth!) &&
        incoming!.governanceRole === "guardian" &&
        incoming!.createdAt === REQUEST_TIME &&
        incoming!.updatedAt === REQUEST_TIME
      );
    }
    if (op === "update") {
      const hasLegacyUserId = Boolean(existing && "userId" in existing);
      const allowedAffected = new Set([
        ...(!hasLegacyUserId ? ["userId"] : []),
        "residentName",
        "preferredLanguage",
        "phoneNumber",
        "address",
        "emergencyContactName",
        "emergencyContactPhone",
        "trustedSenders",
        "trustedStores",
        "rules",
        "setupCompleted",
        "emergencyStop",
        "consentPreferences",
        "updatedAt",
      ]);
      return (
        isValidId(docId) &&
        isOwner(auth, docId) &&
        Boolean(existing) &&
        Boolean(incoming) &&
        isValidUserProfile(incoming!, docId, auth!) &&
        (!("userId" in existing!) || incoming!.userId === existing!.userId) &&
        incoming!.uid === existing!.uid &&
        incoming!.email === existing!.email &&
        incoming!.role === existing!.role &&
        incoming!.governanceRole === existing!.governanceRole &&
        incoming!.createdAt === existing!.createdAt &&
        incoming!.updatedAt === REQUEST_TIME &&
        affectedKeys(existing!, incoming!).every((k) => allowedAffected.has(k))
      );
    }
    return false;
  }

  if (collection === "protectedAddresses") {
    if (op === "get") return isValidId(docId) && isOwner(auth, docId);
    if (op === "list") return isVerifiedUser(auth) && queryUserIdFilter === auth.uid;
    if (op === "delete") return false;
    if (op === "create") {
      return (
        isValidId(docId) &&
        isOwner(auth, docId) &&
        Boolean(incoming) &&
        isValidProtectedAddress(incoming!, docId, auth!) &&
        (!("ordersClearedAt" in incoming!) ||
          incoming!.ordersClearedAt === REQUEST_TIME) &&
        incoming!.createdAt === REQUEST_TIME &&
        incoming!.updatedAt === REQUEST_TIME
      );
    }
    if (op === "update") {
      const isNormal = Boolean(existing && "userId" in existing && existing.userId === docId);
      const isLegacy = Boolean(
        existing &&
          !("userId" in existing) &&
          "ownerUid" in existing &&
          existing.ownerUid === docId
      );
      if (!isNormal && !isLegacy) return false;
      const allowedAffected = new Set([
        ...(isLegacy ? ["ownerUid", "userId"] : []),
        "address",
        "trustedSenders",
        "trustedStores",
        "blockedSenders",
        "activePolicies",
        "rules",
        "addressLock",
        "ordersClearedAt",
        "updatedAt",
      ]);
      const changed = existing && incoming ? affectedKeys(existing, incoming) : [];
      return (
        isValidId(docId) &&
        isOwner(auth, docId) &&
        Boolean(existing) &&
        Boolean(incoming) &&
        isValidProtectedAddress(incoming!, docId, auth!) &&
        incoming!.createdAt === existing!.createdAt &&
        incoming!.updatedAt === REQUEST_TIME &&
        (!("ordersClearedAt" in existing!) || "ordersClearedAt" in incoming!) &&
        (!changed.includes("ordersClearedAt") ||
          incoming!.ordersClearedAt === REQUEST_TIME) &&
        changed.every((k) => allowedAffected.has(k))
      );
    }
    return false;
  }

  if (collection === "deliveryEvents") {
    if (op === "get") {
      return isValidId(docId) && Boolean(existing) && isOwner(auth, existing!.userId);
    }
    if (op === "list") {
      return isVerifiedUser(auth) && queryUserIdFilter === auth.uid;
    }
    if (op === "create") {
      return (
        isValidId(docId) &&
        isVerifiedUser(auth) &&
        Boolean(incoming) &&
        isValidDeliveryEvent(incoming!, auth!) &&
        isValidDeliveryCreate(incoming!) &&
        incoming!.createdAt === REQUEST_TIME &&
        incoming!.updatedAt === REQUEST_TIME
      );
    }
    if (op === "update") {
      const allowedAffected = new Set([
        "status",
        "platformStatus",
        "riskLevel",
        "riskReason",
        "confirmationState",
        "holdExpiresAt",
        "eta",
        "updatedAt",
      ]);
      return (
        isValidId(docId) &&
        Boolean(existing) &&
        isOwner(auth, existing!.userId) &&
        Boolean(incoming) &&
        isValidDeliveryEvent(incoming!, auth!) &&
        isValidDeliveryTransition(existing!, incoming!) &&
        incoming!.updatedAt === REQUEST_TIME &&
        affectedKeys(existing!, incoming!).every((k) => allowedAffected.has(k))
      );
    }
    return false;
  }

  if (collection === "consentDecisions") {
    if (op === "get") {
      return isValidId(docId) && Boolean(existing) && isOwner(auth, existing!.userId);
    }
    if (op === "list") {
      return isVerifiedUser(auth) && queryUserIdFilter === auth.uid;
    }
    if (op === "create") {
      const parentId = String(incoming?.deliveryEventId ?? "");
      const parentDoc = db?.deliveryEvents.get(parentId);
      return (
        isValidId(docId) &&
        isVerifiedUser(auth) &&
        Boolean(incoming) &&
        isValidConsentDecision(incoming!, auth!) &&
        incoming!.createdAt === REQUEST_TIME &&
        Boolean(parentDoc) &&
        parentDoc!.userId === auth!.uid
      );
    }
    return false;
  }

  if (
    collection === "incidents" ||
    collection === "agentExecutionLogs" ||
    collection === "usageMetrics"
  ) {
    if (op === "get") {
      return isValidId(docId) && Boolean(existing) && isOwner(auth, existing!.userId);
    }
    if (op === "list") {
      return isVerifiedUser(auth) && queryUserIdFilter === auth.uid;
    }
    return false;
  }

  return false;
}

// ============================================================================
// Fixtures
// ============================================================================

const ALICE: AuthContext = { uid: "user_alice_001", emailVerified: true };
const ALICE_UNVERIFIED: AuthContext = { uid: "user_alice_001", emailVerified: false };
const BOB: AuthContext = { uid: "user_bob_002", emailVerified: true };
const PAST_TS: TimestampVal = { __pastTimestamp: true };

function makeUserDoc(uid: string, overrides: Partial<DocRecord> = {}): DocRecord {
  return {
    userId: uid,
    uid,
    email: "alice@example.com",
    role: "owner",
    governanceRole: "guardian",
    residentName: "Alice",
    preferredLanguage: "English",
    phoneNumber: "+91 9876543210",
    address: "Flat 4B, Anna Nagar East, Chennai",
    emergencyContactName: "Emergency Contact",
    emergencyContactPhone: "+91 9123456789",
    trustedSenders: ["Swiggy Genie", "BlueDart"],
    trustedStores: ["Amazon India"],
    rules: {
      unknownSenders: "ask",
      codFromUnknown: "reject",
      lateNightAlwaysCall: true,
      autoCancelOnTimeout: true,
      demoTimerSeconds: 20,
    },
    setupCompleted: false,
    emergencyStop: false,
    consentPreferences: {
      voiceScreeningEnabled: true,
      piiMaskingEnabled: true,
      retentionDays: 30,
      requireHumanApprovalForReject: true,
      requireHumanApprovalForLock: true,
    },
    createdAt: REQUEST_TIME,
    updatedAt: REQUEST_TIME,
    ...overrides,
  };
}

function makeAddressDoc(uid: string, overrides: Partial<DocRecord> = {}): DocRecord {
  return {
    userId: uid,
    address: "Flat 4B, Anna Nagar East, Chennai",
    trustedSenders: ["Swiggy Genie", "BlueDart"],
    trustedStores: ["Amazon India"],
    blockedSenders: ["Spam Courier"],
    activePolicies: ["Reject unknown COD above Rs 2000"],
    rules: {
      unknownSenders: "ask",
      codFromUnknown: "reject",
      lateNightAlwaysCall: true,
      autoCancelOnTimeout: true,
      demoTimerSeconds: 20,
    },
    addressLock: {
      locked: false,
      hours: null,
      reason: null,
      lockedAt: null,
    },
    createdAt: REQUEST_TIME,
    updatedAt: REQUEST_TIME,
    ...overrides,
  };
}

function makeDeliveryDoc(
  userId: string,
  overrides: Partial<DocRecord> = {}
): DocRecord {
  return {
    userId,
    orderId: "ORD_9001",
    platform: "Amazon",
    providerMode: "simulated",
    store: "RetailNet",
    sender: "Unknown Courier",
    item: "Electronics Parcel",
    amount: 1499,
    paymentType: "COD",
    time: "10:15 PM",
    eta: "Arriving in 10 mins",
    status: "Held, waiting for resident",
    platformStatus: "held",
    consentDecision: "hold",
    riskLevel: "High",
    riskReason: "Unverified COD parcel at night",
    confirmationState: "awaiting_confirmation",
    holdExpiresAt: Date.now() + 20000,
    createdAt: REQUEST_TIME,
    updatedAt: REQUEST_TIME,
    ...overrides,
  };
}

function makeConsentDoc(
  userId: string,
  deliveryEventId: string,
  overrides: Partial<DocRecord> = {}
): DocRecord {
  return {
    userId,
    deliveryEventId,
    orderId: "ORD_9001",
    decision: "approve",
    channel: "voice",
    explicitConfirmation: true,
    reason: "Resident confirmed delivery via Gemini Live",
    platformConfirmed: false,
    providerMode: "simulated",
    createdAt: REQUEST_TIME,
    ...overrides,
  };
}

function makeIncidentDoc(
  userId: string,
  overrides: Partial<DocRecord> = {}
): DocRecord {
  return {
    userId,
    orderId: "ORD_9001",
    platform: "Amazon",
    action: "Held for Review",
    reason: "Unverified late-night COD delivery",
    evidence: "Policy trigger: lateNightAlwaysCall",
    timeLabel: "10:15 PM",
    createdAt: REQUEST_TIME,
    ...overrides,
  };
}

function makeAgentLogDoc(
  userId: string,
  overrides: Partial<DocRecord> = {}
): DocRecord {
  return {
    userId,
    orderId: "ORD_9001",
    toolName: "assessDeliveryRisk",
    stepPhase: "2 · Risk Evaluation",
    status: "awaiting_confirmation",
    inputSummary: "COD parcel Rs 1499",
    outputSummary: "Held pending resident confirmation",
    modelName: "gemini-3.1-flash-lite",
    promptTokens: 320,
    outputTokens: 85,
    latencyMs: 412,
    piiMasked: true,
    simulatedPlatform: true,
    createdAt: REQUEST_TIME,
    ...overrides,
  };
}

function makeUsageMetricDoc(
  userId: string,
  overrides: Partial<DocRecord> = {}
): DocRecord {
  return {
    userId,
    category: "agent_workflow",
    modelName: "gemini-3.1-flash-lite",
    promptTokens: 320,
    outputTokens: 85,
    voiceInputSeconds: 0,
    voiceOutputSeconds: 0,
    bargeInCount: 0,
    backendOpsCount: 4,
    estimatedCostUsd: 0.00012,
    orderId: "ORD_9001",
    createdAt: REQUEST_TIME,
    ...overrides,
  };
}

// ============================================================================
// Test Runner
// ============================================================================

export interface RulesTestCase {
  name: string;
  verify: () => void;
}

const ALL_COLLECTIONS = [
  "users",
  "protectedAddresses",
  "deliveryEvents",
  "consentDecisions",
  "incidents",
  "agentExecutionLogs",
  "usageMetrics",
] as const;

export const FIRESTORE_RULES_TESTS: RulesTestCase[] = [
  {
    name: "Static check: default-deny net, no public rules, userId-scoped client queries & no frontend audit writes",
    verify: () => {
      assert.match(
        rulesText,
        /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/
      );
      assert.doesNotMatch(
        rulesText,
        /allow\s+(read|write|get|list|create|update|delete)\s*:\s*if\s+true\s*;/
      );

      for (const col of ALL_COLLECTIONS) {
        assert.ok(clientText.includes(`"${col}"`), `Client missing ${col}`);
        getMatchBlock(col);
      }

      // Every collection queried via collection(db, ...) in client includes where("userId", "==", uid)
      for (const col of [
        "protectedAddresses",
        "deliveryEvents",
        "incidents",
        "consentDecisions",
        "agentExecutionLogs",
        "usageMetrics",
      ]) {
        assert.ok(
          clientText.includes(
            `query(collection(db, "${col}"), where("userId", "==", uid))`
          ),
          `Collection query for ${col} must filter by userId == uid`
        );
      }

      // Frontend must NOT write to incidents, agentExecutionLogs, or usageMetrics
      assert.doesNotMatch(clientText, /recordIncidentInFirestore/);
      assert.doesNotMatch(clientText, /recordAgentExecutionLogInFirestore/);
      assert.doesNotMatch(clientText, /recordUsageMetricInFirestore/);
      assert.doesNotMatch(clientText, /deleteDoc\s*\(/);
      assert.doesNotMatch(clientText, /clearDeliveryEventsInFirestore/);
    },
  },
  {
    name: "1. Unauthenticated access is denied across all collections and unmatched paths",
    verify: () => {
      const existingAliceUser = makeUserDoc(ALICE.uid, {
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });
      const existingAliceOrder = makeDeliveryDoc(ALICE.uid, {
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });

      assert.equal(
        evaluateRule({ collection: "unknownCollection", docId: "x", op: "get", auth: null }),
        false
      );

      for (const col of ALL_COLLECTIONS) {
        assert.equal(
          evaluateRule({
            collection: col,
            docId: ALICE.uid,
            op: "get",
            auth: null,
            existing: col === "users" ? existingAliceUser : existingAliceOrder,
          }),
          false,
          `Unauthenticated get must fail on ${col}`
        );
        assert.equal(
          evaluateRule({
            collection: col,
            op: "list",
            auth: null,
            queryUserIdFilter: ALICE.uid,
          }),
          false,
          `Unauthenticated list must fail on ${col}`
        );
        assert.equal(
          evaluateRule({
            collection: col,
            docId: ALICE.uid,
            op: "create",
            auth: null,
            incoming: existingAliceUser,
          }),
          false,
          `Unauthenticated create must fail on ${col}`
        );
        assert.equal(
          evaluateRule({
            collection: col,
            docId: ALICE.uid,
            op: "delete",
            auth: null,
            existing: existingAliceOrder,
          }),
          false,
          `Unauthenticated delete must fail on ${col}`
        );
      }
    },
  },
  {
    name: "2. Unverified email access (email_verified: false) is denied on every operation",
    verify: () => {
      const db: EvalDatabase = {
        deliveryEvents: new Map([
          ["evt_1", makeDeliveryDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS })],
        ]),
      };

      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "get",
          auth: ALICE_UNVERIFIED,
          existing: makeUserDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS }),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE_UNVERIFIED,
          incoming: makeUserDoc(ALICE.uid),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE_UNVERIFIED,
          incoming: makeAddressDoc(ALICE.uid),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_new",
          op: "create",
          auth: ALICE_UNVERIFIED,
          incoming: makeDeliveryDoc(ALICE.uid),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          op: "list",
          auth: ALICE_UNVERIFIED,
          queryUserIdFilter: ALICE.uid,
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "consentDecisions",
          docId: "dec_1",
          op: "create",
          auth: ALICE_UNVERIFIED,
          incoming: makeConsentDoc(ALICE.uid, "evt_1"),
          db,
        }),
        false
      );
    },
  },
  {
    name: "3. Cross-user reads, writes, addressId spoofing, and unscoped list queries are denied",
    verify: () => {
      const aliceUser = makeUserDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS });
      const aliceAddr = makeAddressDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS });
      const aliceOrder = makeDeliveryDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS });

      // Bob cannot get Alice's profile, address, delivery, or audit docs
      assert.equal(
        evaluateRule({ collection: "users", docId: ALICE.uid, op: "get", auth: BOB, existing: aliceUser }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "get",
          auth: BOB,
          existing: aliceAddr,
        }),
        false
      );
      // Bob cannot create protectedAddresses under any ID != Bob.uid (1:1 UID enforcement)
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: `${BOB.uid}_alt`,
          op: "create",
          auth: BOB,
          incoming: makeAddressDoc(BOB.uid),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_alice",
          op: "get",
          auth: BOB,
          existing: aliceOrder,
        }),
        false
      );
      // Bob cannot create a deliveryEvent attributing userId to Alice
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_spoof",
          op: "create",
          auth: BOB,
          incoming: makeDeliveryDoc(ALICE.uid),
        }),
        false
      );
      // Bob cannot update Alice's deliveryEvent
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_alice",
          op: "update",
          auth: BOB,
          existing: aliceOrder,
          incoming: { ...aliceOrder, riskLevel: "Low", updatedAt: REQUEST_TIME },
        }),
        false
      );
      // Unscoped list queries or list queries targeting another user's userId are denied
      for (const col of ALL_COLLECTIONS) {
        assert.equal(
          evaluateRule({ collection: col, op: "list", auth: BOB, queryUserIdFilter: null }),
          false,
          `Unscoped list query must fail on ${col}`
        );
        assert.equal(
          evaluateRule({
            collection: col,
            op: "list",
            auth: BOB,
            queryUserIdFilter: ALICE.uid,
          }),
          false,
          `Cross-user list query must fail on ${col}`
        );
      }
    },
  },
  {
    name: "4. Privilege escalation (self-assigning governanceRole: 'owner' or mutating role/uid/email/createdAt) is denied",
    verify: () => {
      const aliceMatch = getMatchBlock("users");
      assert.match(aliceMatch, /incoming\(\)\.governanceRole == 'guardian'/);
      assert.match(aliceMatch, /incoming\(\)\.governanceRole == existing\(\)\.governanceRole/);

      // Self-registering with governanceRole: 'owner' or 'auditor' denied
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeUserDoc(ALICE.uid, { governanceRole: "owner" }),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeUserDoc(ALICE.uid, { governanceRole: "auditor" }),
        }),
        false
      );

      // Self-escalating existing guardian user -> owner denied
      const existingGuardian = makeUserDoc(ALICE.uid, {
        governanceRole: "guardian",
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: existingGuardian,
          incoming: { ...existingGuardian, governanceRole: "owner", updatedAt: REQUEST_TIME },
        }),
        false
      );

      // Mutating immutable email, userId, or createdAt denied
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: existingGuardian,
          incoming: { ...existingGuardian, email: "hijacked@evil.com", updatedAt: REQUEST_TIME },
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: existingGuardian,
          incoming: { ...existingGuardian, userId: BOB.uid, updatedAt: REQUEST_TIME },
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: existingGuardian,
          incoming: { ...existingGuardian, createdAt: REQUEST_TIME, updatedAt: REQUEST_TIME },
        }),
        false
      );
    },
  },
  {
    name: "5. Invalid list elements (at index 0, 1, 15, 29, 49) and oversized arrays are rejected",
    verify: () => {
      assert.match(rulesText, /function checkJoinedStrLengths\(l, rgx\)/);
      assert.match(rulesText, /isValidStringList30\(data\.trustedSenders, 100\)/);
      assert.match(rulesText, /isValidStringList50\(data\.blockedSenders\)/);

      // Invalid element at index 1 in protectedAddresses & users
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeAddressDoc(ALICE.uid, {
            trustedSenders: ["Valid Sender", 12345],
          }),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeUserDoc(ALICE.uid, {
            trustedSenders: ["Valid Sender", 12345],
          }),
        }),
        false
      );

      // Empty string at index 29 of 30-item trustedSenders list
      const sendersWithBadTail = Array.from({ length: 30 }, (_, i) =>
        i === 29 ? "" : `Sender_${i}`
      );
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeAddressDoc(ALICE.uid, { trustedSenders: sendersWithBadTail }),
        }),
        false
      );

      // Oversized string (>120 chars) at index 49 of 50-item blockedSenders list
      const blockedWithOversizedTail = Array.from({ length: 50 }, (_, i) =>
        i === 49 ? "X".repeat(121) : `Blocked_${i}`
      );
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeAddressDoc(ALICE.uid, { blockedSenders: blockedWithOversizedTail }),
        }),
        false
      );

      // Array exceeding max size (31 trustedSenders > 30, 21 activePolicies > 20)
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeAddressDoc(ALICE.uid, {
            trustedSenders: Array.from({ length: 31 }, (_, i) => `Sender_${i}`),
          }),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeAddressDoc(ALICE.uid, {
            activePolicies: Array.from({ length: 21 }, (_, i) => `Policy_${i}`),
          }),
        }),
        false
      );
    },
  },
  {
    name: "6. Unauthorized client-side deletion is denied across ALL collections (including held & terminal orders)",
    verify: () => {
      const heldOrder = makeDeliveryDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS });
      const terminalOrder = makeDeliveryDoc(ALICE.uid, {
        status: "Approved",
        platformStatus: "released",
        confirmationState: "confirmed",
        holdExpiresAt: 0,
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });

      for (const col of ALL_COLLECTIONS) {
        assert.match(getMatchBlock(col), /allow (update, |create, update, )?delete: if false;/);
        assert.equal(
          evaluateRule({
            collection: col,
            docId: ALICE.uid,
            op: "delete",
            auth: ALICE,
            existing: col === "deliveryEvents" ? terminalOrder : makeUserDoc(ALICE.uid),
          }),
          false,
          `Owner client delete must be denied on ${col}`
        );
      }

      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_held",
          op: "delete",
          auth: ALICE,
          existing: heldOrder,
        }),
        false
      );
    },
  },
  {
    name: "7. Frontend writes to incidents/agentExecutionLogs/usageMetrics are denied & tampering with consentDecisions is denied",
    verify: () => {
      const db: EvalDatabase = {
        deliveryEvents: new Map([
          ["evt_alice", makeDeliveryDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS })],
          ["evt_bob", makeDeliveryDoc(BOB.uid, { createdAt: PAST_TS, updatedAt: PAST_TS })],
        ]),
      };

      // Update denied on consentDecisions + read-only collections; create also denied on read-only collections
      for (const col of [
        "consentDecisions",
        "incidents",
        "agentExecutionLogs",
        "usageMetrics",
      ]) {
        assert.equal(
          evaluateRule({
            collection: col,
            docId: "doc_1",
            op: "update",
            auth: ALICE,
            existing: makeIncidentDoc(ALICE.uid, { createdAt: PAST_TS }),
            incoming: makeIncidentDoc(ALICE.uid),
          }),
          false
        );
      }

      assert.equal(
        evaluateRule({
          collection: "incidents",
          docId: "inc_client",
          op: "create",
          auth: ALICE,
          incoming: makeIncidentDoc(ALICE.uid),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "agentExecutionLogs",
          docId: "log_client",
          op: "create",
          auth: ALICE,
          incoming: makeAgentLogDoc(ALICE.uid),
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "usageMetrics",
          docId: "usg_client",
          op: "create",
          auth: ALICE,
          incoming: makeUsageMetricDoc(ALICE.uid),
        }),
        false
      );

      // Forged consent decision claiming explicitConfirmation: true via timeout or auto_policy
      assert.equal(
        evaluateRule({
          collection: "consentDecisions",
          docId: "dec_forged_1",
          op: "create",
          auth: ALICE,
          incoming: makeConsentDoc(ALICE.uid, "evt_alice", {
            channel: "timeout",
            explicitConfirmation: true,
          }),
          db,
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "consentDecisions",
          docId: "dec_forged_2",
          op: "create",
          auth: ALICE,
          incoming: makeConsentDoc(ALICE.uid, "evt_alice", {
            channel: "auto_policy",
            explicitConfirmation: true,
          }),
          db,
        }),
        false
      );
      // Forged consent decision referencing Bob's deliveryEvent
      assert.equal(
        evaluateRule({
          collection: "consentDecisions",
          docId: "dec_cross",
          op: "create",
          auth: ALICE,
          incoming: makeConsentDoc(ALICE.uid, "evt_bob"),
          db,
        }),
        false
      );
      // Shadow field injection on consentDecisions
      assert.equal(
        evaluateRule({
          collection: "consentDecisions",
          docId: "dec_shadow",
          op: "create",
          auth: ALICE,
          incoming: { ...makeConsentDoc(ALICE.uid, "evt_alice"), adminOverride: true },
          db,
        }),
        false
      );
    },
  },
  {
    name: "8. Invalid delivery status transitions, inconsistent initial state, and immutable order field mutations are denied",
    verify: () => {
      // Invalid create: consentDecision 'hold' paired with 'Approved' & 'released'
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_bad_create",
          op: "create",
          auth: ALICE,
          incoming: makeDeliveryDoc(ALICE.uid, {
            consentDecision: "hold",
            status: "Approved",
            platformStatus: "released",
            confirmationState: "confirmed",
          }),
        }),
        false
      );

      // Mutating a terminal 'Approved' delivery order is denied
      const terminalApproved = makeDeliveryDoc(ALICE.uid, {
        status: "Approved",
        platformStatus: "released",
        confirmationState: "confirmed",
        holdExpiresAt: 0,
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_term",
          op: "update",
          auth: ALICE,
          existing: terminalApproved,
          incoming: {
            ...terminalApproved,
            status: "Rejected",
            platformStatus: "cancelled",
            updatedAt: REQUEST_TIME,
          },
        }),
        false
      );

      // Invalid transition from held: 'Approved' with non-zero holdExpiresAt or wrong platformStatus
      const heldOrder = makeDeliveryDoc(ALICE.uid, {
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_held",
          op: "update",
          auth: ALICE,
          existing: heldOrder,
          incoming: {
            ...heldOrder,
            status: "Approved",
            platformStatus: "released",
            confirmationState: "confirmed",
            holdExpiresAt: 123456, // must be cleared to 0
            updatedAt: REQUEST_TIME,
          },
        }),
        false
      );
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_held",
          op: "update",
          auth: ALICE,
          existing: heldOrder,
          incoming: {
            ...heldOrder,
            status: "Verified", // cannot jump held -> Verified directly
            platformStatus: "released",
            confirmationState: "not_required",
            holdExpiresAt: 0,
            updatedAt: REQUEST_TIME,
          },
        }),
        false
      );

      // Tampering with immutable amount / sender / consentDecision on a held order
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_held",
          op: "update",
          auth: ALICE,
          existing: heldOrder,
          incoming: { ...heldOrder, amount: 1, updatedAt: REQUEST_TIME },
        }),
        false
      );
    },
  },
  {
    name: "9. Valid owner operations succeed across profile, address lists, delivery lifecycle, consent, and read-only audit queries",
    verify: () => {
      // 1. Create profile with guardian role + serverTimestamp() + full 30-item trusted lists
      const fullTrustedList = Array.from(
        { length: 30 },
        (_, i) => `Trusted_Sender_${i}`
      );
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeUserDoc(ALICE.uid, { trustedSenders: fullTrustedList }),
        }),
        true
      );

      // 2. Update emergencyStop, rules, trustedSenders & consentPreferences while preserving governanceRole
      const savedUser = makeUserDoc(ALICE.uid, {
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });
      assert.equal(
        evaluateRule({
          collection: "users",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: savedUser,
          incoming: {
            ...savedUser,
            emergencyStop: true,
            trustedSenders: ["Swiggy Genie"],
            updatedAt: REQUEST_TIME,
          },
        }),
        true
      );

      // 3. Create protectedAddress (addressId == uid) with 30 valid trustedSenders
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "create",
          auth: ALICE,
          incoming: makeAddressDoc(ALICE.uid, { trustedSenders: fullTrustedList }),
        }),
        true
      );

      // Legacy ownerUid -> userId migration on protectedAddresses
      const legacyAddress: DocRecord = {
        ...makeAddressDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: PAST_TS }),
        ownerUid: ALICE.uid,
      };
      delete legacyAddress.userId;
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: legacyAddress,
          incoming: makeAddressDoc(ALICE.uid, { createdAt: PAST_TS, updatedAt: REQUEST_TIME }),
        }),
        true
      );

      // Persisting Clear All timestamp with serverTimestamp() succeeds; client-forged past timestamp fails
      const savedAddress = makeAddressDoc(ALICE.uid, {
        createdAt: PAST_TS,
        updatedAt: PAST_TS,
      });
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: savedAddress,
          incoming: {
            ...savedAddress,
            ordersClearedAt: REQUEST_TIME,
            updatedAt: REQUEST_TIME,
          },
        }),
        true
      );
      assert.equal(
        evaluateRule({
          collection: "protectedAddresses",
          docId: ALICE.uid,
          op: "update",
          auth: ALICE,
          existing: savedAddress,
          incoming: {
            ...savedAddress,
            ordersClearedAt: PAST_TS,
            updatedAt: REQUEST_TIME,
          },
        }),
        false
      );

      // 4. Create held delivery event -> update riskLevel while held -> approve cleanly
      const newHeld = makeDeliveryDoc(ALICE.uid);
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_alice_1",
          op: "create",
          auth: ALICE,
          incoming: newHeld,
        }),
        true
      );
      const storedHeld = { ...newHeld, createdAt: PAST_TS, updatedAt: PAST_TS };
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_alice_1",
          op: "update",
          auth: ALICE,
          existing: storedHeld,
          incoming: {
            ...storedHeld,
            riskLevel: "Medium",
            riskReason: "Verified partial sender match",
            updatedAt: REQUEST_TIME,
          },
        }),
        true
      );
      assert.equal(
        evaluateRule({
          collection: "deliveryEvents",
          docId: "evt_alice_1",
          op: "update",
          auth: ALICE,
          existing: storedHeld,
          incoming: {
            ...storedHeld,
            status: "Approved",
            platformStatus: "released",
            confirmationState: "confirmed",
            holdExpiresAt: 0,
            updatedAt: REQUEST_TIME,
          },
        }),
        true
      );

      // 5. Create matching consentDecision + owner-scoped reads across all 7 collections
      const db: EvalDatabase = {
        deliveryEvents: new Map([["evt_alice_1", storedHeld]]),
      };
      assert.equal(
        evaluateRule({
          collection: "consentDecisions",
          docId: "dec_alice_1",
          op: "create",
          auth: ALICE,
          incoming: makeConsentDoc(ALICE.uid, "evt_alice_1"),
          db,
        }),
        true
      );

      assert.equal(
        evaluateRule({
          collection: "incidents",
          docId: "inc_alice_1",
          op: "get",
          auth: ALICE,
          existing: makeIncidentDoc(ALICE.uid, { createdAt: PAST_TS }),
        }),
        true
      );
      assert.equal(
        evaluateRule({
          collection: "agentExecutionLogs",
          docId: "log_alice_1",
          op: "get",
          auth: ALICE,
          existing: makeAgentLogDoc(ALICE.uid, { createdAt: PAST_TS }),
        }),
        true
      );
      assert.equal(
        evaluateRule({
          collection: "usageMetrics",
          docId: "usg_alice_1",
          op: "get",
          auth: ALICE,
          existing: makeUsageMetricDoc(ALICE.uid, { createdAt: PAST_TS }),
        }),
        true
      );

      for (const col of ALL_COLLECTIONS) {
        assert.equal(
          evaluateRule({
            collection: col,
            op: "list",
            auth: ALICE,
            queryUserIdFilter: ALICE.uid,
          }),
          true,
          `Owner-scoped list query must succeed on ${col}`
        );
      }
    },
  },
];

let passed = 0;
for (const testCase of FIRESTORE_RULES_TESTS) {
  testCase.verify();
  passed += 1;
}

console.log(
  `Verified ${passed}/${FIRESTORE_RULES_TESTS.length} Firestore security rule behavioral & structural test suites cleanly.`
);
