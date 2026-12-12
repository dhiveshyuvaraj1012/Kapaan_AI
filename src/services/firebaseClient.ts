import { initializeApp } from "firebase/app";
import {
  getAnalytics,
  isSupported as isAnalyticsSupported,
  type Analytics,
} from "firebase/analytics";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
  type Unsubscribe,
} from "firebase/firestore";
import defaultFirebaseConfig from "../../firebase-applet-config.json";
import {
  DEFAULT_CONSENT_PREFERENCES,
  DEFAULT_RESIDENT_PROFILE,
  FIELD_LIMITS,
  type AddressLockState,
  type AgentExecutionLogEntry,
  type ConsentDecisionRecordEntry,
  type ConsentPreferences,
  type DeliveryOrder,
  type DeliveryPlatform,
  type GovernanceRole,
  type IncidentEntry,
  type PolicyRule,
  type ResidentProfile,
  type UsageMetricEntry,
} from "../data/mockOrders";

const envProjectId = import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim();
const envMeasurementId = import.meta.env.VITE_FIREBASE_MEASUREMENT_ID?.trim();
const resolvedDatabaseId = (
  import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
  (envProjectId ? "(default)" : defaultFirebaseConfig.firestoreDatabaseId)
)?.trim();

const firebaseConfig = envProjectId
  ? {
      apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || "",
      authDomain:
        import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() ||
        `${envProjectId}.firebaseapp.com`,
      projectId: envProjectId,
      storageBucket:
        import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() ||
        `${envProjectId}.firebasestorage.app`,
      messagingSenderId:
        import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || "",
      appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || "",
      ...(envMeasurementId ? { measurementId: envMeasurementId } : {}),
      firestoreDatabaseId: resolvedDatabaseId || "(default)",
    }
  : defaultFirebaseConfig;

const app = initializeApp(firebaseConfig);
export const db =
  firebaseConfig.firestoreDatabaseId &&
  firebaseConfig.firestoreDatabaseId !== "(default)"
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app);
export const auth = getAuth(app);
export let analytics: Analytics | null = null;

if (typeof window !== "undefined" && firebaseConfig.measurementId) {
  void isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
      }
    })
    .catch(() => {
      analytics = null;
    });
}

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function extractFirestoreErrorMessage(
  err: unknown,
  fallback = "Firestore operation failed."
): string {
  if (!(err instanceof Error)) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(err.message) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === "string" && parsed.error.trim()) {
      const target = parsed.path ? ` (${parsed.operationType ?? "write"} on ${parsed.path})` : "";
      return `${parsed.error}${target}`;
    }
  } catch {
    // Plain error message
  }
  return err.message || fallback;
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("the client is offline")
    ) {
      console.error("Please check your Firebase configuration.");
      return false;
    }
    return true;
  }
}

void testFirestoreConnection();

export function subscribeToAuth(
  callback: (user: User | null) => void
): Unsubscribe {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle(): Promise<User> {
  const credential = await signInWithPopup(auth, googleProvider);
  return credential.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function getFirebaseIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in with Google to authorize backend requests.");
  }
  return await user.getIdToken();
}

export async function getAuthorizedJsonHeaders(): Promise<
  Record<string, string>
> {
  const token = await getFirebaseIdToken();
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
}

function clampStr(val: unknown, maxLen: number, fallback = ""): string {
  const s = String(val ?? fallback).trim();
  const clipped = s.slice(0, maxLen);
  return clipped || fallback.slice(0, maxLen);
}

function sanitizeId(raw: string, prefix = "id"): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
  return cleaned || `${prefix}_${Date.now()}`;
}

function clampStringList(
  items: string[],
  maxItems: number,
  maxItemLen: number
): string[] {
  return items
    .map((s) => s.trim().slice(0, maxItemLen))
    .filter((s) => s.length > 0)
    .slice(0, maxItems);
}

function normalizeRules(raw: unknown): ResidentProfile["rules"] {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<
    ResidentProfile["rules"]
  >;
  return {
    unknownSenders:
      r.unknownSenders === "auto-reject"
        ? "auto-reject"
        : DEFAULT_RESIDENT_PROFILE.rules.unknownSenders,
    codFromUnknown:
      r.codFromUnknown === "ask"
        ? "ask"
        : DEFAULT_RESIDENT_PROFILE.rules.codFromUnknown,
    lateNightAlwaysCall:
      typeof r.lateNightAlwaysCall === "boolean"
        ? r.lateNightAlwaysCall
        : DEFAULT_RESIDENT_PROFILE.rules.lateNightAlwaysCall,
    autoCancelOnTimeout:
      typeof r.autoCancelOnTimeout === "boolean"
        ? r.autoCancelOnTimeout
        : DEFAULT_RESIDENT_PROFILE.rules.autoCancelOnTimeout,
    demoTimerSeconds: r.demoTimerSeconds === 300 ? 300 : 20,
  };
}

