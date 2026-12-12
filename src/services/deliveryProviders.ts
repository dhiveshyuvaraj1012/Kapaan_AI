import type {
  ConsentCheckRequest,
  ConsentCheckResponse,
  DeliveryOrder,
  DeliveryPlatform,
  PaymentType,
  PlatformWebhookPayload,
  PlatformWebhookResponse,
  ProviderMode,
} from "../data/mockOrders";

export interface DeliveryProviderAdapter {
  platform: DeliveryPlatform;
  displayName: string;
  category: "Quick Commerce & Food" | "E-Commerce & Parcels" | "General Courier";
  mode: ProviderMode;
  partnerApiStatus: string;
  capabilities: string[];
  sampleOrders: Array<{ store: string; item: string; defaultAmountRange: [number, number] }>;
  normalizeIncomingEvent: (raw: {
    id: string;
    store: string;
    sender: string;
    item: string;
    amount: number;
    time: string;
    address: string;
  }) => ConsentCheckRequest;
}

const UNKNOWN_SENDERS = [
  "Unknown sender (+91 ••••7412)",
  "Unknown sender (+91 ••••3904)",
  "Unverified caller (#8821)",
  "Unknown sender (+91 ••••6198)",
];

function buildAdapter(
  platform: DeliveryPlatform,
  displayName: string,
  category: DeliveryProviderAdapter["category"],
  sampleOrders: DeliveryProviderAdapter["sampleOrders"]
): DeliveryProviderAdapter {
  return {
    platform,
    displayName,
    category,
    mode: "simulated",
    partnerApiStatus:
      "Simulated adapter (Partner webhook contract ready; awaiting official merchant API keys)",
    capabilities: [
      "Pre-dispatch Consent Check",
      "COD Risk Evaluation",
      "Simulated Hold / Release Webhook",
    ],
    sampleOrders,
    normalizeIncomingEvent: (raw) => ({
      address: raw.address,
      amount: raw.amount,
      payment: "COD",
      sender_id: raw.sender,
      time: raw.time,
      platform,
    }),
  };
}

export const DELIVERY_PROVIDERS: Record<DeliveryPlatform, DeliveryProviderAdapter> = {
  Amazon: buildAdapter("Amazon", "Amazon India", "E-Commerce & Parcels", [
    {
      store: "Apex Gadgets Hub",
      item: "Unrequested Smart Watch COD Parcel",
      defaultAmountRange: [1299, 2999],
    },
    {
      store: "Metro Electronics Direct",
      item: "Wireless Earbuds COD Parcel",
      defaultAmountRange: [899, 2499],
    },
    {
      store: "QuickMart Express Hub",
      item: "Portable Power Bank Delivery",
      defaultAmountRange: [699, 1799],
    },
  ]),
  Flipkart: buildAdapter("Flipkart", "Flipkart Ekart", "E-Commerce & Parcels", [
    {
      store: "SuperComNet Retail",
      item: "Unordered Bluetooth Speaker COD Box",
      defaultAmountRange: [1199, 2799],
    },
    {
      store: "OmniTech Logistics",
      item: "Smart Fitness Band COD Parcel",
      defaultAmountRange: [999, 2299],
    },
    {
      store: "RetailNet Chennai Hub",
      item: "Home Appliance Accessory Parcel",
      defaultAmountRange: [650, 1850],
    },
  ]),
  Zomato: buildAdapter("Zomato", "Zomato Hyperpure / Delivery", "Quick Commerce & Food", [
    {
      store: "Midnight Spice Kitchen",
      item: "Special Biryani & Kebab Combo",
      defaultAmountRange: [550, 1850],
    },
    {
      store: "Tandoori Hub Express",
      item: "Family Grill Platter Box",
      defaultAmountRange: [690, 1990],
    },
    {
      store: "Bawarchi Late Night",
      item: "Hyderabadi Dum Biryani Parcel",
      defaultAmountRange: [520, 1490],
    },
  ]),
  Swiggy: buildAdapter("Swiggy", "Swiggy Food & Instamart", "Quick Commerce & Food", [
    {
      store: "Nawab Late-Night Kitchen",
      item: "Butter Chicken & Naan Feast",
      defaultAmountRange: [580, 1750],
    },
    {
      store: "Royal Shawarma Point",
      item: "Loaded Shawarma & Grill Box",
      defaultAmountRange: [480, 1390],
    },
    {
      store: "Instamart Night Hub",
      item: "Unrequested Grocery & Snack Bag",
      defaultAmountRange: [620, 1680],
    },
  ]),
  Other: buildAdapter("Other", "Other Courier / Unlisted Merchant", "General Courier", [
    {
      store: "Unlisted Local Courier",
      item: "Unverified COD Gift Parcel",
      defaultAmountRange: [750, 2450],
    },
    {
      store: "Third-Party Express Drop",
      item: "Unrequested Cash-on-Delivery Envelope",
      defaultAmountRange: [500, 1950],
    },
  ]),
};

