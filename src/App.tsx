import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";
import {
  AlertCircle,
  AlertOctagon,
  BarChart3,
  Cable,
  Lock,
  LogOut,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Volume2,
  X,
} from "lucide-react";
import {
  DEFAULT_CONSENT_PREFERENCES,
  DEFAULT_RESIDENT_PROFILE,
  INITIAL_DELIVERY_ORDERS,
  type AddressLockState,
  type AgentExecutionLogEntry,
  type ConsentCheckResponse,
  type ConsentDecisionRecordEntry,
  type ConsentPreferences,
  type DeliveryOrder,
  type DeliveryPlatform,
  type GovernanceRole,
  type IncidentEntry,
  type OrderStatus,
  type PolicyRule,
  type ResidentProfile,
  type ResidentWebhookDecision,
  type RiskLevel,
  type UsageMetricEntry,
} from "./data/mockOrders";
import {
  prewarmCallAudio,
  releasePrewarmedAudio,
  useLiveCall,
  type CallUsageSummary,
  type LiveToolCall,
  type PrewarmedAudio,
} from "./hooks/useLiveCall";
import { AuthGate } from "./components/AuthGate";
import { EconomicsPanel } from "./components/EconomicsPanel";
import { GovernancePanel } from "./components/GovernancePanel";
import { IncidentHistory } from "./components/IncidentHistory";
import {
  IntegrationView,
  type LatestIntegrationSnapshot,
} from "./components/IntegrationView";
import { OrdersDashboard } from "./components/OrdersDashboard";
import { SetupScreen } from "./components/SetupScreen";
import {
  clearOrdersInFirestore,
  createDeliveryEventInFirestore,
  ensureUserAndAddressDocs,
  extractFirestoreErrorMessage,
  getAuthorizedJsonHeaders,
  maskPiiString,
  recordConsentDecisionInFirestore,
  saveProfileAndAddressToFirestore,
  signInWithGoogle,
  signOutUser,
  subscribeToAuth,
  subscribeUserCollections,
  updateDeliveryEventInFirestore,
  updateGovernanceSettingsInFirestore,
  updateProtectedAddressStateInFirestore,
} from "./services/firebaseClient";
import {
  createCustomOrderCandidate,
  createSimulatedOrderCandidate,
  type CustomOrderInput,
} from "./services/deliveryProviders";
import {
  confirmDeliveryDecision,
  enforceRetentionPolicy,
  fetchServerAgentLogs,
  fetchServerIncidents,
  fetchServerUsageMetrics,
  generateIncidentComplaintDraft,
  processDeliveryWithAgent,
  recordServerIncident,
  sendPlatformWebhook,
} from "./services/platformConsentApi";

type WorkspaceTab = "guardian" | "governance" | "integrations" | "economics";

const UI_TAB_STORAGE_KEY = "kaapaan.ui.activeTab";

