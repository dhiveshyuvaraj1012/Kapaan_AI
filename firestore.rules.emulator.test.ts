import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
} from "firebase/firestore";

/**
 * Kaapaan AI — Firebase Firestore Emulator Rules Test Suite
 *
 * Strictly targets the local Firestore Emulator using an offline `demo-*`
 * project ID and loads `./firestore.rules` from disk without deploying.
 *
 * Run via: npm run test:rules:emulator
 */

const DEMO_PROJECT_ID = "demo-kaapaan-rules";
if (!DEMO_PROJECT_ID.startsWith("demo-")) {
  throw new Error("Refusing to run emulator tests without a demo-* projectId.");
}

const emulatorHostEnv = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const [emulatorHost, emulatorPortRaw] = emulatorHostEnv.split(":");
const emulatorPort = Number(emulatorPortRaw || 8080);

const rulesPath = path.resolve(import.meta.dirname, "firestore.rules");
const rules = fs.readFileSync(rulesPath, "utf8");

const ALICE_UID = "user_alice_001";
const BOB_UID = "user_bob_002";

function makeUserDoc(uid: string, overrides: Record<string, unknown> = {}) {
  return {
    userId: uid,
    uid,
    email: `${uid}@example.com`,
    role: "owner",
    governanceRole: "guardian",
    residentName: "Alice Resident",
    preferredLanguage: "English",
    phoneNumber: "+91 9876543210",
    address: "Flat 4B, Anna Nagar East, Chennai",
    emergencyContactName: "Household Contact",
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
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeAddressDoc(uid: string, overrides: Record<string, unknown> = {}) {
  return {
    userId: uid,
    address: "Flat 4B, Anna Nagar East, Chennai",
    trustedSenders: ["Swiggy Genie", "BlueDart"],
    trustedStores: ["Amazon India"],
    blockedSenders: ["Spam Courier"],
    activePolicies: ["Hold unknown COD orders"],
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
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeDeliveryDoc(
  userId: string,
  overrides: Record<string, unknown> = {}
) {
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
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeConsentDoc(
  userId: string,
  deliveryEventId: string,
  overrides: Record<string, unknown> = {}
) {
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
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

function makeIncidentDoc(
  userId: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    userId,
    orderId: "ORD_9001",
    platform: "Amazon",
    action: "Held for Review",
    reason: "Unverified late-night COD delivery",
    evidence: "Policy trigger: lateNightAlwaysCall",
    timeLabel: "10:15 PM",
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

function makeAgentLogDoc(
  userId: string,
  overrides: Record<string, unknown> = {}
) {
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
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

function makeUsageMetricDoc(
  userId: string,
  overrides: Record<string, unknown> = {}
) {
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
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

async function run(): Promise<void> {
  setLogLevel("error");

  const testEnv: RulesTestEnvironment = await initializeTestEnvironment({
    projectId: DEMO_PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });

  const tests: Array<{ name: string; fn: () => Promise<void> }> = [
    {
      name: "1. Unauthenticated access is denied across all collections and unmatched paths",
      fn: async () => {
        await testEnv.withSecurityRulesDisabled(async (ctx) => {
          const adminDb = ctx.firestore();
          await setDoc(doc(adminDb, "users", ALICE_UID), makeUserDoc(ALICE_UID));
          await setDoc(
            doc(adminDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "deliveryEvents", "evt_1"),
            makeDeliveryDoc(ALICE_UID)
          );
        });

        const unauthDb = testEnv.unauthenticatedContext().firestore();
        await assertFails(getDoc(doc(unauthDb, "unknownCollection", "doc1")));
        await assertFails(getDoc(doc(unauthDb, "users", ALICE_UID)));
        await assertFails(getDoc(doc(unauthDb, "protectedAddresses", ALICE_UID)));
        await assertFails(getDoc(doc(unauthDb, "deliveryEvents", "evt_1")));
        await assertFails(getDocs(collection(unauthDb, "deliveryEvents")));
        await assertFails(
          setDoc(doc(unauthDb, "users", "anon_1"), makeUserDoc("anon_1"))
        );
        await assertFails(deleteDoc(doc(unauthDb, "deliveryEvents", "evt_1")));
      },
    },
    {
      name: "2. Unverified email access (email_verified: false) is denied",
      fn: async () => {
        const unverifiedDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: false })
          .firestore();

        await assertFails(getDoc(doc(unverifiedDb, "users", ALICE_UID)));
        await assertFails(
          setDoc(doc(unverifiedDb, "users", ALICE_UID), makeUserDoc(ALICE_UID))
        );
        await assertFails(
          setDoc(
            doc(unverifiedDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID)
          )
        );
        await assertFails(
          setDoc(
            doc(unverifiedDb, "deliveryEvents", "evt_unverified"),
            makeDeliveryDoc(ALICE_UID)
          )
        );
        await assertFails(
          getDocs(
            query(
              collection(unverifiedDb, "deliveryEvents"),
              where("userId", "==", ALICE_UID)
            )
          )
        );
      },
    },
    {
      name: "3. Cross-user reads, writes, addressId spoofing, and unscoped list queries are denied",
      fn: async () => {
        await testEnv.withSecurityRulesDisabled(async (ctx) => {
          const adminDb = ctx.firestore();
          await setDoc(doc(adminDb, "users", ALICE_UID), makeUserDoc(ALICE_UID));
          await setDoc(
            doc(adminDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "deliveryEvents", "evt_alice"),
            makeDeliveryDoc(ALICE_UID)
          );
        });

        const bobDb = testEnv
          .authenticatedContext(BOB_UID, { email_verified: true })
          .firestore();

        await assertFails(getDoc(doc(bobDb, "users", ALICE_UID)));
        await assertFails(getDoc(doc(bobDb, "protectedAddresses", ALICE_UID)));
        await assertFails(getDoc(doc(bobDb, "deliveryEvents", "evt_alice")));
        await assertFails(
          setDoc(
            doc(bobDb, "protectedAddresses", `${BOB_UID}_alt`),
            makeAddressDoc(BOB_UID)
          )
        );
        await assertFails(
          setDoc(
            doc(bobDb, "deliveryEvents", "evt_spoof"),
            makeDeliveryDoc(ALICE_UID)
          )
        );
        await assertFails(
          updateDoc(doc(bobDb, "deliveryEvents", "evt_alice"), {
            riskLevel: "Low",
            updatedAt: serverTimestamp(),
          })
        );
        await assertFails(getDocs(collection(bobDb, "users")));
        await assertFails(getDocs(collection(bobDb, "protectedAddresses")));
        await assertFails(getDocs(collection(bobDb, "deliveryEvents")));
        await assertFails(
          getDocs(
            query(
              collection(bobDb, "protectedAddresses"),
              where("userId", "==", ALICE_UID)
            )
          )
        );
        await assertFails(
          getDocs(
            query(
              collection(bobDb, "deliveryEvents"),
              where("userId", "==", ALICE_UID)
            )
          )
        );
      },
    },
    {
      name: "4. Privilege escalation (self-assigning governanceRole: 'owner' or mutating immutable user fields) is denied",
      fn: async () => {
        const aliceDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: true })
          .firestore();

        await assertFails(
          setDoc(
            doc(aliceDb, "users", ALICE_UID),
            makeUserDoc(ALICE_UID, { governanceRole: "owner" })
          )
        );
        await assertFails(
          setDoc(
            doc(aliceDb, "users", ALICE_UID),
            makeUserDoc(ALICE_UID, { governanceRole: "auditor" })
          )
        );

        await assertSucceeds(
          setDoc(doc(aliceDb, "users", ALICE_UID), makeUserDoc(ALICE_UID))
        );

        await assertFails(
          updateDoc(doc(aliceDb, "users", ALICE_UID), {
            governanceRole: "owner",
            updatedAt: serverTimestamp(),
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "users", ALICE_UID), {
            email: "hijacked@evil.com",
            updatedAt: serverTimestamp(),
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "users", ALICE_UID), {
            userId: BOB_UID,
            updatedAt: serverTimestamp(),
          })
        );
      },
    },
    {
      name: "5. Full list-element validation rejects invalid items at index 1, 29, 49 and oversized lists (within expression limit)",
      fn: async () => {
        const aliceDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: true })
          .firestore();

        await assertFails(
          setDoc(
            doc(aliceDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID, { trustedSenders: ["Valid", 12345] })
          )
        );

        const badTail30 = Array.from({ length: 30 }, (_, i) =>
          i === 29 ? "" : `Sender_${i}`
        );
        await assertFails(
          setDoc(
            doc(aliceDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID, { trustedSenders: badTail30 })
          )
        );

        const oversizedTail50 = Array.from({ length: 50 }, (_, i) =>
          i === 49 ? "X".repeat(121) : `Blocked_${i}`
        );
        await assertFails(
          setDoc(
            doc(aliceDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID, { blockedSenders: oversizedTail50 })
          )
        );

        await assertFails(
          setDoc(
            doc(aliceDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID, {
              trustedSenders: Array.from({ length: 31 }, (_, i) => `S_${i}`),
            })
          )
        );

        await assertFails(
          setDoc(
            doc(aliceDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID, { trustedSenders: ["Bad\u001fSender"] })
          )
        );

        const valid30Senders = Array.from({ length: 30 }, (_, i) => `Sender_${i}`);
        const valid30Stores = Array.from({ length: 30 }, (_, i) => `Store_${i}`);
        const valid50Blocked = Array.from({ length: 50 }, (_, i) => `Blocked_${i}`);
        const valid20Policies = Array.from({ length: 20 }, (_, i) => `Policy_${i}`);
        await assertSucceeds(
          setDoc(
            doc(aliceDb, "users", ALICE_UID),
            makeUserDoc(ALICE_UID, {
              trustedSenders: valid30Senders,
              trustedStores: valid30Stores,
            })
          )
        );
        await assertSucceeds(
          setDoc(
            doc(aliceDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID, {
              trustedSenders: valid30Senders,
              trustedStores: valid30Stores,
              blockedSenders: valid50Blocked,
              activePolicies: valid20Policies,
            })
          )
        );
        await assertSucceeds(
          updateDoc(doc(aliceDb, "protectedAddresses", ALICE_UID), {
            userId: ALICE_UID,
            trustedSenders: valid30Senders,
            trustedStores: valid30Stores,
            blockedSenders: valid50Blocked,
            activePolicies: valid20Policies,
            updatedAt: serverTimestamp(),
          })
        );
      },
    },
    {
      name: "6. Client-side deletions are denied across all collections",
      fn: async () => {
        await testEnv.withSecurityRulesDisabled(async (ctx) => {
          const adminDb = ctx.firestore();
          await setDoc(doc(adminDb, "users", ALICE_UID), makeUserDoc(ALICE_UID));
          await setDoc(
            doc(adminDb, "protectedAddresses", ALICE_UID),
            makeAddressDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "deliveryEvents", "evt_held"),
            makeDeliveryDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "deliveryEvents", "evt_term"),
            makeDeliveryDoc(ALICE_UID, {
              status: "Approved",
              platformStatus: "released",
              confirmationState: "confirmed",
              holdExpiresAt: 0,
            })
          );
          await setDoc(
            doc(adminDb, "consentDecisions", "dec_1"),
            makeConsentDoc(ALICE_UID, "evt_term")
          );
          await setDoc(
            doc(adminDb, "incidents", "inc_1"),
            makeIncidentDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "agentExecutionLogs", "log_1"),
            makeAgentLogDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "usageMetrics", "usg_1"),
            makeUsageMetricDoc(ALICE_UID)
          );
        });

        const aliceDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: true })
          .firestore();

        await assertFails(deleteDoc(doc(aliceDb, "users", ALICE_UID)));
        await assertFails(
          deleteDoc(doc(aliceDb, "protectedAddresses", ALICE_UID))
        );
        await assertFails(deleteDoc(doc(aliceDb, "deliveryEvents", "evt_held")));
        await assertFails(deleteDoc(doc(aliceDb, "deliveryEvents", "evt_term")));
        await assertFails(deleteDoc(doc(aliceDb, "consentDecisions", "dec_1")));
        await assertFails(deleteDoc(doc(aliceDb, "incidents", "inc_1")));
        await assertFails(
          deleteDoc(doc(aliceDb, "agentExecutionLogs", "log_1"))
        );
        await assertFails(deleteDoc(doc(aliceDb, "usageMetrics", "usg_1")));
      },
    },
    {
      name: "7. Frontend writes to incidents/agentExecutionLogs/usageMetrics and tampering with consentDecisions are denied",
      fn: async () => {
        await testEnv.withSecurityRulesDisabled(async (ctx) => {
          const adminDb = ctx.firestore();
          await setDoc(
            doc(adminDb, "deliveryEvents", "evt_alice"),
            makeDeliveryDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "deliveryEvents", "evt_bob"),
            makeDeliveryDoc(BOB_UID)
          );
          await setDoc(
            doc(adminDb, "consentDecisions", "dec_existing"),
            makeConsentDoc(ALICE_UID, "evt_alice")
          );
          await setDoc(
            doc(adminDb, "incidents", "inc_existing"),
            makeIncidentDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "agentExecutionLogs", "log_existing"),
            makeAgentLogDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "usageMetrics", "usg_existing"),
            makeUsageMetricDoc(ALICE_UID)
          );
        });

        const aliceDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: true })
          .firestore();

        // Frontend creates on read-only audit/metric collections are denied
        await assertFails(
          setDoc(
            doc(aliceDb, "incidents", "inc_client_new"),
            makeIncidentDoc(ALICE_UID)
          )
        );
        await assertFails(
          setDoc(
            doc(aliceDb, "agentExecutionLogs", "log_client_new"),
            makeAgentLogDoc(ALICE_UID)
          )
        );
        await assertFails(
          setDoc(
            doc(aliceDb, "usageMetrics", "usg_client_new"),
            makeUsageMetricDoc(ALICE_UID)
          )
        );

        // Updates are denied on consentDecisions and read-only collections
        await assertFails(
          updateDoc(doc(aliceDb, "consentDecisions", "dec_existing"), {
            reason: "Tampered",
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "incidents", "inc_existing"), {
            action: "Tampered",
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "agentExecutionLogs", "log_existing"), {
            status: "success",
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "usageMetrics", "usg_existing"), {
            estimatedCostUsd: 0,
          })
        );

        await assertFails(
          setDoc(
            doc(aliceDb, "consentDecisions", "dec_forged_timeout"),
            makeConsentDoc(ALICE_UID, "evt_alice", {
              channel: "timeout",
              explicitConfirmation: true,
            })
          )
        );
        await assertFails(
          setDoc(
            doc(aliceDb, "consentDecisions", "dec_cross_parent"),
            makeConsentDoc(ALICE_UID, "evt_bob")
          )
        );
        await assertFails(
          setDoc(doc(aliceDb, "consentDecisions", "dec_shadow"), {
            ...makeConsentDoc(ALICE_UID, "evt_alice"),
            adminOverride: true,
          })
        );
      },
    },
    {
      name: "8. Invalid delivery status transitions and immutable field changes are denied",
      fn: async () => {
        const aliceDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: true })
          .firestore();

        await assertFails(
          setDoc(
            doc(aliceDb, "deliveryEvents", "evt_bad_create"),
            makeDeliveryDoc(ALICE_UID, {
              consentDecision: "hold",
              status: "Approved",
              platformStatus: "released",
              confirmationState: "confirmed",
            })
          )
        );

        await assertSucceeds(
          setDoc(
            doc(aliceDb, "deliveryEvents", "evt_held"),
            makeDeliveryDoc(ALICE_UID)
          )
        );

        await assertFails(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_held"), {
            status: "Approved",
            platformStatus: "released",
            confirmationState: "confirmed",
            holdExpiresAt: 12345,
            updatedAt: serverTimestamp(),
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_held"), {
            status: "Verified",
            platformStatus: "released",
            confirmationState: "not_required",
            holdExpiresAt: 0,
            updatedAt: serverTimestamp(),
          })
        );
        await assertFails(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_held"), {
            amount: 1,
            updatedAt: serverTimestamp(),
          })
        );

        await assertSucceeds(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_held"), {
            status: "Approved",
            platformStatus: "released",
            confirmationState: "confirmed",
            holdExpiresAt: 0,
            updatedAt: serverTimestamp(),
          })
        );

        await assertFails(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_held"), {
            status: "Rejected",
            platformStatus: "cancelled",
            updatedAt: serverTimestamp(),
          })
        );
      },
    },
    {
      name: "9. Valid owner operations & userId-scoped reads succeed across all collections (plus legacy ownerUid migration)",
      fn: async () => {
        const aliceDb = testEnv
          .authenticatedContext(ALICE_UID, { email_verified: true })
          .firestore();

        await assertSucceeds(
          setDoc(doc(aliceDb, "users", ALICE_UID), makeUserDoc(ALICE_UID))
        );
        await assertSucceeds(
          updateDoc(doc(aliceDb, "users", ALICE_UID), {
            emergencyStop: true,
            preferredLanguage: "Tanglish",
            trustedSenders: ["Swiggy Genie", "BlueDart", "Delhivery"],
            updatedAt: serverTimestamp(),
          })
        );

        // Legacy protectedAddresses doc (ownerUid -> userId) migration check
        await testEnv.withSecurityRulesDisabled(async (ctx) => {
          const adminDb = ctx.firestore();
          const legacyAddr = { ...makeAddressDoc(ALICE_UID), ownerUid: ALICE_UID };
          delete (legacyAddr as { userId?: string }).userId;
          await setDoc(doc(adminDb, "protectedAddresses", ALICE_UID), legacyAddr);

          // Server/admin-seeded read-only collections
          await setDoc(
            doc(adminDb, "incidents", "inc_valid_1"),
            makeIncidentDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "agentExecutionLogs", "log_valid_1"),
            makeAgentLogDoc(ALICE_UID)
          );
          await setDoc(
            doc(adminDb, "usageMetrics", "usg_valid_1"),
            makeUsageMetricDoc(ALICE_UID)
          );
        });

        await assertSucceeds(
          updateDoc(doc(aliceDb, "protectedAddresses", ALICE_UID), {
            userId: ALICE_UID,
            ownerUid: deleteField(),
            updatedAt: serverTimestamp(),
          })
        );

        await assertSucceeds(
          setDoc(
            doc(aliceDb, "deliveryEvents", "evt_valid_1"),
            makeDeliveryDoc(ALICE_UID)
          )
        );
        await assertSucceeds(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_valid_1"), {
            riskLevel: "Medium",
            riskReason: "Updated evaluation",
            updatedAt: serverTimestamp(),
          })
        );
        await assertSucceeds(
          updateDoc(doc(aliceDb, "deliveryEvents", "evt_valid_1"), {
            status: "Approved",
            platformStatus: "released",
            confirmationState: "confirmed",
            holdExpiresAt: 0,
            updatedAt: serverTimestamp(),
          })
        );
        await assertSucceeds(
          setDoc(
            doc(aliceDb, "consentDecisions", "dec_valid_1"),
            makeConsentDoc(ALICE_UID, "evt_valid_1")
          )
        );

        for (const col of [
          "users",
          "protectedAddresses",
          "deliveryEvents",
          "consentDecisions",
          "incidents",
          "agentExecutionLogs",
          "usageMetrics",
        ]) {
          const snap = await assertSucceeds(
            getDocs(
              query(collection(aliceDb, col), where("userId", "==", ALICE_UID))
            )
          );
          assert.equal(snap.size, 1, `Expected 1 doc in ${col}`);
        }
      },
    },
  ];

  let passed = 0;
  let failed = 0;
  try {
    for (const testCase of tests) {
      await testEnv.clearFirestore();
      try {
        await testCase.fn();
        passed += 1;
        console.log(`PASS: ${testCase.name}`);
      } catch (err) {
        failed += 1;
        console.error(`FAIL: ${testCase.name}`);
        console.error(err instanceof Error ? err.message : err);
      }
    }
    console.log(
      `\nSummary: ${passed}/${tests.length} passed, ${failed} failed against ${DEMO_PROJECT_ID}.`
    );
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await testEnv.cleanup();
  }
}

run().catch((err) => {
  console.error("Firestore Emulator rules test suite failed:", err);
  process.exitCode = 1;
});