export function createSimulatedOrderCandidate(
  platform: DeliveryPlatform,
  orderId: string,
  address: string
): {
  orderDraft: Omit<DeliveryOrder, "status" | "platformStatus" | "consentDecision">;
  consentRequest: ConsentCheckRequest;
} {
  const adapter = DELIVERY_PROVIDERS[platform] ?? DELIVERY_PROVIDERS.Other;
  const tpl =
    adapter.sampleOrders[
      Math.floor(Math.random() * adapter.sampleOrders.length)
    ];
  const sender =
    UNKNOWN_SENDERS[Math.floor(Math.random() * UNKNOWN_SENDERS.length)];
  const [minAmt, maxAmt] = tpl.defaultAmountRange;
  const amount =
    minAmt + Math.floor(Math.random() * Math.max(100, maxAmt - minAmt));
  const time = new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  const consentRequest = adapter.normalizeIncomingEvent({
    id: orderId,
    store: tpl.store,
    sender,
    item: tpl.item,
    amount,
    time,
    address,
  });

  return {
    orderDraft: {
      id: orderId,
      orderId,
      platform,
      providerMode: adapter.mode,
      store: tpl.store,
      sender,
      item: tpl.item,
      amount,
      paymentType: "COD",
      time,
      eta: "Arriving in 10 mins",
      confirmationState: "awaiting_confirmation",
    },
    consentRequest,
  };
}

export interface CustomOrderInput {
  platform: DeliveryPlatform;
  store: string;
  sender: string;
  item: string;
  amount: number;
  paymentType: PaymentType;
}

export function createCustomOrderCandidate(
  input: CustomOrderInput & { orderId: string; address: string }
): {
  orderDraft: Omit<DeliveryOrder, "status" | "platformStatus" | "consentDecision">;
  consentRequest: ConsentCheckRequest;
} {
  const adapter = DELIVERY_PROVIDERS[input.platform] ?? DELIVERY_PROVIDERS.Other;
  const store = input.store.trim() || `${input.platform} Merchant`;
  const sender = input.sender.trim() || "Unknown sender";
  const item = input.item.trim() || `${input.paymentType} Parcel`;
  const amount =
    Number.isFinite(input.amount) && input.amount >= 0
      ? Math.round(input.amount)
      : 0;
  const time = new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  const baseConsentRequest = adapter.normalizeIncomingEvent({
    id: input.orderId,
    store,
    sender,
    item,
    amount,
    time,
    address: input.address,
  });

  const consentRequest: ConsentCheckRequest = {
    ...baseConsentRequest,
    payment: input.paymentType,
  };

  return {
    orderDraft: {
      id: input.orderId,
      orderId: input.orderId,
      platform: input.platform,
      providerMode: adapter.mode,
      store,
      sender,
      item,
      amount,
      paymentType: input.paymentType,
      time,
      eta: "Arriving in 10 mins",
      confirmationState:
        input.paymentType === "COD" ? "awaiting_confirmation" : "not_required",
    },
    consentRequest,
  };
}

export interface IntegrationInventoryItem {
  id: string;
  name: string;
  category: string;
  status: "connected" | "simulated";
  detail: string;
}

export function getIntegrationInventory(): IntegrationInventoryItem[] {
  return [
    {
      id: "firebase-auth",
      name: "Firebase Authentication",
      category: "Identity & Access",
      status: "connected",
      detail: "Live Google Sign-In & verified session tokens enforcing per-user access.",
    },
    {
      id: "cloud-firestore",
      name: "Cloud Firestore",
      category: "Persistent Database",
      status: "connected",
      detail:
        "Live multi-collection persistence (users, protectedAddresses, deliveryEvents, consentDecisions, incidents, agentExecutionLogs, usageMetrics).",
    },
    {
      id: "gemini-live",
      name: "Gemini Live API (gemini-4-live)",
      category: "Real-Time Voice",
      status: "connected",
      detail:
        "Live full-duplex WebSocket PCM audio (16kHz/24kHz) with English, Tamil & Tanglish barge-in.",
    },
    {
      id: "gemini-agent",
      name: "Gemini Autonomous Agent (gemini-3.5-flash-lite / gemini-4-hydrogen)",
      category: "Reasoning & Tool Calling",
      status: "connected",
      detail:
        "Live 7-tool server-side function-calling orchestrator with usageMetadata token metering.",
    },
    ...Object.values(DELIVERY_PROVIDERS).map((provider) => ({
      id: `provider-${provider.platform.toLowerCase()}`,
      name: `${provider.displayName} Adapter`,
      category: provider.category,
      status: "simulated" as const,
      detail: provider.partnerApiStatus,
    })),
  ];
}

export function formatPlatformNotice(
  response: PlatformWebhookResponse | null,
  payload: PlatformWebhookPayload | null
): string {
  if (!response) {
    return payload
      ? `Dispatching simulated webhook for ${payload.order_id}...`
      : "No webhook dispatched yet.";
  }
  return response.notice;
}