function loadInitialTabPreference(): WorkspaceTab {
  try {
    const saved = window.localStorage.getItem(UI_TAB_STORAGE_KEY);
    if (saved === "analytics") {
      return "economics";
    }
    if (
      saved === "guardian" ||
      saved === "governance" ||
      saved === "integrations" ||
      saved === "economics"
    ) {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted frames
  }
  return "guardian";
}

const LIVE_AUDIO_INPUT_PRICE = 0.000075;
const LIVE_AUDIO_OUTPUT_PRICE = 0.0003;
const USD_TO_INR = 85;
const TERMINAL_STATUSES = new Set<OrderStatus>([
  "Verified",
  "Delivered",
  "Approved",
  "Rejected",
  "Sender Blocked",
  "Auto-Cancelled",
]);

function isTerminalStatus(status: OrderStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function isOrderVisible(
  order: DeliveryOrder,
  clearedAtMs: number,
  hiddenIds: Set<string>
): boolean {
  if (hiddenIds.has(order.firestoreId || order.id)) {
    return false;
  }
  if (
    clearedAtMs > 0 &&
    typeof order.createdAtMs === "number" &&
    order.createdAtMs > 0 &&
    order.createdAtMs <= clearedAtMs
  ) {
    return false;
  }
  return true;
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function currentTimestampLabel(): string {
  return new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function parseMaxOrderSequence(orders: DeliveryOrder[]): number {
  let max = 0;
  for (const o of orders) {
    const m = o.id.match(/ORD-(\d+)/i);
    if (m) {
      const n = Number(m[1]);
      if (n >= 4800 && n - 4800 > max) {
        max = n - 4800;
      }
    }
  }
  return max;
}

function inferDeliveryPlatform(text: string): DeliveryPlatform {
  const lower = text.toLowerCase();
  if (lower.includes("amazon")) return "Amazon";
  if (lower.includes("flipkart")) return "Flipkart";
  if (lower.includes("zomato")) return "Zomato";
  if (lower.includes("swiggy")) return "Swiggy";
  return "Other";
}

export default function App() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [signingIn, setSigningIn] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [hydratingFirestore, setHydratingFirestore] = useState<boolean>(false);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>(
    loadInitialTabPreference
  );
  const [residentProfile, setResidentProfile] = useState<ResidentProfile>(
    DEFAULT_RESIDENT_PROFILE
  );
  const [hasCompletedSetup, setHasCompletedSetup] = useState<boolean>(false);
  const [showSetup, setShowSetup] = useState<boolean>(false);

  const [governanceRole, setGovernanceRole] =
    useState<GovernanceRole>("guardian");
  const [persistedGovernanceRole, setPersistedGovernanceRole] =
    useState<GovernanceRole>("guardian");
  const [emergencyStop, setEmergencyStop] = useState<boolean>(false);
  const [consentPreferences, setConsentPreferences] =
    useState<ConsentPreferences>(DEFAULT_CONSENT_PREFERENCES);
  const [savingGovernance, setSavingGovernance] = useState<boolean>(false);

  const [orders, setOrders] = useState<DeliveryOrder[]>(INITIAL_DELIVERY_ORDERS);
  const [analyzingRisk, setAnalyzingRisk] = useState<boolean>(false);
  const [riskError, setRiskError] = useState<string | null>(null);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);
  const [firestoreIncidents, setFirestoreIncidents] = useState<IncidentEntry[]>(
    []
  );
  const [serverIncidents, setServerIncidents] = useState<IncidentEntry[]>([]);
  const [localIncidents, setLocalIncidents] = useState<IncidentEntry[]>([]);
  const [complaintDraftById, setComplaintDraftById] = useState<
    Record<string, string>
  >({});
  const [draftingIncidentId, setDraftingIncidentId] = useState<string | null>(
    null
  );
  const [retentionNotice, setRetentionNotice] = useState<string | null>(null);
  const [consentDecisions, setConsentDecisions] = useState<
    ConsentDecisionRecordEntry[]
  >([]);
  const [firestoreAgentLogs, setFirestoreAgentLogs] = useState<
    AgentExecutionLogEntry[]
  >([]);
  const [serverAgentLogs, setServerAgentLogs] = useState<
    AgentExecutionLogEntry[]
  >([]);
  const [firestoreUsageMetrics, setFirestoreUsageMetrics] = useState<
    UsageMetricEntry[]
  >([]);
  const [serverUsageMetrics, setServerUsageMetrics] = useState<
    UsageMetricEntry[]
  >([]);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const retentionCutoffMs = useMemo(
    () =>
      nowMs - consentPreferences.retentionDays * 24 * 60 * 60 * 1000,
    [consentPreferences.retentionDays, nowMs]
  );

  const allUsageMetrics = useMemo(() => {
    const merged = new Map<string, UsageMetricEntry>();
    for (const item of serverUsageMetrics) {
      merged.set(item.id, item);
    }
    for (const item of firestoreUsageMetrics) {
      merged.set(item.id, item);
    }
    return Array.from(merged.values()).sort(
      (a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)
    );
  }, [firestoreUsageMetrics, serverUsageMetrics]);

  const usageMetrics = useMemo(
    () =>
      allUsageMetrics.filter(
        (m) =>
          typeof m.createdAtMs !== "number" ||
          m.createdAtMs <= 0 ||
          m.createdAtMs >= retentionCutoffMs
      ),
    [allUsageMetrics, retentionCutoffMs]
  );

  const allIncidents = useMemo(() => {
    const merged = new Map<string, IncidentEntry>();
    for (const item of serverIncidents) {
      merged.set(item.id, item);
    }
    for (const item of firestoreIncidents) {
      const existing = merged.get(item.id);
      merged.set(item.id, {
        ...existing,
        ...item,
        complaintDraft: item.complaintDraft ?? existing?.complaintDraft,
        createdAtMs: item.createdAtMs ?? existing?.createdAtMs,
      });
    }
    for (const item of localIncidents) {
      merged.set(item.id, item);
    }
    return Array.from(merged.values())
      .map((item) =>
        complaintDraftById[item.id]
          ? { ...item, complaintDraft: complaintDraftById[item.id] }
          : item
      )
      .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
  }, [
    complaintDraftById,
    firestoreIncidents,
    localIncidents,
    serverIncidents,
  ]);

  const incidents = useMemo(
    () =>
      allIncidents.filter(
        (item) =>
          typeof item.createdAtMs !== "number" ||
          item.createdAtMs <= 0 ||
          item.createdAtMs >= retentionCutoffMs
      ),
    [allIncidents, retentionCutoffMs]
  );

  const allAgentLogs = useMemo(() => {
    const merged = new Map<string, AgentExecutionLogEntry>();
    for (const item of serverAgentLogs) {
      merged.set(item.id, item);
    }
    for (const item of firestoreAgentLogs) {
      const existing = merged.get(item.id);
      merged.set(item.id, {
        ...existing,
        ...item,
        createdAtMs: item.createdAtMs ?? existing?.createdAtMs,
      });
    }
    return Array.from(merged.values()).sort(
      (a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)
    );
  }, [firestoreAgentLogs, serverAgentLogs]);

  const agentLogs = useMemo(
    () =>
      allAgentLogs.filter(
        (item) =>
          typeof item.createdAtMs !== "number" ||
          item.createdAtMs <= 0 ||
          item.createdAtMs >= retentionCutoffMs
      ),
    [allAgentLogs, retentionCutoffMs]
  );

  const retentionFilteredCount = useMemo(
    () =>
      allIncidents.length -
      incidents.length +
      (allAgentLogs.length - agentLogs.length) +
      (allUsageMetrics.length - usageMetrics.length),
    [
      agentLogs.length,
      allAgentLogs.length,
      allIncidents.length,
      allUsageMetrics.length,
      incidents.length,
      usageMetrics.length,
    ]
  );

  const [policies, setPolicies] = useState<PolicyRule[]>([]);
  const [blockedSenders, setBlockedSenders] = useState<string[]>([]);
  const [addressLock, setAddressLock] = useState<AddressLockState>({
    locked: false,
    hours: null,
    reason: null,
    lockedAt: null,
  });

  const [alertToDecisionSec, setAlertToDecisionSec] = useState<number | null>(
    null
  );
  const [lastCallCostUsd, setLastCallCostUsd] = useState<number>(0);
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const [integrationSnapshot, setIntegrationSnapshot] =
    useState<LatestIntegrationSnapshot>({
      consentRequest: null,
      consentResponse: null,
      agentResponse: null,
      webhookRequest: null,
      webhookResponse: null,
      consentTimestamp: null,
      webhookTimestamp: null,
    });

  const firebaseUidRef = useRef<string | null>(null);
  const ordersRef = useRef(orders);
  const residentProfileRef = useRef(residentProfile);
  const policiesRef = useRef(policies);
  const blockedSendersRef = useRef(blockedSenders);
  const addressLockRef = useRef(addressLock);
  const governanceRoleRef = useRef(governanceRole);
  const emergencyStopRef = useRef(emergencyStop);
  const consentPrefsRef = useRef(consentPreferences);
  const activeOrderRef = useRef<DeliveryOrder | null>(null);
  const orderSeqRef = useRef<number>(0);
  const alertStartedAtRef = useRef<number | null>(null);
  const processedTimeoutIdsRef = useRef<Set<string>>(new Set());
  const sentWebhookOrderIdsRef = useRef<Set<string>>(new Set());
  const lastConsentPlatformRef = useRef<DeliveryPlatform | null>(null);
  const callStatusRef = useRef<string>("idle");
  const hiddenOrderIdsRef = useRef<Set<string>>(new Set());
  const ordersClearedAtMsRef = useRef<number>(0);
  const callPausedStartedAtRef = useRef<number | null>(null);
  const inFlightOrderActionsRef = useRef<Set<string>>(new Set());
  const riskAnalysisInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    ordersRef.current = orders;
    const maxSeq = parseMaxOrderSequence(orders);
    if (maxSeq > orderSeqRef.current) {
      orderSeqRef.current = maxSeq;
    }
  }, [orders]);

  useEffect(() => {
    residentProfileRef.current = residentProfile;
  }, [residentProfile]);

  useEffect(() => {
    policiesRef.current = policies;
  }, [policies]);

  useEffect(() => {
    blockedSendersRef.current = blockedSenders;
  }, [blockedSenders]);

  useEffect(() => {
    addressLockRef.current = addressLock;
  }, [addressLock]);

  useEffect(() => {
    governanceRoleRef.current = governanceRole;
  }, [governanceRole]);

  useEffect(() => {
    emergencyStopRef.current = emergencyStop;
  }, [emergencyStop]);

  useEffect(() => {
    consentPrefsRef.current = consentPreferences;
  }, [consentPreferences]);

  useEffect(() => {
    try {
      window.localStorage.setItem(UI_TAB_STORAGE_KEY, activeTab);
    } catch {
      // Ignore storage access errors in restricted frames
    }
  }, [activeTab]);

  const upsertServerUsageMetric = useCallback(
    (metric: UsageMetricEntry | undefined) => {
      if (!metric || !metric.id) return;
      setServerUsageMetrics((prev) => [
        metric,
        ...prev.filter((item) => item.id !== metric.id),
      ]);
    },
    []
  );

  const refreshServerUsageMetrics = useCallback(async () => {
    if (!firebaseUidRef.current) return;
    try {
      const rows = await fetchServerUsageMetrics();
      setServerUsageMetrics(rows);
    } catch (err) {
      console.warn("Unable to load server usage metrics:", err);
    }
  }, []);

  const refreshServerIncidentsAndLogs = useCallback(async () => {
    if (!firebaseUidRef.current) return;
    try {
      const [incRows, logRows] = await Promise.all([
        fetchServerIncidents(),
        fetchServerAgentLogs(),
      ]);
      setServerIncidents(incRows);
      setServerAgentLogs(logRows);
      if (incRows.length > 0) {
        setLocalIncidents((prev) =>
          prev.filter((item) => !item.id.startsWith("voice-inc-"))
        );
      }
    } catch (err) {
      console.warn("Unable to load server incidents/logs:", err);
    }
  }, []);

  useEffect(() => {
    if (!firebaseUser) return;
    if (activeTab === "economics") {
      void refreshServerUsageMetrics();
    } else if (activeTab === "guardian" || activeTab === "governance") {
      void refreshServerIncidentsAndLogs();
    }
  }, [
    activeTab,
    firebaseUser,
    refreshServerIncidentsAndLogs,
    refreshServerUsageMetrics,
  ]);

  // Subscribe to Firebase Authentication & Cloud Firestore collections
  useEffect(() => {
    let unsubCollections: (() => void) | null = null;

    const unsubAuth = subscribeToAuth(async (user) => {
      if (unsubCollections) {
        unsubCollections();
        unsubCollections = null;
      }

      setFirebaseUser(user);
      firebaseUidRef.current = user?.uid ?? null;
      setAuthLoading(false);

      if (!user) {
        hiddenOrderIdsRef.current.clear();
        ordersClearedAtMsRef.current = 0;
        setOrders([]);
        setFirestoreIncidents([]);
        setServerIncidents([]);
        setLocalIncidents([]);
        setComplaintDraftById({});
        setRetentionNotice(null);
        setConsentDecisions([]);
        setFirestoreAgentLogs([]);
        setServerAgentLogs([]);
        setFirestoreUsageMetrics([]);
        setServerUsageMetrics([]);
        setPolicies([]);
        setBlockedSenders([]);
        setPersistedGovernanceRole("guardian");
        setGovernanceRole("guardian");
        setShowSetup(false);
        return;
      }

      setHydratingFirestore(true);
      setAuthError(null);
      setFirestoreError(null);
      try {
        const hydrated = await ensureUserAndAddressDocs(user);
        ordersClearedAtMsRef.current = hydrated.ordersClearedAtMs ?? 0;
        setResidentProfile(hydrated.profile);
        setHasCompletedSetup(hydrated.setupCompleted);
        setShowSetup(!hydrated.setupCompleted);
        setBlockedSenders(hydrated.blockedSenders);
        setPolicies(hydrated.policies);
        setAddressLock(hydrated.addressLock);
        setPersistedGovernanceRole(hydrated.governanceRole);
        setGovernanceRole(hydrated.governanceRole);
        setEmergencyStop(hydrated.emergencyStop);
        setConsentPreferences(hydrated.consentPreferences);

        unsubCollections = subscribeUserCollections(user.uid, {
          onOrders: (rows) => {
            const maxSeq = parseMaxOrderSequence(rows);
            if (maxSeq > orderSeqRef.current) {
              orderSeqRef.current = maxSeq;
            }
            const visible = rows.filter((r) =>
              isOrderVisible(
                r,
                ordersClearedAtMsRef.current,
                hiddenOrderIdsRef.current
              )
            );
            const inFlightTerminal = new Map<string, DeliveryOrder>();
            for (const existing of ordersRef.current) {
              if (
                inFlightOrderActionsRef.current.has(existing.id) &&
                isTerminalStatus(existing.status)
              ) {
                inFlightTerminal.set(existing.id, existing);
              }
            }
            const merged = visible.map((r) => inFlightTerminal.get(r.id) ?? r);
            ordersRef.current = merged;
            setOrders(merged);
          },
          onIncidents: (rows) => setFirestoreIncidents(rows),
          onConsentDecisions: (rows) => setConsentDecisions(rows),
          onAgentLogs: (rows) => setFirestoreAgentLogs(rows),
          onUsageMetrics: (rows) => setFirestoreUsageMetrics(rows),
          onUserGovernanceUpdate: (patch) => {
            setPersistedGovernanceRole(patch.governanceRole);
            setGovernanceRole(patch.governanceRole);
            setEmergencyStop(patch.emergencyStop);
            setConsentPreferences(patch.consentPreferences);
            if (patch.setupCompleted !== undefined) {
              setHasCompletedSetup(patch.setupCompleted);
            }
            setResidentProfile((prev) => ({
              ...prev,
              governanceRole: patch.governanceRole,
              emergencyStop: patch.emergencyStop,
              consentPreferences: patch.consentPreferences,
              residentName: patch.residentName ?? prev.residentName,
              phoneNumber: patch.phoneNumber ?? prev.phoneNumber,
              emergencyContactName:
                patch.emergencyContactName ?? prev.emergencyContactName,
              emergencyContactPhone:
                patch.emergencyContactPhone ?? prev.emergencyContactPhone,
              preferredLanguage:
                patch.preferredLanguage ?? prev.preferredLanguage,
              trustedSenders: patch.trustedSenders ?? prev.trustedSenders,
              trustedStores: patch.trustedStores ?? prev.trustedStores,
              rules: patch.rules ?? prev.rules,
              address: patch.address ?? prev.address,
            }));
          },
          onAddressStateUpdate: (patch) => {
            setBlockedSenders(patch.blockedSenders);
            setPolicies(patch.policies);
            setAddressLock(patch.addressLock);
            if (typeof patch.ordersClearedAtMs === "number") {
              ordersClearedAtMsRef.current = patch.ordersClearedAtMs;
              if (patch.ordersClearedAtMs > 0) {
                const clearedCutoff = patch.ordersClearedAtMs;
                setOrders((prev) => {
                  const next = prev.filter((o) =>
                    isOrderVisible(o, clearedCutoff, hiddenOrderIdsRef.current)
                  );
                  ordersRef.current = next;
                  return next;
                });
              }
            }
          },
        });
        void refreshServerUsageMetrics();
        void refreshServerIncidentsAndLogs();
      } catch (err) {
        console.error("Failed to initialize Firestore state:", err);
        setAuthError(
          extractFirestoreErrorMessage(
            err,
            "Unable to connect to Cloud Firestore."
          )
        );
      } finally {
        setHydratingFirestore(false);
      }
    });

    return () => {
      unsubAuth();
      if (unsubCollections) {
        unsubCollections();
      }
    };
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Google Sign-In failed.";
      setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    try {
      await signOutUser();
    } catch (err) {
      console.error("Sign-out failed:", err);
    }
  }, []);

  const reportFirestoreWriteError = useCallback(
    (err: unknown, actionLabel: string) => {
      const msg = extractFirestoreErrorMessage(
        err,
        "Could not save changes to Cloud Firestore."
      );
      const formatted = `${actionLabel}: ${msg}`;
      console.error(formatted, err);
      setFirestoreError(formatted);
      setRiskError(formatted);
    },
    []
  );

  const appendIncident = useCallback(
    (
      entry: Omit<IncidentEntry, "id" | "time">,
      options?: { skipServerRecord?: boolean }
    ) => {
      const piiMasked = consentPrefsRef.current.piiMaskingEnabled;
      const cleanEntry: Omit<IncidentEntry, "id" | "time"> = {
        ...entry,
        reason: maskPiiString(entry.reason, piiMasked),
        evidence: entry.evidence
          ? maskPiiString(entry.evidence, piiMasked)
          : undefined,
      };
      const timeLabel = currentTimestampLabel();
      const prefix = options?.skipServerRecord ? "voice-inc-" : "local-inc-";
      const localId = `${prefix}${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setLocalIncidents((prev) => [
        {
          id: localId,
          time: timeLabel,
          createdAtMs: Date.now(),
          ...cleanEntry,
        },
        ...prev,
      ]);

      if (!firebaseUidRef.current) return;

      if (options?.skipServerRecord) {
        window.setTimeout(() => {
          void refreshServerIncidentsAndLogs();
        }, 350);
        return;
      }

      void recordServerIncident({
        orderId: cleanEntry.orderId,
        platform: cleanEntry.platform,
        action: cleanEntry.action,
        reason: cleanEntry.reason,
        evidence: cleanEntry.evidence,
        complaintDraft: cleanEntry.complaintDraft,
        piiMaskingEnabled: piiMasked,
      })
        .then((saved) => {
          setServerIncidents((prev) => [
            saved,
            ...prev.filter((item) => item.id !== saved.id),
          ]);
          setLocalIncidents((prev) =>
            prev.filter((item) => item.id !== localId)
          );
        })
        .catch(() => {
          // Keep optimistic local incident if server persistence fails.
        });
    },
    [refreshServerIncidentsAndLogs]
  );

  const persistAddressState = useCallback(
    (nextBlocked: string[], nextPolicies: PolicyRule[], nextLock: AddressLockState) => {
      const uid = firebaseUidRef.current;
      if (!uid) return;
      void updateProtectedAddressStateInFirestore(uid, {
        blockedSenders: nextBlocked,
        policies: nextPolicies,
        addressLock: nextLock,
      }).catch((e) =>
        reportFirestoreWriteError(e, "Failed saving protected address changes")
      );
    },
    [reportFirestoreWriteError]
  );

  const runRiskAnalysis = useCallback(
    async (
      targetOrders?: DeliveryOrder[],
      targetProfile?: ResidentProfile,
      targetPolicies?: PolicyRule[]
    ): Promise<DeliveryOrder[] | null> => {
      const sourceOrders = targetOrders ?? ordersRef.current;
      const mutableOrders = sourceOrders.filter(
        (o) => !isTerminalStatus(o.status)
      );
      const profileToUse = targetProfile ?? residentProfileRef.current;
      const policiesToUse = targetPolicies ?? policiesRef.current;

      if (mutableOrders.length === 0) {
        setAnalyzingRisk(false);
        setRiskError(null);
        return sourceOrders;
      }
      if (riskAnalysisInFlightRef.current) {
        return null;
      }

      riskAnalysisInFlightRef.current = true;
      setAnalyzingRisk(true);
      setRiskError(null);
      try {
        const headers = await getAuthorizedJsonHeaders();
        const response = await fetch("/api/analyze-risk", {
          method: "POST",
          headers,
          body: JSON.stringify({
            orders: mutableOrders,
            residentProfile: profileToUse,
            policies: policiesToUse,
            blockedSenders: blockedSendersRef.current,
          }),
        });
        const data = (await response.json()) as {
          assessments?: Array<{
            id: string;
            riskLevel: RiskLevel;
            reason: string;
          }>;
          usage?: {
            modelName: string;
            promptTokens: number;
            outputTokens: number;
            latencyMs: number;
          };
          error?: string;
        };
        if (!response.ok) {
          throw new Error(data.error || `HTTP ${response.status}`);
        }
        const byId = new Map(
          (data.assessments ?? []).map((item) => [item.id, item])
        );

        const uid = firebaseUidRef.current;
        for (const order of mutableOrders) {
          const match = byId.get(order.id);
          if (match && uid && order.firestoreId) {
            void updateDeliveryEventInFirestore(order, {
              riskLevel: match.riskLevel,
              riskReason: match.reason,
            }).catch((e) =>
              reportFirestoreWriteError(e, `Failed updating risk for ${order.id}`)
            );
          }
        }

        const applyAssessments = (list: DeliveryOrder[]) =>
          list.map((order) => {
            if (isTerminalStatus(order.status)) return order;
            const match = byId.get(order.id);
            if (!match) return order;
            return {
              ...order,
              riskLevel: match.riskLevel,
              riskReason: match.reason,
            };
          });

        setOrders((prev) => applyAssessments(prev));
        return applyAssessments(sourceOrders);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to score order risks.";
        setRiskError(msg);
        return null;
      } finally {
        riskAnalysisInFlightRef.current = false;
        setAnalyzingRisk(false);
      }
    },
    []
  );

  const recordDecisionTiming = useCallback(() => {
    if (alertStartedAtRef.current !== null) {
      const elapsed = Math.max(
        0.5,
        (performance.now() - alertStartedAtRef.current) / 1000
      );
      setAlertToDecisionSec(Number(elapsed.toFixed(1)));
      alertStartedAtRef.current = null;
    }
  }, []);

  const buildOrderEvidence = useCallback(
    (order: DeliveryOrder | undefined): string | undefined => {
      if (!order) return undefined;
      return `${order.platform} · ${order.store} · ${order.sender} · ₹${order.amount} ${order.paymentType} · ${order.time}`;
    },
    []
  );

  const dispatchPlatformWebhook = useCallback(
    async (orderId: string, residentDecision: ResidentWebhookDecision) => {
      const cleanId = orderId.trim();
      if (!cleanId) return;

      const payload = {
        order_id: cleanId,
        resident_decision: residentDecision,
      };
      const optimisticStatus: "released" | "cancelled" =
        residentDecision === "approve" ? "released" : "cancelled";

      setOrders((prev) =>
        prev.map((o) =>
          o.id === cleanId ? { ...o, platformStatus: optimisticStatus } : o
        )
      );
      setIntegrationSnapshot((prev) => ({
        ...prev,
        webhookRequest: payload,
        webhookResponse: null,
        webhookTimestamp: currentTimestampLabel(),
      }));

      try {
        const ack = await sendPlatformWebhook(payload);
        setOrders((prev) =>
          prev.map((o) =>
            o.id === cleanId
              ? { ...o, platformStatus: ack.platform_status }
              : o
          )
        );
        setIntegrationSnapshot((prev) => ({
          ...prev,
          webhookRequest: payload,
          webhookResponse: ack,
        }));
      } catch (err) {
        console.warn("Platform webhook notification failed:", err);
      }
    },
    []
  );

  const handleConfirmOrderDecision = useCallback(
    async (
      order: DeliveryOrder,
      decision: "approve" | "reject",
      channel: "voice" | "human_review" = "human_review",
      reasonNote?: string
    ) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError(
          "Auditor role is read-only. Switch to Owner or Guardian in Governance to confirm deliveries."
        );
        return;
      }
      if (emergencyStopRef.current) {
        setRiskError(
          "Emergency Stop is active. Disable Emergency Stop in Governance to resume delivery confirmations."
        );
        return;
      }
      if (
        isTerminalStatus(order.status) ||
        inFlightOrderActionsRef.current.has(order.id)
      ) {
        return;
      }

      const uid = firebaseUidRef.current;
      inFlightOrderActionsRef.current.add(order.id);
      processedTimeoutIdsRef.current.add(order.id);
      setSavingGovernance(true);
      try {
        const agentRes = await confirmDeliveryDecision({
          deliveryEvent: order,
          residentProfile: residentProfileRef.current,
          policies: policiesRef.current,
          blockedSenders: blockedSendersRef.current,
          addressLock: addressLockRef.current,
          recentOrders: ordersRef.current,
          governance: {
            role: governanceRoleRef.current,
            emergencyStop: emergencyStopRef.current,
            consentPreferences: consentPrefsRef.current,
          },
          explicitConfirmation: {
            confirmed: true,
            decision,
            channel,
            note: reasonNote,
          },
        });

        upsertServerUsageMetric(agentRes.usageMetric);
        setIntegrationSnapshot((prev) => ({
          ...prev,
          agentResponse: agentRes,
        }));

        const latestOrder = ordersRef.current.find((o) => o.id === order.id);
        if (latestOrder && isTerminalStatus(latestOrder.status)) {
          return;
        }

        const nextStatus: OrderStatus =
          decision === "approve" ? "Approved" : "Rejected";
        const nextPlatformStatus: "released" | "cancelled" =
          decision === "approve" ? "released" : "cancelled";

        recordDecisionTiming();
        sentWebhookOrderIdsRef.current.add(order.id);

        const applyDecision = (list: DeliveryOrder[]) =>
          list.map((o) =>
            o.id === order.id
              ? {
                  ...o,
                  status: nextStatus,
                  platformStatus: nextPlatformStatus,
                  confirmationState: "confirmed" as const,
                  holdExpiresAt: null,
                }
              : o
          );
        ordersRef.current = applyDecision(ordersRef.current);
        setOrders((prev) => applyDecision(prev));

        if (uid && order.firestoreId) {
          await updateDeliveryEventInFirestore(order, {
            status: nextStatus,
            platformStatus: nextPlatformStatus,
            confirmationState: "confirmed",
            holdExpiresAt: 0,
          });
          await recordConsentDecisionInFirestore(uid, {
            deliveryEventId: order.firestoreId,
            orderId: order.id,
            decision,
            channel,
            explicitConfirmation: true,
            reason:
              reasonNote ??
              `Explicit ${decision} confirmation via ${channel === "voice" ? "Gemini Live Voice" : "Governance Queue"}`,
            platformConfirmed: false,
            providerMode: order.providerMode ?? "simulated",
          });
        }

        void dispatchPlatformWebhook(order.id, decision);
        void refreshServerIncidentsAndLogs();
        appendIncident(
          {
            orderId: order.id,
            platform: order.platform,
            action: decision === "approve" ? "Order Approved" : "Order Rejected",
            reason:
              reasonNote ??
              `Explicitly confirmed (${channel === "voice" ? "voice" : "human review"}) · ${agentRes.notice}`,
            evidence: buildOrderEvidence(order),
          },
          { skipServerRecord: channel === "voice" }
        );
      } catch (err) {
        const current = ordersRef.current.find((o) => o.id === order.id);
        if (!current || !isTerminalStatus(current.status)) {
          processedTimeoutIdsRef.current.delete(order.id);
        }
        reportFirestoreWriteError(
          err,
          `Failed saving ${decision} confirmation for ${order.id}`
        );
      } finally {
        inFlightOrderActionsRef.current.delete(order.id);
        setSavingGovernance(false);
      }
    },
    [
      appendIncident,
      buildOrderEvidence,
      dispatchPlatformWebhook,
      recordDecisionTiming,
      reportFirestoreWriteError,
    ]
  );

  const handleToolCall = useCallback(
    (call: LiveToolCall) => {
      if (governanceRoleRef.current === "auditor" || emergencyStopRef.current) {
        appendIncident({
          orderId: String(call.args.orderId ?? "System"),
          platform: "System",
          action: "Voice Tool Blocked",
          reason: emergencyStopRef.current
            ? "Emergency Stop is active — voice action held."
            : "Auditor role is read-only — voice mutation blocked.",
        });
        return;
      }

      const uid = firebaseUidRef.current;
      const args = call.args;
      const findOrder = (orderQuery: string, fallbackToActive = true) => {
        const q = orderQuery.trim().toLowerCase();
        const normalizedQ = q.replace(/[^a-z0-9]/g, "");
        if (q) {
          const exact = ordersRef.current.find(
            (o) =>
              o.id.toLowerCase() === q ||
              o.id.toLowerCase().replace(/[^a-z0-9]/g, "") === normalizedQ
          );
          if (exact) return exact;
          const fuzzy = ordersRef.current.find(
            (o) =>
              q.includes(o.id.toLowerCase()) ||
              (normalizedQ.length >= 4 &&
                normalizedQ.includes(
                  o.id.toLowerCase().replace(/[^a-z0-9]/g, "")
                )) ||
              (q.includes(o.platform.toLowerCase()) &&
                (q.includes(o.item.toLowerCase()) ||
                  o.item.toLowerCase().includes(q))) ||
              o.item.toLowerCase().includes(q)
          );
          if (fuzzy) return fuzzy;
        }
        if (fallbackToActive) {
          if (activeOrderRef.current) {
            return (
              ordersRef.current.find(
                (o) => o.id === activeOrderRef.current?.id
              ) ?? activeOrderRef.current
            );
          }
          const latestPending = ordersRef.current.find(
            (o) =>
              o.status === "Held, waiting for resident" ||
              o.status === "Pending Review"
          );
          if (latestPending) return latestPending;
        }
        return undefined;
      };

      switch (call.name) {
        case "approve_order": {
          const orderRef = String(args.orderId ?? "").trim();
          const reason = String(
            args.reason ?? "Explicitly approved by resident by voice"
          );
          const matched = findOrder(orderRef);
          if (matched) {
            if (
              !isTerminalStatus(matched.status) &&
              !inFlightOrderActionsRef.current.has(matched.id)
            ) {
              void handleConfirmOrderDecision(
                matched,
                "approve",
                "voice",
                reason
              );
            }
          } else if (orderRef) {
            recordDecisionTiming();
            void dispatchPlatformWebhook(orderRef, "approve");
            appendIncident(
              {
                orderId: orderRef,
                platform: "System",
                action: "Order Approved",
                reason,
              },
              { skipServerRecord: true }
            );
          }
          break;
        }
        case "reject_order": {
          const orderRef = String(args.orderId ?? "").trim();
          const reason = String(
            args.reason ?? "Explicitly rejected by resident by voice"
          );
          const matched = findOrder(orderRef);
          if (matched) {
            if (
              !isTerminalStatus(matched.status) &&
              !inFlightOrderActionsRef.current.has(matched.id)
            ) {
              void handleConfirmOrderDecision(
                matched,
                "reject",
                "voice",
                reason
              );
            }
          } else if (orderRef) {
            recordDecisionTiming();
            const inferredPlatform = inferDeliveryPlatform(
              `${orderRef} ${reason}`
            );
            const newOrderId = `ORD-${4800 + ++orderSeqRef.current}`;
            const timeLabel = new Date().toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
            });
            const reportedOrder: DeliveryOrder = {
              id: newOrderId,
              platform: inferredPlatform,
              providerMode: "simulated",
              store: orderRef.slice(0, 80) || `${inferredPlatform} Doorstep`,
              sender: "Unwanted Delivery Report",
              item: orderRef.slice(0, 120) || "Unwanted parcel reported by voice",
              amount: 0,
              paymentType: "COD",
              time: timeLabel,
              eta: "At doorstep",
              status: "Rejected",
              platformStatus: "cancelled",
              consentDecision: "block",
              riskLevel: "High",
              riskReason: reason.slice(0, 240),
              confirmationState: "confirmed",
              holdExpiresAt: null,
            };
            if (uid) {
              void createDeliveryEventInFirestore(uid, reportedOrder)
                .then((savedId) => {
                  const persisted: DeliveryOrder = {
                    ...reportedOrder,
                    firestoreId: savedId,
                  };
                  const nextList = [persisted, ...ordersRef.current];
                  ordersRef.current = nextList;
                  setOrders((prev) =>
                    prev.some((o) => o.firestoreId === savedId || o.id === persisted.id)
                      ? prev
                      : [persisted, ...prev]
                  );
                  return recordConsentDecisionInFirestore(uid, {
                    deliveryEventId: savedId,
                    orderId: persisted.id,
                    decision: "reject",
                    channel: "voice",
                    explicitConfirmation: true,
                    reason,
                    platformConfirmed: false,
                    providerMode: "simulated",
                  });
                })
                .catch((e) =>
                  reportFirestoreWriteError(
                    e,
                    `Failed recording unwanted delivery ${newOrderId}`
                  )
                );
            } else {
              ordersRef.current = [reportedOrder, ...ordersRef.current];
              setOrders((prev) => [reportedOrder, ...prev]);
            }
            void dispatchPlatformWebhook(newOrderId, "reject");
            appendIncident(
              {
                orderId: newOrderId,
                platform: inferredPlatform,
                action: "Order Rejected",
                reason,
                evidence: `Unwanted delivery report: ${orderRef}`,
              },
              { skipServerRecord: true }
            );
          }
          break;
        }
        case "block_sender": {
          const sender = String(args.sender ?? "Unknown sender").trim();
          const orderRef = String(args.orderId ?? "").trim();
          const reason = String(args.reason ?? "Sender blocked by resident");
          const matched =
            findOrder(orderRef) ??
            ordersRef.current.find(
              (o) => o.sender.toLowerCase() === sender.toLowerCase()
            );
          recordDecisionTiming();
          const nextBlocked = blockedSendersRef.current.includes(sender)
            ? blockedSendersRef.current
            : [...blockedSendersRef.current, sender];
          setBlockedSenders(nextBlocked);
          persistAddressState(
            nextBlocked,
            policiesRef.current,
            addressLockRef.current
          );

          if (
            matched &&
            !isTerminalStatus(matched.status) &&
            !inFlightOrderActionsRef.current.has(matched.id)
          ) {
            inFlightOrderActionsRef.current.add(matched.id);
            const applyBlock = (list: DeliveryOrder[]) =>
              list.map((o) =>
                o.id === matched.id
                  ? {
                      ...o,
                      status: "Sender Blocked" as const,
                      platformStatus: "cancelled" as const,
                      confirmationState: "confirmed" as const,
                      holdExpiresAt: null,
                    }
                  : o
              );
            ordersRef.current = applyBlock(ordersRef.current);
            setOrders((prev) => applyBlock(prev));
            if (uid && matched.firestoreId) {
              void updateDeliveryEventInFirestore(matched, {
                status: "Sender Blocked",
                platformStatus: "cancelled",
                confirmationState: "confirmed",
                holdExpiresAt: 0,
              })
                .then(() =>
                  recordConsentDecisionInFirestore(uid, {
                    deliveryEventId: matched.firestoreId!,
                    orderId: matched.id,
                    decision: "block",
                    channel: "voice",
                    explicitConfirmation: true,
                    reason,
                    platformConfirmed: false,
                    providerMode: matched.providerMode ?? "simulated",
                  })
                )
                .catch((e) =>
                  reportFirestoreWriteError(
                    e,
                    `Failed saving sender block for ${matched.id}`
                  )
                )
                .finally(() => {
                  inFlightOrderActionsRef.current.delete(matched.id);
                });
            } else {
              inFlightOrderActionsRef.current.delete(matched.id);
            }
            if (!sentWebhookOrderIdsRef.current.has(matched.id)) {
              sentWebhookOrderIdsRef.current.add(matched.id);
              void dispatchPlatformWebhook(matched.id, "reject");
            }
          }
          appendIncident(
            {
              orderId: matched?.id ?? (orderRef || sender),
              platform: matched?.platform ?? "System",
              action: "Sender Blocked",
              reason,
              evidence:
                buildOrderEvidence(matched) ?? `Blocked sender: ${sender}`,
            },
            { skipServerRecord: true }
          );
          break;
        }
        case "set_policy": {
          const rule = String(args.rule ?? "").trim();
          const reason = String(args.reason ?? "Voice policy configured");
          if (rule) {
            recordDecisionTiming();
            const nextPolicies: PolicyRule[] = [
              {
                id: `pol-${Date.now()}`,
                rule,
                createdAt: currentTimestampLabel(),
              },
              ...policiesRef.current,
            ];
            setPolicies(nextPolicies);
            persistAddressState(
              blockedSendersRef.current,
              nextPolicies,
              addressLockRef.current
            );

            if (/cod/i.test(rule) && /reject|block|deny/i.test(rule)) {
              const affectedCodOrders = ordersRef.current.filter(
                (o) =>
                  o.paymentType === "COD" &&
                  !isTerminalStatus(o.status) &&
                  !inFlightOrderActionsRef.current.has(o.id)
              );
              for (const affected of affectedCodOrders) {
                void handleConfirmOrderDecision(
                  affected,
                  "reject",
                  "voice",
                  `Voice policy applied: ${rule}`
                );
              }
            }
            appendIncident(
              {
                orderId: "Policy",
                platform: "System",
                action: "Policy Set",
                reason: `${rule} — ${reason}`,
                evidence: `Rule persisted for ${residentProfileRef.current.address}`,
              },
              { skipServerRecord: true }
            );
          }
          break;
        }
        case "lock_address": {
          const hoursRaw = Number(args.hours);
          const hours =
            Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : 24;
          const reason = String(
            args.reason ?? "Address locked by resident by voice"
          );
          recordDecisionTiming();
          const nextLock: AddressLockState = {
            locked: true,
            hours,
            reason,
            lockedAt: currentTimestampLabel(),
          };
          setAddressLock(nextLock);
          persistAddressState(
            blockedSendersRef.current,
            policiesRef.current,
            nextLock
          );
          appendIncident(
            {
              orderId: "Address",
              platform: "System",
              action: `Address Locked (${hours}h)`,
              reason,
              evidence: residentProfileRef.current.address,
            },
            { skipServerRecord: true }
          );
          break;
        }
        case "alert_contact": {
          const orderRef =
            String(args.orderId ?? "General").trim() || "General";
          const message = String(
            args.message ?? "Suspicious delivery flagged at home address."
          );
          const reason = String(
            args.reason ?? "Resident requested emergency contact alert"
          );
          const matched = findOrder(orderRef);
          const contact = `${residentProfileRef.current.emergencyContactName} (${residentProfileRef.current.emergencyContactPhone})`;
          appendIncident(
            {
              orderId: matched?.id ?? orderRef,
              platform: matched?.platform ?? "System",
              action: "Emergency Contact Alerted",
              reason: `${reason} — "${message}"`,
              evidence: `Simulated SMS/alert sent to ${contact}`,
            },
            { skipServerRecord: true }
          );
          break;
        }
        case "log_incident": {
          const orderRef =
            String(args.orderId ?? "Unreported").trim() || "Unreported";
          const action = String(args.action ?? "Incident Logged");
          const reason = String(args.reason ?? "Logged during guardian call");
          const matched = findOrder(orderRef);
          appendIncident(
            {
              orderId: matched?.id ?? orderRef,
              platform: matched?.platform ?? "System",
              action,
              reason,
              evidence: buildOrderEvidence(matched),
            },
            { skipServerRecord: true }
          );
          break;
        }
        case "end_call": {
          // Automatic call termination is handled gracefully in useLiveCall + server.ts.
          break;
        }
      }
    },
    [
      appendIncident,
      buildOrderEvidence,
      dispatchPlatformWebhook,
      handleConfirmOrderDecision,
      persistAddressState,
      recordDecisionTiming,
      reportFirestoreWriteError,
    ]
  );

  const handleVoiceCallEnded = useCallback(
    (summary: CallUsageSummary) => {
      if (summary.estimatedCostUsd > 0) {
        setLastCallCostUsd(summary.estimatedCostUsd);
      }
      window.setTimeout(() => {
        void refreshServerUsageMetrics();
        void refreshServerIncidentsAndLogs();
      }, 450);
    },
    [refreshServerIncidentsAndLogs, refreshServerUsageMetrics]
  );

  const {
    status,
    error,
    isMuted,
    agentSpeaking,
    audioOutputBlocked,
    userLevel,
    agentLevel,
    elapsedSeconds,
    responseLatencyMs,
    activeOrder,
    transcript,
    bargeInCount,
    bargeInEvents,
    detectedLanguage,
    voiceInputSeconds,
    voiceOutputSeconds,
    startCall,
    endCall,
    toggleMute,
    enableSpeakerAudio,
  } = useLiveCall({
    onToolCall: handleToolCall,
    onCallEnded: handleVoiceCallEnded,
    onUsageMetric: upsertServerUsageMetric,
  });

  useEffect(() => {
    callStatusRef.current = status;
    const isInCall = status === "connecting" || status === "active";
    if (isInCall) {
      if (callPausedStartedAtRef.current === null) {
        callPausedStartedAtRef.current = Date.now();
      }
      return;
    }
    if (callPausedStartedAtRef.current !== null) {
      const now = Date.now();
      const pausedMs = Math.max(0, now - callPausedStartedAtRef.current);
      callPausedStartedAtRef.current = null;
      const uid = firebaseUidRef.current;
      const updatesToPersist: Array<{
        order: DeliveryOrder;
        nextExpiry: number;
      }> = [];
      const extendHeld = (list: DeliveryOrder[]) =>
        list.map((o) => {
          if (
            o.status !== "Held, waiting for resident" ||
            o.holdExpiresAt == null ||
            inFlightOrderActionsRef.current.has(o.id)
          ) {
            return o;
          }
          const nextExpiry = Math.max(o.holdExpiresAt + pausedMs, now + 8000);
          updatesToPersist.push({ order: o, nextExpiry });
          return { ...o, holdExpiresAt: nextExpiry };
        });
      const updated = extendHeld(ordersRef.current);
      ordersRef.current = updated;
      setOrders(updated);
      if (uid) {
        for (const item of updatesToPersist) {
          if (item.order.firestoreId) {
            void updateDeliveryEventInFirestore(item.order, {
              holdExpiresAt: item.nextExpiry,
            }).catch(() => {});
          }
        }
      }
    }
  }, [status]);

  useEffect(() => {
    activeOrderRef.current = activeOrder;
  }, [activeOrder]);

  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
  const voiceCardRef = useRef<HTMLDivElement | null>(null);
  const prevCallStatusRef = useRef<string>("idle");

  useEffect(() => {
    const el = transcriptScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [transcript]);

  useEffect(() => {
    const prev = prevCallStatusRef.current;
    prevCallStatusRef.current = status;
    if (
      prev === "idle" &&
      (status === "connecting" || status === "active") &&
      activeTab === "guardian"
    ) {
      voiceCardRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, [activeTab, status]);

  useEffect(() => {
    if (status === "active") {
      const audioCostUsd =
        voiceInputSeconds * LIVE_AUDIO_INPUT_PRICE +
        voiceOutputSeconds * LIVE_AUDIO_OUTPUT_PRICE;
      setLastCallCostUsd(
        audioCostUsd > 0 ? audioCostUsd : elapsedSeconds * LIVE_AUDIO_INPUT_PRICE
      );
    }
  }, [elapsedSeconds, status, voiceInputSeconds, voiceOutputSeconds]);

  // Auto-cancel countdown timer for orders marked "Held, waiting for resident"
  const hasHeldOrders = useMemo(
    () =>
      orders.some(
        (o) =>
          o.status === "Held, waiting for resident" && o.holdExpiresAt != null
      ),
    [orders]
  );

  useEffect(() => {
    if (!hasHeldOrders) return;

    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);

      if (
        callStatusRef.current === "active" ||
        callStatusRef.current === "connecting"
      ) {
        return;
      }

      if (
        !residentProfileRef.current.rules.autoCancelOnTimeout ||
        emergencyStopRef.current
      ) {
        return;
      }

      const expiredOrders = ordersRef.current.filter(
        (o) =>
          o.status === "Held, waiting for resident" &&
          o.holdExpiresAt != null &&
          now >= o.holdExpiresAt &&
          !processedTimeoutIdsRef.current.has(o.id) &&
          !inFlightOrderActionsRef.current.has(o.id)
      );

      if (expiredOrders.length === 0) return;

      for (const expired of expiredOrders) {
        processedTimeoutIdsRef.current.add(expired.id);
      }

      const expiredSet = new Set(expiredOrders.map((o) => o.id));
      const applyTimeout = (list: DeliveryOrder[]) =>
        list.map((o) =>
          expiredSet.has(o.id)
            ? {
                ...o,
                status: "Auto-Cancelled" as const,
                platformStatus: "cancelled" as const,
                confirmationState: "confirmed" as const,
                holdExpiresAt: null,
              }
            : o
        );
      ordersRef.current = applyTimeout(ordersRef.current);
      setOrders((prev) => applyTimeout(prev));

      const uid = firebaseUidRef.current;
      for (const expired of expiredOrders) {
        if (uid && expired.firestoreId) {
          void updateDeliveryEventInFirestore(expired, {
            status: "Auto-Cancelled",
            platformStatus: "cancelled",
            confirmationState: "confirmed",
            holdExpiresAt: 0,
          })
            .then(() =>
              recordConsentDecisionInFirestore(uid, {
                deliveryEventId: expired.firestoreId!,
                orderId: expired.id,
                decision: "timeout",
                channel: "timeout",
                explicitConfirmation: false,
                reason: "Auto-cancelled after resident countdown expired",
                platformConfirmed: false,
                providerMode: expired.providerMode ?? "simulated",
              })
            )
            .catch((e) =>
              reportFirestoreWriteError(
                e,
                `Failed recording auto-cancel for ${expired.id}`
              )
            );
        }
        if (!sentWebhookOrderIdsRef.current.has(expired.id)) {
          sentWebhookOrderIdsRef.current.add(expired.id);
          void dispatchPlatformWebhook(expired.id, "timeout");
        }
        appendIncident({
          orderId: expired.id,
          platform: expired.platform,
          action: "Auto-Cancelled",
          reason: "auto-cancelled, no response",
          evidence: buildOrderEvidence(expired),
        });
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    appendIncident,
    buildOrderEvidence,
    dispatchPlatformWebhook,
    hasHeldOrders,
    reportFirestoreWriteError,
  ]);

  const handleManualStartCall = useCallback(() => {
    setMicNotice(null);
    if (emergencyStopRef.current) {
      setMicNotice(
        "Emergency Stop is active. Resume agent operations in Governance to place Live Voice calls."
      );
      return;
    }
    alertStartedAtRef.current = performance.now();
    void startCall({
      focusedOrder: null,
      orders,
      policies,
      addressLock,
      residentProfile,
    });
  }, [addressLock, orders, policies, residentProfile, startCall]);

  const handleReportUnwantedCall = useCallback(() => {
    setMicNotice(null);
    if (emergencyStopRef.current) {
      setMicNotice(
        "Emergency Stop is active. Resume agent operations in Governance before starting a call."
      );
      return;
    }
    alertStartedAtRef.current = performance.now();
    void startCall({
      focusedOrder: null,
      reportUnwantedMode: true,
      orders,
      policies,
      addressLock,
      residentProfile,
    });
  }, [addressLock, orders, policies, residentProfile, startCall]);

  const handleReviewRiskyOrder = useCallback(
    (order: DeliveryOrder) => {
      setMicNotice(null);
      if (emergencyStopRef.current) {
        setMicNotice(
          "Emergency Stop is active. Review or confirm held orders manually in Governance."
        );
        return;
      }
      alertStartedAtRef.current = performance.now();
      void startCall({
        focusedOrder: order,
        orders,
        policies,
        addressLock,
        residentProfile,
      });
    },
    [addressLock, orders, policies, residentProfile, startCall]
  );

  const executeSimulatedCandidate = useCallback(
    async (
      orderDraft: Omit<
        DeliveryOrder,
        "status" | "platformStatus" | "consentDecision"
      >,
      consentRequest: ReturnType<
        typeof createSimulatedOrderCandidate
      >["consentRequest"],
      prewarmedPromise: Promise<PrewarmedAudio | null>,
      getPrewarmError: () => string | null
    ) => {
      setAnalyzingRisk(true);
      lastConsentPlatformRef.current = orderDraft.platform;
      setIntegrationSnapshot((prev) => ({
        ...prev,
        consentRequest,
        consentResponse: null,
        consentTimestamp: currentTimestampLabel(),
      }));

      try {
        const candidateEvent: DeliveryOrder = {
          ...orderDraft,
          status: "Pending Review",
          platformStatus: "held",
          consentDecision: "hold",
          riskLevel: "High",
          riskReason: "Evaluating via Kaapaan AI agent...",
        };

        const [agentResult, prewarmed] = await Promise.all([
          processDeliveryWithAgent({
            deliveryEvent: candidateEvent,
            residentProfile: residentProfileRef.current,
            policies: policiesRef.current,
            blockedSenders: blockedSendersRef.current,
            addressLock: addressLockRef.current,
            recentOrders: ordersRef.current,
            governance: {
              role: governanceRoleRef.current,
              emergencyStop: emergencyStopRef.current,
              consentPreferences: consentPrefsRef.current,
            },
          }),
          prewarmedPromise,
        ]);

        const consentResult: ConsentCheckResponse = {
          decision: agentResult.finalDecision,
          risk: agentResult.riskLevel,
          reason: agentResult.riskReason,
          simulated: agentResult.simulated,
          usage: {
            modelName: agentResult.usage.modelName,
            promptTokens: agentResult.usage.promptTokens,
            outputTokens: agentResult.usage.outputTokens,
            latencyMs: agentResult.usage.latencyMs,
          },
        };

        lastConsentPlatformRef.current = null;
        upsertServerUsageMetric(agentResult.usageMetric);
        void refreshServerIncidentsAndLogs();
        setIntegrationSnapshot((prev) => ({
          ...prev,
          consentRequest,
          consentResponse: consentResult,
          agentResponse: agentResult,
          consentTimestamp: currentTimestampLabel(),
        }));

        const createdAt = Date.now();
        setNowMs(createdAt);

        const isHeld = agentResult.finalDecision === "hold";
        const isBlocked = agentResult.finalDecision === "block";

        if (isHeld) {
          alertStartedAtRef.current = performance.now();
        }

        const holdExpiresAt =
          isHeld &&
          residentProfileRef.current.rules.autoCancelOnTimeout &&
          !emergencyStopRef.current
            ? createdAt +
              residentProfileRef.current.rules.demoTimerSeconds * 1000
            : null;

        const createdOrder: DeliveryOrder = {
          ...orderDraft,
          status: agentResult.orderStatus,
          platformStatus: agentResult.platformStatus,
          consentDecision: agentResult.finalDecision,
          riskLevel: agentResult.riskLevel,
          riskReason: agentResult.riskReason || consentResult.reason,
          confirmationState: agentResult.confirmationState,
          holdExpiresAt,
        };

        const uid = firebaseUidRef.current;
        let persistedOrder: DeliveryOrder = createdOrder;
        if (uid) {
          const savedEventId = await createDeliveryEventInFirestore(
            uid,
            createdOrder
          );
          persistedOrder = {
            ...createdOrder,
            firestoreId: savedEventId,
          };
        }

        const nextOrders = [
          persistedOrder,
          ...ordersRef.current.filter(
            (o) =>
              o.id !== persistedOrder.id &&
              (!persistedOrder.firestoreId ||
                o.firestoreId !== persistedOrder.firestoreId)
          ),
        ];
        ordersRef.current = nextOrders;
        setOrders((prev) =>
          prev.some(
            (o) =>
              o.id === persistedOrder.id ||
              (persistedOrder.firestoreId !== undefined &&
                o.firestoreId === persistedOrder.firestoreId)
          )
            ? prev.map((o) =>
                o.id === persistedOrder.id ||
                (persistedOrder.firestoreId !== undefined &&
                  o.firestoreId === persistedOrder.firestoreId)
                  ? persistedOrder
                  : o
              )
            : [persistedOrder, ...prev]
        );

        if (uid && persistedOrder.firestoreId) {
          await recordConsentDecisionInFirestore(uid, {
            deliveryEventId: persistedOrder.firestoreId,
            orderId: persistedOrder.id,
            decision: isBlocked
              ? "block"
              : isHeld
                ? "hold"
                : "approve",
            channel: "auto_policy",
            explicitConfirmation: false,
            reason: persistedOrder.riskReason ?? consentResult.reason,
            platformConfirmed: false,
            providerMode: persistedOrder.providerMode ?? "simulated",
          });
        }

        if (isBlocked) {
          appendIncident({
            orderId: persistedOrder.id,
            platform: persistedOrder.platform,
            action: "Blocked by Policy/Agent",
            reason: persistedOrder.riskReason ?? consentResult.reason,
            evidence: buildOrderEvidence(persistedOrder),
          });
        }

        if (
          isHeld &&
          !emergencyStopRef.current &&
          consentPrefsRef.current.voiceScreeningEnabled &&
          callStatusRef.current !== "active" &&
          callStatusRef.current !== "connecting"
        ) {
          if (prewarmed) {
            void startCall({
              focusedOrder: persistedOrder,
              orders: nextOrders,
              policies: policiesRef.current,
              addressLock: addressLockRef.current,
              residentProfile: residentProfileRef.current,
              prewarmed,
            });
          } else {
            setMicNotice(
              getPrewarmError() ??
                `Order ${persistedOrder.id} held for explicit consent. Allow microphone access or confirm in Governance.`
            );
          }
        } else if (prewarmed) {
          releasePrewarmedAudio(prewarmed);
        }
      } catch (err) {
        const prewarmed = await prewarmedPromise.catch(() => null);
        if (prewarmed) {
          releasePrewarmedAudio(prewarmed);
        }
        const msg = extractFirestoreErrorMessage(
          err,
          "Consent-check & agent workflow failed."
        );
        setFirestoreError(msg);
        setRiskError(msg);
      } finally {
        setAnalyzingRisk(false);
      }
    },
    [
      appendIncident,
      buildOrderEvidence,
      refreshServerIncidentsAndLogs,
      startCall,
      upsertServerUsageMetric,
    ]
  );

  const preparePrewarmForSimulation = useCallback(() => {
    const shouldPrewarm =
      !emergencyStopRef.current &&
      consentPrefsRef.current.voiceScreeningEnabled &&
      callStatusRef.current !== "active" &&
      callStatusRef.current !== "connecting";

    let prewarmErrorMsg: string | null = null;
    const prewarmPromise: Promise<PrewarmedAudio | null> = shouldPrewarm
      ? prewarmCallAudio().catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn("Prewarm microphone unavailable:", msg);
          prewarmErrorMsg = /dismissed/i.test(msg)
            ? "Microphone permission prompt was dismissed. Allow microphone access in your browser site settings, then click Call me to review order."
            : "Microphone access was blocked. Allow microphone permission to take the automatic verification call.";
          return null;
        })
      : Promise.resolve(null);

    return {
      prewarmPromise,
      getPrewarmError: () => prewarmErrorMsg,
    };
  }, []);

  const handleSimulateOrder = useCallback(
    async (platform: DeliveryPlatform) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError(
          "Auditor role is read-only. Switch to Owner or Guardian role to simulate deliveries."
        );
        return;
      }

      setMicNotice(null);
      setRiskError(null);
      const { prewarmPromise, getPrewarmError } = preparePrewarmForSimulation();
      const seq = ++orderSeqRef.current;
      const orderId = `ORD-${4800 + seq}`;
      const { orderDraft, consentRequest } = createSimulatedOrderCandidate(
        platform,
        orderId,
        residentProfileRef.current.address
      );
      await executeSimulatedCandidate(
        orderDraft,
        consentRequest,
        prewarmPromise,
        getPrewarmError
      );
    },
    [executeSimulatedCandidate, preparePrewarmForSimulation]
  );

  const handleSimulateCustomOrder = useCallback(
    async (input: CustomOrderInput) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError(
          "Auditor role is read-only. Switch to Owner or Guardian role to simulate deliveries."
        );
        return;
      }

      setMicNotice(null);
      setRiskError(null);
      const { prewarmPromise, getPrewarmError } = preparePrewarmForSimulation();
      const seq = ++orderSeqRef.current;
      const orderId = `ORD-${4800 + seq}`;
      const { orderDraft, consentRequest } = createCustomOrderCandidate({
        ...input,
        orderId,
        address: residentProfileRef.current.address,
      });
      await executeSimulatedCandidate(
        orderDraft,
        consentRequest,
        prewarmPromise,
        getPrewarmError
      );
    },
    [executeSimulatedCandidate, preparePrewarmForSimulation]
  );

  const handleTrustSender = useCallback(
    async (sender: string, order: DeliveryOrder) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError("Auditor role is read-only.");
        return;
      }
      const cleanSender = sender.trim();
      if (!cleanSender) return;
      const currentProfile = residentProfileRef.current;
      const alreadyTrusted = currentProfile.trustedSenders.some(
        (s) => s.trim().toLowerCase() === cleanSender.toLowerCase()
      );
      if (alreadyTrusted) return;

      const nextProfile: ResidentProfile = {
        ...currentProfile,
        trustedSenders: [cleanSender, ...currentProfile.trustedSenders].slice(
          0,
          30
        ),
      };
      residentProfileRef.current = nextProfile;
      setResidentProfile(nextProfile);

      const uid = firebaseUidRef.current;
      if (uid) {
        try {
          await saveProfileAndAddressToFirestore(
            uid,
            nextProfile,
            hasCompletedSetup,
            blockedSendersRef.current,
            policiesRef.current,
            addressLockRef.current
          );
        } catch (err) {
          reportFirestoreWriteError(err, `Failed adding ${cleanSender} to trusted senders`);
        }
      }
      appendIncident({
        orderId: order.id,
        platform: order.platform,
        action: "Sender Trusted",
        reason: `Resident marked "${cleanSender}" as a trusted sender.`,
        evidence: buildOrderEvidence(order),
      });
    },
    [appendIncident, buildOrderEvidence, hasCompletedSetup, reportFirestoreWriteError]
  );

  const handleUnblockSender = useCallback(
    (sender: string) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError("Auditor role is read-only.");
        return;
      }
      const cleanSender = sender.trim();
      const nextBlocked = blockedSendersRef.current.filter(
        (s) => s.trim().toLowerCase() !== cleanSender.toLowerCase()
      );
      if (nextBlocked.length === blockedSendersRef.current.length) return;
      blockedSendersRef.current = nextBlocked;
      setBlockedSenders(nextBlocked);
      persistAddressState(
        nextBlocked,
        policiesRef.current,
        addressLockRef.current
      );
      appendIncident({
        orderId: "Address",
        platform: "System",
        action: "Sender Unblocked",
        reason: `Resident unblocked "${cleanSender}" from doorstep blocklist.`,
        evidence: residentProfileRef.current.address,
      });
    },
    [appendIncident, persistAddressState]
  );

  const handleBlockSenderFromOrder = useCallback(
    (sender: string, order: DeliveryOrder) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError("Auditor role is read-only.");
        return;
      }
      if (emergencyStopRef.current) {
        setRiskError("Emergency Stop is active.");
        return;
      }
      const cleanSender = sender.trim();
      if (!cleanSender) return;
      const alreadyBlocked = blockedSendersRef.current.some(
        (s) => s.trim().toLowerCase() === cleanSender.toLowerCase()
      );
      const nextBlocked = alreadyBlocked
        ? blockedSendersRef.current
        : [cleanSender, ...blockedSendersRef.current].slice(0, 50);
      blockedSendersRef.current = nextBlocked;
      setBlockedSenders(nextBlocked);
      persistAddressState(
        nextBlocked,
        policiesRef.current,
        addressLockRef.current
      );

      const uid = firebaseUidRef.current;
      if (
        !isTerminalStatus(order.status) &&
        !inFlightOrderActionsRef.current.has(order.id)
      ) {
        inFlightOrderActionsRef.current.add(order.id);
        processedTimeoutIdsRef.current.add(order.id);
        const applyBlock = (list: DeliveryOrder[]) =>
          list.map((o) =>
            o.id === order.id
              ? {
                  ...o,
                  status: "Sender Blocked" as const,
                  platformStatus: "cancelled" as const,
                  confirmationState: "confirmed" as const,
                  holdExpiresAt: null,
                }
              : o
          );
        ordersRef.current = applyBlock(ordersRef.current);
        setOrders((prev) => applyBlock(prev));

        if (uid && order.firestoreId) {
          void updateDeliveryEventInFirestore(order, {
            status: "Sender Blocked",
            platformStatus: "cancelled",
            confirmationState: "confirmed",
            holdExpiresAt: 0,
          })
            .then(() =>
              recordConsentDecisionInFirestore(uid, {
                deliveryEventId: order.firestoreId!,
                orderId: order.id,
                decision: "block",
                channel: "human_review",
                explicitConfirmation: true,
                reason: `Sender "${cleanSender}" blocked from dashboard`,
                platformConfirmed: false,
                providerMode: order.providerMode ?? "simulated",
              })
            )
            .catch((e) =>
              reportFirestoreWriteError(
                e,
                `Failed saving sender block for ${order.id}`
              )
            )
            .finally(() => {
              inFlightOrderActionsRef.current.delete(order.id);
            });
        } else {
          inFlightOrderActionsRef.current.delete(order.id);
        }

        if (!sentWebhookOrderIdsRef.current.has(order.id)) {
          sentWebhookOrderIdsRef.current.add(order.id);
          void dispatchPlatformWebhook(order.id, "reject");
        }
      }

      appendIncident({
        orderId: order.id,
        platform: order.platform,
        action: "Sender Blocked",
        reason: `Resident blocked "${cleanSender}" for future deliveries.`,
        evidence: buildOrderEvidence(order),
      });
    },
    [
      appendIncident,
      buildOrderEvidence,
      dispatchPlatformWebhook,
      persistAddressState,
      reportFirestoreWriteError,
    ]
  );

  const handleGenerateComplaintDraft = useCallback(
    async (incident: IncidentEntry) => {
      if (draftingIncidentId) return;
      setDraftingIncidentId(incident.id);
      try {
        const draft = await generateIncidentComplaintDraft({
          incidentId: incident.id,
          orderId: incident.orderId,
          platform: incident.platform,
          action: incident.action,
          reason: incident.reason,
          evidence: incident.evidence,
          residentName: residentProfileRef.current.residentName,
          address: residentProfileRef.current.address,
        });
        setComplaintDraftById((prev) => ({
          ...prev,
          [incident.id]: draft,
        }));
        setServerIncidents((prev) =>
          prev.map((item) =>
            item.id === incident.id
              ? { ...item, complaintDraft: draft }
              : item
          )
        );
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to generate complaint draft.";
        setRiskError(msg);
      } finally {
        setDraftingIncidentId(null);
      }
    },
    [draftingIncidentId]
  );

  const handleEnforceRetention = useCallback(async () => {
    if (governanceRoleRef.current === "auditor") return;
    setSavingGovernance(true);
    setRetentionNotice(null);
    try {
      const result = await enforceRetentionPolicy(
        consentPrefsRef.current.retentionDays
      );
      await Promise.all([
        refreshServerUsageMetrics(),
        refreshServerIncidentsAndLogs(),
      ]);
      setRetentionNotice(
        `Applied ${consentPrefsRef.current.retentionDays}d retention: pruned ${result.prunedCount} older ${result.prunedCount === 1 ? "record" : "records"}.`
      );
    } catch (err) {
      reportFirestoreWriteError(err, "Failed applying retention window");
    } finally {
      setSavingGovernance(false);
    }
  }, [
    refreshServerIncidentsAndLogs,
    refreshServerUsageMetrics,
    reportFirestoreWriteError,
  ]);

  const handleClearOrders = useCallback(() => {
    if (governanceRoleRef.current === "auditor") {
      setRiskError("Auditor role is read-only.");
      return;
    }
    const uid = firebaseUidRef.current;
    for (const o of ordersRef.current) {
      hiddenOrderIdsRef.current.add(o.firestoreId || o.id);
      processedTimeoutIdsRef.current.add(o.id);
    }
    sentWebhookOrderIdsRef.current.clear();
    lastConsentPlatformRef.current = null;
    ordersRef.current = [];
    setOrders([]);
    setRiskError(null);
    setMicNotice(null);
    if (uid) {
      void clearOrdersInFirestore(uid).catch((e) =>
        reportFirestoreWriteError(e, "Failed clearing delivery orders")
      );
    }
  }, [reportFirestoreWriteError]);

  const handleSaveSetup = useCallback(
    async (nextProfile: ResidentProfile) => {
      if (governanceRoleRef.current === "auditor") {
        setRiskError("Auditor role cannot edit protection setup.");
        setShowSetup(false);
        return;
      }
      const hydratedProfile: ResidentProfile = {
        ...nextProfile,
        governanceRole: governanceRoleRef.current,
        emergencyStop: emergencyStopRef.current,
        consentPreferences: consentPrefsRef.current,
      };
      const prevProfile = residentProfileRef.current;
      const riskRulesChanged =
        JSON.stringify(prevProfile.trustedSenders) !==
          JSON.stringify(hydratedProfile.trustedSenders) ||
        JSON.stringify(prevProfile.trustedStores) !==
          JSON.stringify(hydratedProfile.trustedStores) ||
        JSON.stringify(prevProfile.rules) !==
          JSON.stringify(hydratedProfile.rules);
      const hasMutableOrders = ordersRef.current.some(
        (o) => !isTerminalStatus(o.status)
      );

      setResidentProfile(hydratedProfile);
      setHasCompletedSetup(true);
      setShowSetup(false);
      const uid = firebaseUidRef.current;
      if (uid) {
        try {
          await saveProfileAndAddressToFirestore(
            uid,
            hydratedProfile,
            true,
            blockedSendersRef.current,
            policiesRef.current,
            addressLockRef.current
          );
        } catch (err) {
          reportFirestoreWriteError(err, "Unable to save setup to Cloud Firestore");
        }
      }
      if (riskRulesChanged && hasMutableOrders) {
        void runRiskAnalysis(
          ordersRef.current,
          hydratedProfile,
          policiesRef.current
        );
      }
    },
    [reportFirestoreWriteError, runRiskAnalysis]
  );

  const handleRemovePolicy = useCallback(
    (id: string) => {
      if (governanceRoleRef.current === "auditor") return;
      const next = policiesRef.current.filter((p) => p.id !== id);
      setPolicies(next);
      persistAddressState(
        blockedSendersRef.current,
        next,
        addressLockRef.current
      );
    },
    [persistAddressState]
  );

  const handleToggleEmergencyLock = useCallback(() => {
    if (governanceRoleRef.current === "auditor") {
      setRiskError("Auditor role cannot toggle address locks.");
      return;
    }
    const nextLock: AddressLockState = addressLock.locked
      ? {
          locked: false,
          hours: null,
          reason: null,
          lockedAt: null,
        }
      : {
          locked: true,
          hours: 24,
          reason: "Emergency manual address lock",
          lockedAt: currentTimestampLabel(),
        };
    setAddressLock(nextLock);
    persistAddressState(
      blockedSendersRef.current,
      policiesRef.current,
      nextLock
    );
    appendIncident({
      orderId: "Address",
      platform: "System",
      action: addressLock.locked ? "Address Unlocked" : "Address Locked (24h)",
      reason: addressLock.locked
        ? "Resident restored protected delivery screening"
        : "Emergency Lock my address button triggered",
      evidence: residentProfile.address,
    });
  }, [
    addressLock.locked,
    appendIncident,
    persistAddressState,
    residentProfile.address,
  ]);

  const handleChangeGovernanceRole = useCallback(
    async (nextRole: GovernanceRole) => {
      if (nextRole === "owner" && persistedGovernanceRole !== "owner") {
        setRiskError(
          "Privileged Owner role can only be assigned by trusted backend logic. Using Guardian permissions (or switch to Auditor read-only preview)."
        );
        return;
      }
      setRiskError(null);
      setGovernanceRole(nextRole);
      appendIncident({
        orderId: "Governance",
        platform: "System",
        action: `View switched to ${nextRole}`,
        reason: `Operator switched active session view to ${nextRole}.`,
      });
    },
    [appendIncident, persistedGovernanceRole]
  );

  const handleToggleEmergencyStop = useCallback(async () => {
    if (governanceRoleRef.current === "auditor") return;
    const uid = firebaseUidRef.current;
    const nextStop = !emergencyStopRef.current;
    setEmergencyStop(nextStop);
    if (nextStop && callStatusRef.current === "active") {
      endCall();
    }
    if (!uid) return;
    setSavingGovernance(true);
    try {
      await updateGovernanceSettingsInFirestore(uid, {
        emergencyStop: nextStop,
        consentPreferences: consentPrefsRef.current,
      });
      appendIncident({
        orderId: "Governance",
        platform: "System",
        action: nextStop ? "Emergency Stop Enabled" : "Emergency Stop Cleared",
        reason: nextStop
          ? "Autonomous Gemini actions and simulated webhooks paused."
          : "Autonomous delivery screening resumed.",
      });
    } catch (err) {
      setEmergencyStop(!nextStop);
      reportFirestoreWriteError(err, "Failed saving Emergency Stop setting");
    } finally {
      setSavingGovernance(false);
    }
  }, [appendIncident, endCall, reportFirestoreWriteError]);

  const handleUpdateConsentPreferences = useCallback(
    async (nextPrefs: ConsentPreferences) => {
      if (governanceRoleRef.current === "auditor") return;
      const uid = firebaseUidRef.current;
      const previousPrefs = consentPrefsRef.current;
      setConsentPreferences(nextPrefs);
      if (!uid) return;
      setSavingGovernance(true);
      try {
        await updateGovernanceSettingsInFirestore(uid, {
          emergencyStop: emergencyStopRef.current,
          consentPreferences: nextPrefs,
        });
      } catch (err) {
        setConsentPreferences(previousPrefs);
        reportFirestoreWriteError(err, "Failed saving consent preferences");
      } finally {
        setSavingGovernance(false);
      }
    },
    [reportFirestoreWriteError]
  );

  const pendingConfirmationOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.status === "Held, waiting for resident" ||
          o.status === "Pending Review"
      ),
    [orders]
  );

  const blockedCount = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.status === "Rejected" ||
          o.status === "Sender Blocked" ||
          o.status === "Auto-Cancelled"
      ).length,
    [orders]
  );

  const suspiciousTotal = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.riskLevel === "High" ||
          o.status === "Rejected" ||
          o.status === "Sender Blocked" ||
          o.status === "Auto-Cancelled"
      ).length,
    [orders]
  );

  if (authLoading || !firebaseUser) {
    return (
      <AuthGate
        loading={authLoading}
        signingIn={signingIn}
        error={authError}
        onSignIn={() => void handleGoogleSignIn()}
      />
    );
  }

  if (hydratingFirestore) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] text-slate-700 text-sm">
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm px-6 py-5 flex items-center gap-3">
          <ShieldCheck
            className="w-5 h-5 text-[#0D6E52] animate-pulse"
            aria-hidden="true"
          />
          <span>Loading your protected household data from Cloud Firestore...</span>
        </div>
      </div>
    );
  }

  if (showSetup) {
    return (
      <SetupScreen
        initialProfile={residentProfile}
        isEditing={hasCompletedSetup}
        onComplete={(profile) => void handleSaveSetup(profile)}
        onCancel={hasCompletedSetup ? () => setShowSetup(false) : undefined}
      />
    );
  }

  const isCallActive = status === "active";
  const isConnecting = status === "connecting";
  const canMutate = governanceRole !== "auditor";

  const activeEnergy = isCallActive
    ? Math.max(agentSpeaking ? agentLevel : 0, isMuted ? 0 : userLevel)
    : 0;

  const outerScale = 1 + activeEnergy * 0.24;
  const middleScale = 1 + activeEnergy * 0.14;

  const statusText = (() => {
    if (isConnecting) return "Connecting to guardian";
    if (isCallActive) {
      if (agentSpeaking) return "Guardian speaking";
      if (isMuted) return "Microphone muted";
      return "Listening";
    }
    if (status === "error") return "Connection interrupted";
    return "Ready for calls";
  })();

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900 selection:bg-emerald-100 selection:text-emerald-950">
      <header className="w-full border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <ShieldCheck
              className="w-5 h-5 text-[#0D6E52]"
              aria-hidden="true"
            />
            <span className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap">
              Kaapaan AI
            </span>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3">
            <div className="hidden lg:flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap">
              <span>{firebaseUser.email}</span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="font-[family-name:var(--font-mono)] text-slate-700 capitalize">
                {governanceRole}
              </span>
            </div>

            <button
              type="button"
              disabled={!canMutate}
              onClick={() => setShowSetup(true)}
              className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Protection setup</span>
            </button>

            <button
              type="button"
              disabled={!canMutate}
              onClick={handleToggleEmergencyLock}
              className={`inline-flex items-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${
                addressLock.locked
                  ? "bg-slate-900 hover:bg-slate-800 text-white focus-visible:ring-slate-900"
                  : "bg-red-600 hover:bg-red-700 text-white focus-visible:ring-red-600"
              }`}
            >
              {addressLock.locked ? (
                <>
                  <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Unlock address</span>
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Lock my address</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign out"
              aria-label="Sign out"
              className="inline-flex items-center justify-center min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer shrink-0"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <div
        role="status"
        className={`w-full border-b transition-colors ${
          emergencyStop
            ? "bg-red-100 border-red-300 text-red-950"
            : addressLock.locked
              ? "bg-red-50 border-red-200 text-red-900"
              : "bg-emerald-50/70 border-emerald-200/70 text-emerald-950"
        }`}
      >
        <div className="max-w-7xl mx-auto px-5 sm:px-8 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            {emergencyStop ? (
              <>
                <AlertOctagon
                  className="w-4 h-4 text-red-700 shrink-0"
                  aria-hidden="true"
                />
                <span>Emergency Stop Active · Autonomous agent &amp; calls paused</span>
              </>
            ) : addressLock.locked ? (
              <>
                <Lock
                  className="w-4 h-4 text-red-600 shrink-0"
                  aria-hidden="true"
                />
                <span>Address status: Locked</span>
                <span className="text-red-400" aria-hidden="true">
                  ·
                </span>
                <span className="font-normal text-red-800">
                  {addressLock.hours ?? 24}h lockdown ({addressLock.reason})
                </span>
              </>
            ) : (
              <>
                <ShieldCheck
                  className="w-4 h-4 text-[#0D6E52] shrink-0"
                  aria-hidden="true"
                />
                <span>Address status: Protected</span>
                <span className="text-emerald-700/40" aria-hidden="true">
                  ·
                </span>
                <span className="font-normal text-emerald-900/80">
                  {residentProfile.address}
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700">
            <span>
              Emergency contact: {residentProfile.emergencyContactName}
            </span>
            {policies.length > 0 && (
              <>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-900">
                  <span>
                    Policy: {policies[0].rule}
                    {policies.length > 1
                      ? ` (+${policies.length - 1} more)`
                      : ""}
                  </span>
                  {canMutate && (
                    <button
                      type="button"
                      onClick={() => handleRemovePolicy(policies[0].id)}
                      aria-label={`Remove policy ${policies[0].rule}`}
                      className="text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="w-full bg-white border-b border-slate-200/80">
        <nav
          aria-label="Kaapaan AI modules"
          className="max-w-7xl mx-auto px-5 sm:px-8 flex items-center gap-1 overflow-x-auto"
        >
          {(
            [
              {
                id: "guardian",
                label: "Guardian & Orders",
                icon: ShieldCheck,
                badge: orders.length > 0 ? orders.length : undefined,
              },
              {
                id: "governance",
                label: "Governance",
                icon: Shield,
                badge:
                  pendingConfirmationOrders.length > 0
                    ? pendingConfirmationOrders.length
                    : undefined,
              },
              {
                id: "integrations",
                label: "Integrations",
                icon: Cable,
              },
              {
                id: "economics",
                label: "Economics",
                icon: BarChart3,
              },
            ] as Array<{
              id: WorkspaceTab;
              label: string;
              icon: typeof ShieldCheck;
              badge?: number;
            }>
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-4 py-3 text-xs sm:text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? "border-[#0D6E52] text-[#0D6E52]"
                    : "border-transparent text-slate-600 hover:text-slate-900"
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-slate-500">
                    ({tab.badge})
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <main className="flex-1 w-full max-w-7xl mx-auto px-5 sm:px-8 py-6 sm:py-8 flex flex-col gap-6">
        {firestoreError && (
          <div
            role="alert"
            className="w-full px-4 py-3 rounded-xl border border-red-200 bg-red-50 text-red-900 text-xs sm:text-sm flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle
                className="w-4 h-4 mt-0.5 shrink-0 text-red-600"
                aria-hidden="true"
              />
              <span>{firestoreError}</span>
            </div>
            <button
              type="button"
              onClick={() => setFirestoreError(null)}
              aria-label="Dismiss Firestore error"
              className="text-red-500 hover:text-red-800 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}
        {activeTab === "guardian" && (
          <>
            <section
              aria-label="Protection metrics"
              className="w-full grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200/90 rounded-2xl shadow-sm divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80"
            >
              <div className="px-5 py-4">
                <div className="text-xs font-medium text-slate-500">
                  Suspicious orders blocked
                </div>
                <div className="mt-1 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
                  {blockedCount}
                  <span className="text-sm font-normal text-slate-400 ml-1">
                    / {suspiciousTotal}
                  </span>
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="text-xs font-medium text-slate-500">
                  Alert to decision
                </div>
                <div className="mt-1 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
                  {alertToDecisionSec !== null
                    ? `${alertToDecisionSec.toFixed(1)} s`
                    : "—"}
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="text-xs font-medium text-slate-500">
                  Response latency
                </div>
                <div className="mt-1 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
                  {responseLatencyMs !== null
                    ? `${responseLatencyMs} ms`
                    : "—"}
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="text-xs font-medium text-slate-500">
                  Est. cost per voice call
                </div>
                {(() => {
                  const latestVoiceMetric = usageMetrics.find(
                    (m) => m.type === "voice"
                  );
                  const displayCostUsd =
                    status === "active" || lastCallCostUsd > 0
                      ? lastCallCostUsd
                      : (latestVoiceMetric?.estimatedCostUsd ?? 0);
                  const displayCostInr = displayCostUsd * USD_TO_INR;
                  return (
                    <div className="mt-1 font-[family-name:var(--font-mono)] text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
                      ₹{displayCostInr.toFixed(2)}
                      <span className="text-xs font-normal text-slate-400 ml-1.5">
                        (${displayCostUsd.toFixed(4)})
                      </span>
                    </div>
                  );
                })()}
              </div>
            </section>

            <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div
                ref={voiceCardRef}
                className={`lg:col-span-5 lg:sticky lg:top-6 scroll-mt-6 w-full bg-white rounded-2xl p-6 sm:p-8 flex flex-col items-center text-center transition-all duration-200 ${
                  isCallActive && agentSpeaking
                    ? "border border-[#0D6E52]/60 ring-2 ring-[#0D6E52]/20 shadow-md"
                    : isCallActive
                      ? "border border-emerald-300 shadow-md"
                      : "border border-slate-200/90 shadow-sm"
                }`}
              >
                <div className="w-full flex items-center justify-between text-xs text-slate-500 pb-4 mb-5 border-b border-slate-100">
                  <span>Voice guardian</span>
                  <span className="font-[family-name:var(--font-mono)] tabular-nums text-slate-700">
                    Latency:{" "}
                    {responseLatencyMs !== null
                      ? `${responseLatencyMs} ms`
                      : "— ms"}
                  </span>
                </div>

                <div className="relative flex items-center justify-center w-40 h-40 sm:w-44 sm:h-44 mb-6">
                  <div
                    className="absolute inset-0 rounded-full bg-emerald-600/10 transition-transform duration-150 ease-out will-change-transform"
                    style={{
                      transform: `scale(${outerScale})`,
                      opacity: isCallActive ? 0.45 + activeEnergy * 0.55 : 0.2,
                    }}
                    aria-hidden="true"
                  />
                  <div
                    className="absolute inset-4 rounded-full border border-emerald-700/15 bg-emerald-50/70 transition-transform duration-150 ease-out will-change-transform"
                    style={{
                      transform: `scale(${middleScale})`,
                    }}
                    aria-hidden="true"
                  />
                  <div
                    className={`relative z-10 w-24 h-24 rounded-full flex items-center justify-center border transition-colors duration-200 ${
                      isCallActive
                        ? agentSpeaking
                          ? "bg-[#0D6E52] border-[#0A5740] text-white"
                          : "bg-slate-900 border-slate-800 text-white"
                        : isConnecting
                          ? "bg-slate-100 border-slate-200 text-slate-600"
                          : "bg-white border-slate-200 text-[#0D6E52]"
                    }`}
                  >
                    {isCallActive ? (
                      agentSpeaking ? (
                        <Volume2 className="w-8 h-8" aria-hidden="true" />
                      ) : isMuted ? (
                        <MicOff
                          className="w-8 h-8 text-slate-300"
                          aria-hidden="true"
                        />
                      ) : (
                        <Mic className="w-8 h-8" aria-hidden="true" />
                      )
                    ) : (
                      <ShieldCheck className="w-9 h-9" aria-hidden="true" />
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-center gap-2.5 text-sm font-medium text-slate-600 mb-2.5">
                  {isCallActive && (
                    <span
                      className="w-2 h-2 rounded-full bg-[#0D6E52]"
                      aria-hidden="true"
                    />
                  )}
                  <span>{statusText}</span>
                  {isCallActive && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-[family-name:var(--font-mono)] tabular-nums text-slate-900">
                        {formatDuration(elapsedSeconds)}
                      </span>
                    </>
                  )}
                </div>

                <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold tracking-tight text-slate-900 text-balance max-w-md mb-2">
                  {activeOrder
                    ? `Reviewing ${activeOrder.id}`
                    : isCallActive
                      ? "Delivery guardian on the line"
                      : "Doorstep delivery guardian"}
                </h1>

                <p className="text-sm text-slate-600 max-w-md leading-relaxed mb-5">
                  {activeOrder
                    ? `${activeOrder.platform} · ${activeOrder.store} · ₹${activeOrder.amount.toLocaleString("en-IN")} ${activeOrder.paymentType} · ${activeOrder.eta}`
                    : isCallActive
                      ? "Interrupt anytime in English, தமிழ், or Tanglish — Kaapaan stops immediately and adapts to your language."
                      : "A consent layer for your doorstep. Press Start call, click any High-risk order, or report an unwanted delivery."}
                </p>

                {(isCallActive || bargeInCount > 0) && (
                  <div className="w-full mb-5 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/80 text-left text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-700">
                        Language:{" "}
                        <span className="text-[#0D6E52]">{detectedLanguage}</span>
                      </span>
                      <span className="font-[family-name:var(--font-mono)] text-slate-600 tabular-nums">
                        Barge-ins: {bargeInCount} · Voice:{" "}
                        {(voiceInputSeconds + voiceOutputSeconds).toFixed(1)}s
                      </span>
                    </div>
                    {bargeInEvents.length > 0 && (
                      <div className="text-[11px] text-slate-600">
                        Last barge-in ({bargeInEvents[0].stopLatencyMs}ms stop):{" "}
                        <span className="text-slate-800 font-medium">
                          {bargeInEvents[0].callerText ||
                            "Caller interrupted guardian speech"}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {(error || micNotice) && (
                  <div
                    role="alert"
                    className="w-full mb-5 px-4 py-3 rounded-xl border border-red-200 bg-red-50 text-red-800 text-sm flex items-start gap-2.5 text-left"
                  >
                    <AlertCircle
                      className="w-4 h-4 mt-0.5 shrink-0 text-red-600"
                      aria-hidden="true"
                    />
                    <span>{error ?? micNotice}</span>
                  </div>
                )}

                {isCallActive && audioOutputBlocked && (
                  <div className="w-full mb-5 px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-950 text-sm flex flex-wrap items-center justify-between gap-3 text-left">
                    <span>Browser paused speaker playback for this call.</span>
                    <button
                      type="button"
                      onClick={() => void enableSpeakerAudio()}
                      className="inline-flex items-center gap-2 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-amber-900 hover:bg-amber-800 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Tap to enable speaker audio</span>
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center gap-3 w-full">
                  {!isCallActive && !isConnecting && (
                    <>
                      <button
                        type="button"
                        onClick={handleManualStartCall}
                        className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-7 py-3 rounded-xl bg-[#0D6E52] hover:bg-[#0A5740] active:scale-[0.99] text-white font-medium text-base transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D6E52] focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer"
                      >
                        <Phone className="w-4 h-4" aria-hidden="true" />
                        <span>Start call</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleReportUnwantedCall}
                        className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 py-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-medium text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer"
                      >
                        <ShieldAlert
                          className="w-4 h-4 text-amber-600"
                          aria-hidden="true"
                        />
                        <span>Report unwanted delivery</span>
                      </button>
                    </>
                  )}

                  {isConnecting && (
                    <>
                      <button
                        type="button"
                        disabled
                        className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-7 py-3 rounded-xl bg-slate-200 text-slate-600 font-medium text-base whitespace-nowrap cursor-not-allowed"
                      >
                        <span>Connecting...</span>
                      </button>
                      <button
                        type="button"
                        onClick={endCall}
                        className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 py-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium text-base transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <span>Cancel</span>
                      </button>
                    </>
                  )}

                  {isCallActive && (
                    <>
                      <button
                        type="button"
                        onClick={toggleMute}
                        className={`inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 rounded-xl border font-medium text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer ${
                          isMuted
                            ? "bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100"
                            : "bg-white border-slate-200 text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        {isMuted ? (
                          <MicOff className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Mic className="w-4 h-4" aria-hidden="true" />
                        )}
                        <span>{isMuted ? "Unmute" : "Mute"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={endCall}
                        className="inline-flex items-center justify-center gap-2 min-h-[48px] px-7 py-3 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-medium text-base transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer"
                      >
                        <PhoneOff className="w-4 h-4" aria-hidden="true" />
                        <span>End call</span>
                      </button>
                    </>
                  )}
                </div>

                {transcript.length > 0 && (
                  <div className="w-full mt-7 pt-5 border-t border-slate-200/80 text-left">
                    <h2 className="text-xs font-medium text-slate-500 mb-3">
                      Live conversation
                    </h2>
                    <div
                      ref={transcriptScrollRef}
                      className="max-h-48 overflow-y-auto space-y-3 pr-1"
                    >
                      {transcript.map((entry) => (
                        <div key={entry.id} className="text-sm leading-relaxed">
                          <span
                            className={`font-medium mr-2 ${
                              entry.speaker === "guardian"
                                ? "text-[#0D6E52]"
                                : "text-slate-900"
                            }`}
                          >
                            {entry.speaker === "guardian"
                              ? "Kaapaan:"
                              : "Caller:"}
                          </span>
                          <span className="text-slate-700">{entry.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="lg:col-span-7 w-full flex flex-col gap-6">
                <OrdersDashboard
                  orders={orders}
                  analyzingRisk={analyzingRisk}
                  riskError={riskError}
                  activeOrderId={activeOrder?.id}
                  blockedSenders={blockedSenders}
                  trustedSenders={residentProfile.trustedSenders}
                  autoCancelEnabled={residentProfile.rules.autoCancelOnTimeout}
                  nowMs={nowMs}
                  canAct={canMutate}
                  actionInFlight={savingGovernance}
                  isCallInProgress={isCallActive || isConnecting}
                  onReviewRiskyOrder={handleReviewRiskyOrder}
                  onConfirmOrderDecision={(order, decision) =>
                    void handleConfirmOrderDecision(
                      order,
                      decision,
                      "human_review"
                    )
                  }
                  onRetryRiskAnalysis={() => {
                    if (lastConsentPlatformRef.current) {
                      void handleSimulateOrder(lastConsentPlatformRef.current);
                    } else {
                      void runRiskAnalysis();
                    }
                  }}
                  onSimulateOrder={(platform) =>
                    void handleSimulateOrder(platform)
                  }
                  onSimulateCustomOrder={(input) =>
                    void handleSimulateCustomOrder(input)
                  }
                  onUnblockSender={handleUnblockSender}
                  onTrustSender={(sender, order) =>
                    void handleTrustSender(sender, order)
                  }
                  onBlockSender={handleBlockSenderFromOrder}
                  onClearOrders={handleClearOrders}
                />

                <IntegrationView snapshot={integrationSnapshot} />

                <IncidentHistory
                  incidents={incidents}
                  canAct={canMutate}
                  draftingId={draftingIncidentId}
                  onGenerateComplaintDraft={(incident) =>
                    void handleGenerateComplaintDraft(incident)
                  }
                />
              </div>
            </div>
          </>
        )}

        {activeTab === "governance" && (
          <GovernancePanel
            role={governanceRole}
            persistedRole={persistedGovernanceRole}
            emergencyStop={emergencyStop}
            consentPreferences={consentPreferences}
            pendingOrders={pendingConfirmationOrders}
            agentLogs={agentLogs}
            consentDecisions={consentDecisions}
            savingGovernance={savingGovernance}
            retentionFilteredCount={retentionFilteredCount}
            retentionNotice={retentionNotice}
            onEnforceRetention={() => void handleEnforceRetention()}
            onChangeRole={(r) => void handleChangeGovernanceRole(r)}
            onToggleEmergencyStop={() => void handleToggleEmergencyStop()}
            onUpdateConsentPreferences={(prefs) =>
              void handleUpdateConsentPreferences(prefs)
            }
            onHumanConfirmOrder={(order, decision) =>
              void handleConfirmOrderDecision(order, decision, "human_review")
            }
          />
        )}

        {activeTab === "integrations" && (
          <IntegrationView snapshot={integrationSnapshot} defaultOpen={true} />
        )}

        {activeTab === "economics" && (
          <EconomicsPanel metrics={usageMetrics} orders={orders} />
        )}
      </main>

      <footer className="w-full max-w-7xl mx-auto px-5 sm:px-8 pb-6 pt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>
          Kaapaan AI · Firebase Auth, Cloud Firestore &amp; Gemini Live connected.
        </span>
        <span>Delivery partner webhooks run in simulated adapter mode.</span>
      </footer>
    </div>
  );
}