function normalizeConsentPreferences(raw: unknown): ConsentPreferences {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<ConsentPreferences>;
  return {
    voiceScreeningEnabled:
      typeof c.voiceScreeningEnabled === "boolean"
        ? c.voiceScreeningEnabled
        : DEFAULT_CONSENT_PREFERENCES.voiceScreeningEnabled,
    piiMaskingEnabled:
      typeof c.piiMaskingEnabled === "boolean"
        ? c.piiMaskingEnabled
        : DEFAULT_CONSENT_PREFERENCES.piiMaskingEnabled,
    retentionDays:
      c.retentionDays === 7 || c.retentionDays === 90 ? c.retentionDays : 30,
    requireHumanApprovalForReject:
      typeof c.requireHumanApprovalForReject === "boolean"
        ? c.requireHumanApprovalForReject
        : DEFAULT_CONSENT_PREFERENCES.requireHumanApprovalForReject,
    requireHumanApprovalForLock:
      typeof c.requireHumanApprovalForLock === "boolean"
        ? c.requireHumanApprovalForLock
        : DEFAULT_CONSENT_PREFERENCES.requireHumanApprovalForLock,
  };
}

export function maskPiiString(value: string, piiMaskingEnabled: boolean): string {
  if (!piiMaskingEnabled || !value) return value;
  return value
    .replace(/\+?\d[\d\s\-()]{6,}\d/g, (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 4
        ? `+91 •••••${digits.slice(-4)}`
        : "••••";
    })
    .replace(
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
      "***@***.***"
    );
}

function timestampToMs(ts: unknown): number {
  if (ts && typeof ts === "object" && "toMillis" in ts) {
    return (ts as Timestamp).toMillis();
  }
  return 0;
}

function timestampToLabel(ts: unknown): string {
  const ms = timestampToMs(ts);
  if (!ms) {
    return new Date().toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }
  return new Date(ms).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export interface HydratedUserState {
  profile: ResidentProfile;
  setupCompleted: boolean;
  blockedSenders: string[];
  policies: PolicyRule[];
  addressLock: AddressLockState;
  governanceRole: GovernanceRole;
  emergencyStop: boolean;
  consentPreferences: ConsentPreferences;
  ordersClearedAtMs?: number;
}

export async function ensureUserAndAddressDocs(
  user: User
): Promise<HydratedUserState> {
  const userRef = doc(db, "users", user.uid);
  const addressRef = doc(db, "protectedAddresses", user.uid);
  let userSnap;
  let addrSnap;

  try {
    userSnap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
  }

  try {
    addrSnap = await getDoc(addressRef);
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.GET,
      `protectedAddresses/${user.uid}`
    );
  }

  const defaultName = clampStr(
    user.displayName || DEFAULT_RESIDENT_PROFILE.residentName,
    FIELD_LIMITS.residentNameMax,
    "Resident"
  );
  const email = clampStr(user.email || "user@example.com", 160, "user@example.com");

  const rawExistingAddr = (addrSnap.exists() ? addrSnap.data() : {}) as Record<
    string,
    unknown
  >;
  const rawExistingUser = (userSnap.exists() ? userSnap.data() : {}) as Record<
    string,
    unknown
  >;

  if (!userSnap.exists()) {
    try {
      await setDoc(userRef, {
        userId: user.uid,
        uid: user.uid,
        email,
        role: "owner",
        governanceRole: "guardian",
        residentName: defaultName,
        preferredLanguage: DEFAULT_RESIDENT_PROFILE.preferredLanguage,
        phoneNumber: DEFAULT_RESIDENT_PROFILE.phoneNumber,
        address: clampStr(
          rawExistingAddr.address ?? DEFAULT_RESIDENT_PROFILE.address,
          FIELD_LIMITS.addressMax,
          DEFAULT_RESIDENT_PROFILE.address
        ),
        emergencyContactName: DEFAULT_RESIDENT_PROFILE.emergencyContactName,
        emergencyContactPhone: DEFAULT_RESIDENT_PROFILE.emergencyContactPhone,
        trustedSenders: Array.isArray(rawExistingAddr.trustedSenders)
          ? clampStringList(
              rawExistingAddr.trustedSenders as string[],
              FIELD_LIMITS.trustedSendersMax,
              100
            )
          : DEFAULT_RESIDENT_PROFILE.trustedSenders,
        trustedStores: Array.isArray(rawExistingAddr.trustedStores)
          ? clampStringList(
              rawExistingAddr.trustedStores as string[],
              FIELD_LIMITS.trustedStoresMax,
              120
            )
          : DEFAULT_RESIDENT_PROFILE.trustedStores,
        rules: normalizeRules(rawExistingAddr.rules),
        setupCompleted: false,
        emergencyStop: false,
        consentPreferences: DEFAULT_CONSENT_PREFERENCES,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${user.uid}`);
    }
  } else if (
    !rawExistingUser.userId ||
    !rawExistingUser.address ||
    !Array.isArray(rawExistingUser.trustedSenders) ||
    !Array.isArray(rawExistingUser.trustedStores) ||
    !rawExistingUser.rules
  ) {
    try {
      await updateDoc(userRef, {
        userId: user.uid,
        address: clampStr(
          rawExistingUser.address ??
            rawExistingAddr.address ??
            DEFAULT_RESIDENT_PROFILE.address,
          FIELD_LIMITS.addressMax,
          DEFAULT_RESIDENT_PROFILE.address
        ),
        trustedSenders: Array.isArray(rawExistingUser.trustedSenders)
          ? clampStringList(
              rawExistingUser.trustedSenders as string[],
              FIELD_LIMITS.trustedSendersMax,
              100
            )
          : Array.isArray(rawExistingAddr.trustedSenders)
            ? clampStringList(
                rawExistingAddr.trustedSenders as string[],
                FIELD_LIMITS.trustedSendersMax,
                100
              )
            : DEFAULT_RESIDENT_PROFILE.trustedSenders,
        trustedStores: Array.isArray(rawExistingUser.trustedStores)
          ? clampStringList(
              rawExistingUser.trustedStores as string[],
              FIELD_LIMITS.trustedStoresMax,
              120
            )
          : Array.isArray(rawExistingAddr.trustedStores)
            ? clampStringList(
                rawExistingAddr.trustedStores as string[],
                FIELD_LIMITS.trustedStoresMax,
                120
              )
            : DEFAULT_RESIDENT_PROFILE.trustedStores,
        rules: normalizeRules(rawExistingUser.rules ?? rawExistingAddr.rules),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  }

  if (!addrSnap.exists()) {
    try {
      await setDoc(addressRef, {
        userId: user.uid,
        address: clampStr(
          rawExistingUser.address ?? DEFAULT_RESIDENT_PROFILE.address,
          FIELD_LIMITS.addressMax,
          DEFAULT_RESIDENT_PROFILE.address
        ),
        trustedSenders: Array.isArray(rawExistingUser.trustedSenders)
          ? clampStringList(
              rawExistingUser.trustedSenders as string[],
              FIELD_LIMITS.trustedSendersMax,
              100
            )
          : DEFAULT_RESIDENT_PROFILE.trustedSenders,
        trustedStores: Array.isArray(rawExistingUser.trustedStores)
          ? clampStringList(
              rawExistingUser.trustedStores as string[],
              FIELD_LIMITS.trustedStoresMax,
              120
            )
          : DEFAULT_RESIDENT_PROFILE.trustedStores,
        blockedSenders: [],
        activePolicies: [],
        rules: normalizeRules(rawExistingUser.rules),
        addressLock: {
          locked: false,
          hours: null,
          reason: null,
          lockedAt: null,
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.CREATE,
        `protectedAddresses/${user.uid}`
      );
    }
  } else if (!rawExistingAddr.userId || "ownerUid" in rawExistingAddr) {
    try {
      await updateDoc(addressRef, {
        userId: user.uid,
        ownerUid: deleteField(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `protectedAddresses/${user.uid}`
      );
    }
  }

  const uData = rawExistingUser;
  const aData = rawExistingAddr;

  const consentPreferences = normalizeConsentPreferences(uData.consentPreferences);
  const governanceRole =
    uData.governanceRole === "owner" || uData.governanceRole === "auditor"
      ? uData.governanceRole
      : "guardian";
  const emergencyStop = Boolean(uData.emergencyStop);

  const trustedSendersRaw = Array.isArray(uData.trustedSenders)
    ? uData.trustedSenders
    : Array.isArray(aData.trustedSenders)
      ? aData.trustedSenders
      : DEFAULT_RESIDENT_PROFILE.trustedSenders;
  const trustedStoresRaw = Array.isArray(uData.trustedStores)
    ? uData.trustedStores
    : Array.isArray(aData.trustedStores)
      ? aData.trustedStores
      : DEFAULT_RESIDENT_PROFILE.trustedStores;

  const profile: ResidentProfile = {
    residentName: clampStr(
      uData.residentName ?? defaultName,
      FIELD_LIMITS.residentNameMax,
      defaultName
    ),
    preferredLanguage:
      uData.preferredLanguage === "English" ||
      uData.preferredLanguage === "Tamil" ||
      uData.preferredLanguage === "Tanglish"
        ? uData.preferredLanguage
        : DEFAULT_RESIDENT_PROFILE.preferredLanguage,
    phoneNumber: clampStr(
      uData.phoneNumber ?? DEFAULT_RESIDENT_PROFILE.phoneNumber,
      FIELD_LIMITS.phoneMax,
      DEFAULT_RESIDENT_PROFILE.phoneNumber
    ),
    address: clampStr(
      uData.address ?? aData.address ?? DEFAULT_RESIDENT_PROFILE.address,
      FIELD_LIMITS.addressMax,
      DEFAULT_RESIDENT_PROFILE.address
    ),
    emergencyContactName: clampStr(
      uData.emergencyContactName ??
        DEFAULT_RESIDENT_PROFILE.emergencyContactName,
      FIELD_LIMITS.residentNameMax,
      DEFAULT_RESIDENT_PROFILE.emergencyContactName
    ),
    emergencyContactPhone: clampStr(
      uData.emergencyContactPhone ??
        DEFAULT_RESIDENT_PROFILE.emergencyContactPhone,
      FIELD_LIMITS.phoneMax,
      DEFAULT_RESIDENT_PROFILE.emergencyContactPhone
    ),
    trustedSenders: trustedSendersRaw as string[],
    trustedStores: trustedStoresRaw as string[],
    rules: normalizeRules(uData.rules ?? aData.rules),
    governanceRole,
    emergencyStop,
    consentPreferences,
  };

  const activePoliciesRaw = Array.isArray(aData.activePolicies)
    ? (aData.activePolicies as string[])
    : [];
  const policies: PolicyRule[] = activePoliciesRaw.map((rule, idx) => ({
    id: `pol-${idx}-${rule.slice(0, 12)}`,
    rule,
    createdAt: "Saved policy",
  }));

  const addressLock: AddressLockState = {
    locked: false,
    hours: null,
    reason: null,
    lockedAt: null,
    ...((aData.addressLock as Partial<AddressLockState>) ?? {}),
  };

  return {
    profile,
    setupCompleted: Boolean(uData.setupCompleted),
    blockedSenders: Array.isArray(aData.blockedSenders)
      ? (aData.blockedSenders as string[])
      : [],
    policies,
    addressLock,
    governanceRole,
    emergencyStop,
    consentPreferences,
    ordersClearedAtMs: timestampToMs(aData.ordersClearedAt),
  };
}

export async function saveProfileAndAddressToFirestore(
  uid: string,
  profile: ResidentProfile,
  setupCompleted: boolean,
  blockedSenders: string[],
  policies: PolicyRule[],
  addressLock: AddressLockState
): Promise<void> {
  const userRef = doc(db, "users", uid);
  const addressRef = doc(db, "protectedAddresses", uid);

  const consentPrefs = normalizeConsentPreferences(profile.consentPreferences);
  const cleanTrustedSenders = clampStringList(
    profile.trustedSenders,
    FIELD_LIMITS.trustedSendersMax,
    100
  );
  const cleanTrustedStores = clampStringList(
    profile.trustedStores,
    FIELD_LIMITS.trustedStoresMax,
    120
  );
  const cleanRules = normalizeRules(profile.rules);
  const cleanAddress = clampStr(
    profile.address,
    FIELD_LIMITS.addressMax,
    DEFAULT_RESIDENT_PROFILE.address
  );

  try {
    await updateDoc(userRef, {
      userId: uid,
      residentName: clampStr(
        profile.residentName,
        FIELD_LIMITS.residentNameMax,
        "Resident"
      ),
      preferredLanguage: profile.preferredLanguage,
      phoneNumber: clampStr(
        profile.phoneNumber,
        FIELD_LIMITS.phoneMax,
        DEFAULT_RESIDENT_PROFILE.phoneNumber
      ),
      address: cleanAddress,
      emergencyContactName: clampStr(
        profile.emergencyContactName,
        FIELD_LIMITS.residentNameMax,
        DEFAULT_RESIDENT_PROFILE.emergencyContactName
      ),
      emergencyContactPhone: clampStr(
        profile.emergencyContactPhone,
        FIELD_LIMITS.phoneMax,
        DEFAULT_RESIDENT_PROFILE.emergencyContactPhone
      ),
      trustedSenders: cleanTrustedSenders,
      trustedStores: cleanTrustedStores,
      rules: cleanRules,
      setupCompleted,
      emergencyStop: Boolean(profile.emergencyStop),
      consentPreferences: consentPrefs,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }

  try {
    await updateDoc(addressRef, {
      userId: uid,
      address: cleanAddress,
      trustedSenders: cleanTrustedSenders,
      trustedStores: cleanTrustedStores,
      blockedSenders: clampStringList(
        blockedSenders,
        FIELD_LIMITS.blockedSendersMax,
        120
      ),
      activePolicies: clampStringList(
        policies.map((p) => p.rule),
        FIELD_LIMITS.activePoliciesMax,
        200
      ),
      rules: cleanRules,
      addressLock: {
        locked: Boolean(addressLock.locked),
        hours:
          addressLock.hours === null
            ? null
            : Math.min(168, Math.max(0, Number(addressLock.hours) || 0)),
        reason: addressLock.reason
          ? clampStr(addressLock.reason, 200)
          : null,
        lockedAt: addressLock.lockedAt
          ? clampStr(addressLock.lockedAt, 60)
          : null,
      },
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `protectedAddresses/${uid}`
    );
  }
}

export async function updateGovernanceSettingsInFirestore(
  uid: string,
  updates: {
    emergencyStop: boolean;
    consentPreferences: ConsentPreferences;
  }
): Promise<void> {
  const userRef = doc(db, "users", uid);
  try {
    await updateDoc(userRef, {
      emergencyStop: Boolean(updates.emergencyStop),
      consentPreferences: normalizeConsentPreferences(updates.consentPreferences),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function updateProtectedAddressStateInFirestore(
  uid: string,
  state: {
    blockedSenders: string[];
    policies: PolicyRule[];
    addressLock: AddressLockState;
  }
): Promise<void> {
  const addressRef = doc(db, "protectedAddresses", uid);
  try {
    await updateDoc(addressRef, {
      blockedSenders: clampStringList(
        state.blockedSenders,
        FIELD_LIMITS.blockedSendersMax,
        120
      ),
      activePolicies: clampStringList(
        state.policies.map((p) => p.rule),
        FIELD_LIMITS.activePoliciesMax,
        200
      ),
      addressLock: {
        locked: Boolean(state.addressLock.locked),
        hours:
          state.addressLock.hours === null
            ? null
            : Math.min(168, Math.max(0, Number(state.addressLock.hours) || 0)),
        reason: state.addressLock.reason
          ? clampStr(state.addressLock.reason, 200)
          : null,
        lockedAt: state.addressLock.lockedAt
          ? clampStr(state.addressLock.lockedAt, 60)
          : null,
      },
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `protectedAddresses/${uid}`
    );
  }
}

export async function clearOrdersInFirestore(uid: string): Promise<void> {
  const addressRef = doc(db, "protectedAddresses", uid);
  try {
    await updateDoc(addressRef, {
      ordersClearedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `protectedAddresses/${uid}`
    );
  }
}

export async function createDeliveryEventInFirestore(
  uid: string,
  order: DeliveryOrder
): Promise<string> {
  const eventId = order.firestoreId
    ? sanitizeId(order.firestoreId, "evt")
    : sanitizeId(
        `evt_${uid.slice(0, 12)}_${order.id}_${Date.now()}_${Math.random()
          .toString(36)
          .slice(2, 6)}`,
        "evt"
      );
  const ref = doc(db, "deliveryEvents", eventId);
  try {
    await setDoc(ref, {
      userId: uid,
      orderId: sanitizeId(order.id, "ORD"),
      platform: order.platform,
      providerMode: order.providerMode ?? "simulated",
      store: clampStr(order.store, FIELD_LIMITS.storeMax, "Unknown store"),
      sender: clampStr(order.sender, FIELD_LIMITS.senderMax, "Unknown sender"),
      item: clampStr(order.item, FIELD_LIMITS.itemMax, "Delivery item"),
      amount: Math.min(500000, Math.max(0, Number(order.amount) || 0)),
      paymentType: order.paymentType,
      time: clampStr(order.time, 40, "Just now"),
      eta: clampStr(order.eta, 80, "Arriving soon"),
      status: order.status,
      platformStatus: order.platformStatus ?? "held",
      consentDecision: order.consentDecision ?? "hold",
      riskLevel: order.riskLevel ?? "High",
      riskReason: clampStr(
        order.riskReason ?? "Pending evaluation",
        FIELD_LIMITS.riskReasonMax,
        "Pending evaluation"
      ),
      confirmationState: order.confirmationState ?? "awaiting_confirmation",
      holdExpiresAt:
        typeof order.holdExpiresAt === "number" && order.holdExpiresAt > 0
          ? order.holdExpiresAt
          : 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return eventId;
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.CREATE,
      `deliveryEvents/${eventId}`
    );
  }
}

export async function updateDeliveryEventInFirestore(
  order: DeliveryOrder,
  patch: Partial<
    Pick<
      DeliveryOrder,
      | "status"
      | "platformStatus"
      | "riskLevel"
      | "riskReason"
      | "confirmationState"
      | "holdExpiresAt"
      | "eta"
    >
  >
): Promise<void> {
  if (!order.firestoreId) return;
  const eventId = sanitizeId(order.firestoreId, "evt");
  const ref = doc(db, "deliveryEvents", eventId);
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.platformStatus !== undefined) {
    payload.platformStatus = patch.platformStatus;
  }
  if (patch.riskLevel !== undefined) payload.riskLevel = patch.riskLevel;
  if (patch.riskReason !== undefined) {
    payload.riskReason = clampStr(
      patch.riskReason,
      FIELD_LIMITS.riskReasonMax,
      "Updated"
    );
  }
  if (patch.confirmationState !== undefined) {
    payload.confirmationState = patch.confirmationState;
  }
  if (patch.holdExpiresAt !== undefined) {
    payload.holdExpiresAt =
      typeof patch.holdExpiresAt === "number" && patch.holdExpiresAt > 0
        ? patch.holdExpiresAt
        : 0;
  }
  if (patch.eta !== undefined) {
    payload.eta = clampStr(patch.eta, 80, "Updated");
  }

  try {
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `deliveryEvents/${eventId}`
    );
  }
}

export async function recordConsentDecisionInFirestore(
  uid: string,
  entry: Omit<ConsentDecisionRecordEntry, "id" | "createdAtLabel">
): Promise<void> {
  const docId = sanitizeId(
    `dec_${entry.orderId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  );
  const deliveryEventId = sanitizeId(entry.deliveryEventId, "evt");
  try {
    await setDoc(doc(db, "consentDecisions", docId), {
      userId: uid,
      deliveryEventId,
      orderId: clampStr(entry.orderId, 64, "ORD"),
      decision: entry.decision,
      channel: entry.channel,
      explicitConfirmation: Boolean(entry.explicitConfirmation),
      reason: clampStr(entry.reason, FIELD_LIMITS.riskReasonMax, "Recorded"),
      platformConfirmed: Boolean(entry.platformConfirmed),
      providerMode: entry.providerMode,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.CREATE,
      `consentDecisions/${docId}`
    );
  }
}

export interface CollectionSubscriptions {
  onOrders: (orders: DeliveryOrder[]) => void;
  onIncidents: (incidents: IncidentEntry[]) => void;
  onConsentDecisions: (decisions: ConsentDecisionRecordEntry[]) => void;
  onAgentLogs: (logs: AgentExecutionLogEntry[]) => void;
  onUsageMetrics: (metrics: UsageMetricEntry[]) => void;
  onUserGovernanceUpdate: (patch: {
    governanceRole: GovernanceRole;
    emergencyStop: boolean;
    consentPreferences: ConsentPreferences;
    residentName?: string;
    phoneNumber?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    setupCompleted?: boolean;
    preferredLanguage?: ResidentProfile["preferredLanguage"];
    trustedSenders?: string[];
    trustedStores?: string[];
    rules?: ResidentProfile["rules"];
    address?: string;
  }) => void;
  onAddressStateUpdate: (patch: {
    blockedSenders: string[];
    policies: PolicyRule[];
    addressLock: AddressLockState;
    ordersClearedAtMs?: number;
  }) => void;
}

export function subscribeUserCollections(
  uid: string,
  handlers: CollectionSubscriptions
): Unsubscribe {
  const unsubUser = onSnapshot(
    doc(db, "users", uid),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data() as Record<string, unknown>;
      handlers.onUserGovernanceUpdate({
        governanceRole:
          d.governanceRole === "owner" || d.governanceRole === "auditor"
            ? d.governanceRole
            : "guardian",
        emergencyStop: Boolean(d.emergencyStop),
        consentPreferences: normalizeConsentPreferences(d.consentPreferences),
        residentName:
          typeof d.residentName === "string" ? d.residentName : undefined,
        phoneNumber:
          typeof d.phoneNumber === "string" ? d.phoneNumber : undefined,
        emergencyContactName:
          typeof d.emergencyContactName === "string"
            ? d.emergencyContactName
            : undefined,
        emergencyContactPhone:
          typeof d.emergencyContactPhone === "string"
            ? d.emergencyContactPhone
            : undefined,
        setupCompleted:
          typeof d.setupCompleted === "boolean" ? d.setupCompleted : undefined,
        preferredLanguage:
          d.preferredLanguage === "English" ||
          d.preferredLanguage === "Tamil" ||
          d.preferredLanguage === "Tanglish"
            ? d.preferredLanguage
            : undefined,
        trustedSenders: Array.isArray(d.trustedSenders)
          ? (d.trustedSenders as string[])
          : undefined,
        trustedStores: Array.isArray(d.trustedStores)
          ? (d.trustedStores as string[])
          : undefined,
        rules: d.rules ? normalizeRules(d.rules) : undefined,
        address: typeof d.address === "string" ? d.address : undefined,
      });
    },
    (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`)
  );

  const unsubAddr = onSnapshot(
    query(collection(db, "protectedAddresses"), where("userId", "==", uid)),
    (snap) => {
      const docSnap = snap.docs[0];
      if (!docSnap) return;
      const d = docSnap.data() as Record<string, unknown>;
      const activePoliciesRaw = Array.isArray(d.activePolicies)
        ? (d.activePolicies as string[])
        : [];
      const clearedMs = timestampToMs(d.ordersClearedAt);
      handlers.onAddressStateUpdate({
        blockedSenders: Array.isArray(d.blockedSenders)
          ? (d.blockedSenders as string[])
          : [],
        policies: activePoliciesRaw.map((rule, idx) => ({
          id: `pol-${idx}-${rule.slice(0, 10)}`,
          rule,
          createdAt: "Saved policy",
        })),
        addressLock: {
          locked: false,
          hours: null,
          reason: null,
          lockedAt: null,
          ...((d.addressLock as Partial<AddressLockState>) ?? {}),
        },
        ...(clearedMs > 0 || !docSnap.metadata.hasPendingWrites
          ? { ordersClearedAtMs: clearedMs }
          : {}),
      });
    },
    (err) =>
      handleFirestoreError(err, OperationType.LIST, "protectedAddresses")
  );

  const unsubOrders = onSnapshot(
    query(collection(db, "deliveryEvents"), where("userId", "==", uid)),
    (snap) => {
      const rows = snap.docs
        .map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          const holdMs = Number(d.holdExpiresAt ?? 0);
          const rawCreatedMs = timestampToMs(d.createdAt);
          const sortMs =
            rawCreatedMs > 0
              ? rawCreatedMs
              : docSnap.metadata.hasPendingWrites
                ? Date.now()
                : 0;
          return {
            _createdMs: sortMs,
            order: {
              id: String(d.orderId ?? docSnap.id),
              firestoreId: docSnap.id,
              orderId: String(d.orderId ?? docSnap.id),
              platform: d.platform as DeliveryPlatform,
              providerMode:
                d.providerMode === "partner_api" ? "partner_api" : "simulated",
              store: String(d.store ?? ""),
              sender: String(d.sender ?? ""),
              item: String(d.item ?? ""),
              amount: Number(d.amount ?? 0),
              paymentType: d.paymentType === "Prepaid" ? "Prepaid" : "COD",
              time: String(d.time ?? ""),
              eta: String(d.eta ?? ""),
              status: d.status as DeliveryOrder["status"],
              platformStatus:
                d.platformStatus === "released" ||
                d.platformStatus === "cancelled"
                  ? d.platformStatus
                  : "held",
              consentDecision:
                d.consentDecision === "proceed" ||
                d.consentDecision === "block"
                  ? d.consentDecision
                  : "hold",
              riskLevel:
                d.riskLevel === "Low" || d.riskLevel === "Medium"
                  ? d.riskLevel
                  : "High",
              riskReason: String(d.riskReason ?? ""),
              confirmationState:
                d.confirmationState === "confirmed" ||
                d.confirmationState === "not_required"
                  ? d.confirmationState
                  : "awaiting_confirmation",
              holdExpiresAt: holdMs > 0 ? holdMs : null,
              createdAtMs: rawCreatedMs,
            } satisfies DeliveryOrder,
          };
        })
        .sort((a, b) => b._createdMs - a._createdMs)
        .map((r) => r.order);
      handlers.onOrders(rows);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, "deliveryEvents")
  );

  const unsubIncidents = onSnapshot(
    query(collection(db, "incidents"), where("userId", "==", uid)),
    (snap) => {
      const rows = snap.docs
        .map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          const createdMs = timestampToMs(d.createdAt ?? d.timestamp);
          return {
            _createdMs: createdMs,
            entry: {
              id: docSnap.id,
              time: String(d.timeLabel ?? timestampToLabel(d.createdAt ?? d.timestamp)),
              orderId: String(d.orderId ?? "System"),
              platform: String(d.platform ?? "System") as
                | DeliveryPlatform
                | "System",
              action: String(d.action ?? ""),
              reason: String(d.reason ?? ""),
              evidence: d.evidence ? String(d.evidence) : undefined,
              complaintDraft: d.complaintDraft ? String(d.complaintDraft) : undefined,
              createdAtMs: createdMs,
            } satisfies IncidentEntry,
          };
        })
        .sort((a, b) => b._createdMs - a._createdMs)
        .map((r) => r.entry);
      handlers.onIncidents(rows);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, "incidents")
  );

  const unsubDecisions = onSnapshot(
    query(collection(db, "consentDecisions"), where("userId", "==", uid)),
    (snap) => {
      const rows = snap.docs
        .map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            _createdMs: timestampToMs(d.createdAt),
            entry: {
              id: docSnap.id,
              deliveryEventId: String(d.deliveryEventId ?? ""),
              orderId: String(d.orderId ?? ""),
              decision:
                (d.decision as ConsentDecisionRecordEntry["decision"]) ??
                "hold",
              channel:
                (d.channel as ConsentDecisionRecordEntry["channel"]) ??
                "voice",
              explicitConfirmation: Boolean(d.explicitConfirmation),
              reason: String(d.reason ?? ""),
              platformConfirmed: Boolean(d.platformConfirmed),
              providerMode:
                d.providerMode === "partner_api" ? "partner_api" : "simulated",
              createdAtLabel: timestampToLabel(d.createdAt),
            } satisfies ConsentDecisionRecordEntry,
          };
        })
        .sort((a, b) => b._createdMs - a._createdMs)
        .map((r) => r.entry);
      handlers.onConsentDecisions(rows);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, "consentDecisions")
  );

  const unsubLogs = onSnapshot(
    query(collection(db, "agentExecutionLogs"), where("userId", "==", uid)),
    (snap) => {
      const rows = snap.docs
        .map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          const createdMs = timestampToMs(d.createdAt ?? d.timestamp);
          return {
            _createdMs: createdMs,
            entry: {
              id: docSnap.id,
              orderId: String(d.orderId ?? ""),
              toolName: String(d.toolName ?? ""),
              stepPhase: String(d.stepPhase ?? ""),
              status:
                (d.status as AgentExecutionLogEntry["status"]) ?? "success",
              inputSummary: String(d.inputSummary ?? ""),
              outputSummary: String(d.outputSummary ?? ""),
              modelName: String(d.modelName ?? ""),
              promptTokens: Number(d.promptTokens ?? 0),
              outputTokens: Number(d.outputTokens ?? 0),
              latencyMs: Number(d.latencyMs ?? 0),
              piiMasked: Boolean(d.piiMasked),
              simulatedPlatform: Boolean(d.simulatedPlatform),
              createdAtLabel: timestampToLabel(d.createdAt ?? d.timestamp),
              createdAtMs: createdMs,
            } satisfies AgentExecutionLogEntry,
          };
        })
        .sort((a, b) => b._createdMs - a._createdMs)
        .map((r) => r.entry);
      handlers.onAgentLogs(rows);
    },
    (err) =>
      handleFirestoreError(err, OperationType.LIST, "agentExecutionLogs")
  );

  const unsubMetrics = onSnapshot(
    query(collection(db, "usageMetrics"), where("userId", "==", uid)),
    (snap) => {
      const rows = snap.docs
        .map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          const tsValue = d.createdAt ?? d.timestamp;
          const promptTokens = Number(d.promptTokens ?? 0);
          const outputTokens = Number(d.outputTokens ?? 0);
          const tokens = Number(d.tokens ?? promptTokens + outputTokens);
          const voiceInputSeconds = Number(
            d.voiceInputSeconds ?? d.inputAudioSeconds ?? 0
          );
          const voiceOutputSeconds = Number(
            d.voiceOutputSeconds ?? d.outputAudioSeconds ?? 0
          );
          const duration = Number(
            d.duration ??
              d.durationSeconds ??
              Number((voiceInputSeconds + voiceOutputSeconds).toFixed(1))
          );
          const estimatedCostUsd = Number(
            d.estimatedCostUsd ?? d.costUsd ?? d.cost ?? 0
          );
          const estimatedCostInr =
            typeof d.estimatedCostInr === "number"
              ? d.estimatedCostInr
              : typeof d.costInr === "number"
                ? d.costInr
                : Number((estimatedCostUsd * 85).toFixed(4));
          const resolvedType =
            typeof d.type === "string" && d.type.trim()
              ? d.type
              : d.category === "voice_call"
                ? "voice"
                : "agent";
          const resolvedCategory: UsageMetricEntry["category"] =
            d.category === "voice_call" ||
            d.category === "agent_workflow" ||
            d.category === "consent_check" ||
            d.category === "risk_scoring" ||
            d.category === "firestore_op"
              ? d.category
              : resolvedType === "voice"
                ? "voice_call"
                : "agent_workflow";
          return {
            _createdMs: timestampToMs(tsValue),
            entry: {
              id: docSnap.id,
              callId: typeof d.callId === "string" ? d.callId : undefined,
              type: resolvedType,
              category: resolvedCategory,
              modelName: String(d.modelName ?? d.model ?? ""),
              promptTokens,
              outputTokens,
              tokens,
              duration,
              voiceInputSeconds,
              voiceOutputSeconds,
              bargeInCount: Number(d.bargeInCount ?? 0),
              backendOpsCount: Number(d.backendOpsCount ?? 0),
              latencyMs:
                typeof d.latencyMs === "number"
                  ? d.latencyMs
                  : typeof d.latency === "number"
                    ? d.latency
                    : undefined,
              estimatedCostUsd,
              estimatedCostInr,
              orderId: String(d.orderId ?? ""),
              createdAtLabel: timestampToLabel(tsValue),
              createdAtMs: timestampToMs(tsValue),
            } satisfies UsageMetricEntry,
          };
        })
        .sort((a, b) => b._createdMs - a._createdMs)
        .map((r) => r.entry);
      handlers.onUsageMetrics(rows);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, "usageMetrics")
  );

  return () => {
    unsubUser();
    unsubAddr();
    unsubOrders();
    unsubIncidents();
    unsubDecisions();
    unsubLogs();
    unsubMetrics();
  };
}
