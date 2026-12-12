import { useMemo, useState, type FormEvent } from "react";
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Package,
  PhoneCall,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  AlertTriangle,
  XCircle,
} from "lucide-react";
import type {
  DeliveryOrder,
  DeliveryPlatform,
  PaymentType,
} from "../data/mockOrders";
import type { CustomOrderInput } from "../services/deliveryProviders";

type RiskFilter = "all" | "low" | "high";

interface OrdersDashboardProps {
  orders: DeliveryOrder[];
  analyzingRisk: boolean;
  riskError: string | null;
  activeOrderId?: string | null;
  blockedSenders: string[];
  trustedSenders?: string[];
  autoCancelEnabled: boolean;
  nowMs: number;
  canAct?: boolean;
  actionInFlight?: boolean;
  isCallInProgress?: boolean;
  onReviewRiskyOrder: (order: DeliveryOrder) => void;
  onConfirmOrderDecision?: (
    order: DeliveryOrder,
    decision: "approve" | "reject"
  ) => void;
  onRetryRiskAnalysis: () => void;
  onSimulateOrder: (platform: DeliveryPlatform) => void;
  onSimulateCustomOrder?: (input: CustomOrderInput) => void;
  onUnblockSender?: (sender: string) => void;
  onTrustSender?: (sender: string, order: DeliveryOrder) => void;
  onBlockSender?: (sender: string, order: DeliveryOrder) => void;
  onClearOrders: () => void;
}

const SIMULATE_PLATFORMS: DeliveryPlatform[] = [
  "Amazon",
  "Flipkart",
  "Zomato",
  "Swiggy",
  "Other",
];

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString("en-IN")}`;
}

function formatRemainingTime(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function renderRiskLabel(order: DeliveryOrder, analyzingRisk: boolean) {
  if (analyzingRisk && !order.riskLevel) {
    return (
      <span className="text-xs text-slate-400 whitespace-nowrap">
        Analyzing...
      </span>
    );
  }
  const level = order.riskLevel ?? "Low";
  if (level === "High") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
        <ShieldAlert
          className="w-3.5 h-3.5 shrink-0 text-red-600"
          aria-hidden="true"
        />
        <span>High</span>
      </span>
    );
  }
  if (level === "Medium") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
        <AlertTriangle
          className="w-3.5 h-3.5 shrink-0 text-amber-600"
          aria-hidden="true"
        />
        <span>Medium</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D6E52] whitespace-nowrap">
      <CheckCircle2
        className="w-3.5 h-3.5 shrink-0 text-[#0D6E52]"
        aria-hidden="true"
      />
      <span>Low</span>
    </span>
  );
}

function renderPlatformStatusLine(order: DeliveryOrder) {
  const effectivePlatformStatus =
    order.platformStatus ??
    (order.status === "Approved" ||
    order.status === "Verified" ||
    order.status === "Delivered"
      ? "released"
      : order.status === "Rejected" ||
          order.status === "Sender Blocked" ||
          order.status === "Auto-Cancelled"
        ? "cancelled"
        : order.status === "Held, waiting for resident"
          ? "held"
          : null);

  if (!effectivePlatformStatus) return null;

  const modeTag =
    order.providerMode === "partner_api" ? "Live API" : "Simulated";

  if (effectivePlatformStatus === "released") {
    return (
      <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-[#0D6E52] whitespace-nowrap">
        {modeTag}: released
      </span>
    );
  }
  if (effectivePlatformStatus === "cancelled") {
    return (
      <span className="font-[family-name:var(--font-mono)] text-[11px] font-medium text-red-700 whitespace-nowrap">
        {modeTag}: cancelled
      </span>
    );
  }
  return (
    <span className="font-[family-name:var(--font-mono)] text-[11px] text-amber-700 whitespace-nowrap">
      {modeTag}: held
    </span>
  );
}

function renderStatusCell(
  order: DeliveryOrder,
  autoCancelEnabled: boolean,
  nowMs: number,
  isCallInProgress: boolean
) {
  const platformLine = renderPlatformStatusLine(order);

  if (
    order.status === "Rejected" ||
    order.status === "Sender Blocked" ||
    order.status === "Auto-Cancelled"
  ) {
    return (
      <div className="flex flex-col items-start gap-1">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <Ban className="w-3.5 h-3.5 shrink-0 text-red-600" aria-hidden="true" />
          <span>{order.status}</span>
        </span>
        {platformLine}
      </div>
    );
  }
  if (order.status === "Held, waiting for resident") {
    const remainingSec =
      autoCancelEnabled && order.holdExpiresAt
        ? Math.max(0, Math.ceil((order.holdExpiresAt - nowMs) / 1000))
        : null;

    return (
      <div className="flex flex-col items-start gap-1">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 whitespace-nowrap">
          <Clock
            className="w-3.5 h-3.5 shrink-0 text-amber-600"
            aria-hidden="true"
          />
          <span>Held, waiting for resident</span>
        </span>
        {order.confirmationState === "awaiting_confirmation" && (
          <span className="text-[11px] text-amber-800 whitespace-nowrap">
            Awaiting explicit confirmation
          </span>
        )}
        {remainingSec !== null && (
          <span className="font-[family-name:var(--font-mono)] text-[11px] text-amber-700 tabular-nums whitespace-nowrap">
            {isCallInProgress
              ? "Timer paused during call"
              : `Auto-cancel in ${formatRemainingTime(remainingSec)}`}
          </span>
        )}
        {platformLine}
      </div>
    );
  }
  if (order.status === "Pending Review") {
    return (
      <div className="flex flex-col items-start gap-1">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <ShieldAlert
            className="w-3.5 h-3.5 shrink-0 text-amber-600"
            aria-hidden="true"
          />
          <span>{order.status}</span>
        </span>
        {platformLine}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D6E52] whitespace-nowrap">
        <CheckCircle2
          className="w-3.5 h-3.5 shrink-0 text-[#0D6E52]"
          aria-hidden="true"
        />
        <span>{order.status}</span>
      </span>
      {platformLine}
    </div>
  );
}

export function OrdersDashboard({
  orders,
  analyzingRisk,
  riskError,
  activeOrderId,
  blockedSenders,
  trustedSenders = [],
  autoCancelEnabled,
  nowMs,
  canAct = true,
  actionInFlight = false,
  isCallInProgress = false,
  onReviewRiskyOrder,
  onConfirmOrderDecision,
  onRetryRiskAnalysis,
  onSimulateOrder,
  onSimulateCustomOrder,
  onUnblockSender,
  onTrustSender,
  onBlockSender,
  onClearOrders,
}: OrdersDashboardProps) {
  const [filter, setFilter] = useState<RiskFilter>("all");
  const [query, setQuery] = useState("");
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [showBlockedList, setShowBlockedList] = useState(false);

  const [customPlatform, setCustomPlatform] = useState<DeliveryPlatform>("Amazon");
  const [customPayment, setCustomPayment] = useState<PaymentType>("COD");
  const [customAmount, setCustomAmount] = useState("1499");
  const [customStore, setCustomStore] = useState("Unlisted Gadget Store");
  const [customSender, setCustomSender] = useState("Unknown sender (+91 ••••8819)");
  const [customItem, setCustomItem] = useState("Unrequested Electronics COD Box");

  const trustedSet = useMemo(
    () => new Set(trustedSenders.map((s) => s.trim().toLowerCase())),
    [trustedSenders]
  );
  const blockedSet = useMemo(
    () => new Set(blockedSenders.map((s) => s.trim().toLowerCase())),
    [blockedSenders]
  );

  const handleCustomSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!onSimulateCustomOrder || !canAct) return;
    const parsedAmount = Number(customAmount);
    onSimulateCustomOrder({
      platform: customPlatform,
      paymentType: customPayment,
      amount: Number.isFinite(parsedAmount) && parsedAmount >= 0 ? parsedAmount : 0,
      store: customStore.trim() || `${customPlatform} Merchant`,
      sender: customSender.trim() || "Unknown sender",
      item: customItem.trim() || `${customPayment} Parcel`,
    });
    setShowCustomForm(false);
  };

  const counts = useMemo(() => {
    const low = orders.filter((o) => o.riskLevel === "Low").length;
    const high = orders.filter(
      (o) => o.riskLevel === "High" || o.riskLevel === "Medium"
    ).length;
    return {
      all: orders.length,
      low,
      high,
    };
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((order) => {
      if (filter === "low" && order.riskLevel !== "Low") {
        return false;
      }
      if (
        filter === "high" &&
        order.riskLevel !== "High" &&
        order.riskLevel !== "Medium"
      ) {
        return false;
      }
      if (!q) return true;
      return (
        order.id.toLowerCase().includes(q) ||
        order.platform.toLowerCase().includes(q) ||
        order.store.toLowerCase().includes(q) ||
        order.sender.toLowerCase().includes(q) ||
        order.item.toLowerCase().includes(q) ||
        order.paymentType.toLowerCase().includes(q) ||
        order.status.toLowerCase().includes(q) ||
        (order.riskReason ?? "").toLowerCase().includes(q)
      );
    });
  }, [filter, orders, query]);

  return (
    <section
      aria-label="Incoming delivery orders"
      className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-8 flex flex-col"
    >
      <div className="flex flex-col gap-4 pb-5 border-b border-slate-200/80">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="font-[family-name:var(--font-display)] text-lg sm:text-xl font-semibold tracking-tight text-slate-900">
                Incoming delivery orders
              </h2>
              {analyzingRisk && (
                <span className="text-xs text-slate-500">
                  Running Gemini agent tools...
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1 tabular-nums">
              <span>
                {counts.all} {counts.all === 1 ? "order" : "orders"}
              </span>
              <span className="mx-2 text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="text-[#0D6E52] font-medium">
                {counts.low} low risk
              </span>
              <span className="mx-2 text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="text-red-700 font-medium">
                {counts.high} flagged risk
              </span>
              {blockedSenders.length > 0 && (
                <>
                  <span className="mx-2 text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-700 font-medium">
                    {blockedSenders.length} sender blocked
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {orders.length > 0 && canAct && (
              <button
                type="button"
                onClick={onClearOrders}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-red-50 hover:border-red-200 hover:text-red-700 text-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clear all</span>
              </button>
            )}

            <div
              role="group"
              aria-label="Filter delivery orders"
              className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            >
              {(
                [
                  { key: "all", label: "All" },
                  { key: "low", label: "Low risk" },
                  { key: "high", label: "High / Med" },
                ] as const
              ).map((tab) => {
                const active = filter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilter(tab.key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500 mr-1">
            Simulate order (Partner Adapter):
          </span>
          {SIMULATE_PLATFORMS.map((platform) => (
            <button
              key={platform}
              type="button"
              disabled={!canAct}
              onClick={() => onSimulateOrder(platform)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-[#0D6E52]" aria-hidden="true" />
              <span>{platform}</span>
            </button>
          ))}
          {onSimulateCustomOrder && (
            <button
              type="button"
              disabled={!canAct}
              onClick={() => setShowCustomForm((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                showCustomForm
                  ? "border-[#0D6E52] bg-emerald-50 text-[#0D6E52]"
                  : "border-slate-200 bg-white hover:bg-slate-50 text-slate-800"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Custom order test</span>
            </button>
          )}
          {blockedSenders.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBlockedList((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 bg-red-50/70 hover:bg-red-100/70 text-red-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer ml-auto"
            >
              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Blocked senders ({blockedSenders.length})</span>
              {showBlockedList ? (
                <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          )}
        </div>

        {showCustomForm && onSimulateCustomOrder && (
          <form
            onSubmit={handleCustomSubmit}
            className="p-4 rounded-xl border border-slate-200 bg-slate-50/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
          >
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Platform
              </label>
              <select
                value={customPlatform}
                onChange={(e) =>
                  setCustomPlatform(e.target.value as DeliveryPlatform)
                }
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#0D6E52]"
              >
                {SIMULATE_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Payment
              </label>
              <select
                value={customPayment}
                onChange={(e) =>
                  setCustomPayment(e.target.value as PaymentType)
                }
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#0D6E52]"
              >
                <option value="COD">COD</option>
                <option value="Prepaid">Prepaid</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Amount (₹)
              </label>
              <input
                type="number"
                min={0}
                max={200000}
                value={customAmount}
                onChange={(e) => setCustomAmount(e.target.value)}
                required
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#0D6E52]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Store
              </label>
              <input
                type="text"
                maxLength={100}
                value={customStore}
                onChange={(e) => setCustomStore(e.target.value)}
                placeholder="Store name"
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#0D6E52]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Sender
              </label>
              <input
                type="text"
                maxLength={100}
                value={customSender}
                onChange={(e) => setCustomSender(e.target.value)}
                placeholder="Sender ID or phone"
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#0D6E52]"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Item description
              </label>
              <input
                type="text"
                maxLength={140}
                value={customItem}
                onChange={(e) => setCustomItem(e.target.value)}
                placeholder="Parcel or food item"
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-[#0D6E52]"
              />
            </div>
            <div className="lg:col-span-2 flex items-center gap-2 justify-end">
              <button
                type="button"
                onClick={() => setShowCustomForm(false)}
                className="h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canAct || analyzingRisk}
                className="h-9 px-4 text-xs font-medium rounded-lg bg-[#0D6E52] hover:bg-[#0A5740] disabled:opacity-50 text-white cursor-pointer whitespace-nowrap"
              >
                Run agent screening
              </button>
            </div>
          </form>
        )}

        {showBlockedList && blockedSenders.length > 0 && (
          <div className="p-3.5 rounded-xl border border-red-200/80 bg-red-50/40 space-y-2">
            <div className="text-xs font-semibold text-red-900">
              Blocked senders at this protected address
            </div>
            <div className="flex flex-wrap gap-2">
              {blockedSenders.map((sender) => (
                <div
                  key={sender}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-red-200 bg-white text-xs text-slate-800"
                >
                  <span>{sender}</span>
                  {onUnblockSender && (
                    <button
                      type="button"
                      disabled={!canAct}
                      onClick={() => onUnblockSender(sender)}
                      className="text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Unblock
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {riskError && (
        <div
          role="alert"
          className="mt-4 px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs flex items-center justify-between gap-3"
        >
          <span>Risk analysis unavailable: {riskError}</span>
          <button
            type="button"
            onClick={onRetryRiskAnalysis}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      <div className="py-4">
        <div className="relative">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by platform, store, sender, item, or risk reason..."
            aria-label="Filter incoming delivery orders"
            className="w-full h-10 pl-10 pr-3.5 text-sm bg-slate-50/70 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#0D6E52] transition-colors"
          />
        </div>
      </div>

      {orders.length === 0 ? (
        <div className="py-12 flex flex-col items-center justify-center text-center border-t border-slate-100">
          <Package
            className="w-7 h-7 text-slate-300 mb-2.5"
            aria-hidden="true"
          />
          <p className="text-sm font-medium text-slate-800">
            No incoming delivery orders yet
          </p>
          <p className="text-xs text-slate-500 mt-1 mb-5 max-w-md">
            Simulate an incoming COD arrival from Amazon, Flipkart, Zomato,
            Swiggy, or Other courier to run the 7-tool Gemini agent and Live
            Voice confirmation.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {SIMULATE_PLATFORMS.map((platform) => (
              <button
                key={platform}
                type="button"
                disabled={!canAct}
                onClick={() => onSimulateOrder(platform)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus
                  className="w-3.5 h-3.5 text-[#0D6E52]"
                  aria-hidden="true"
                />
                <span>Simulate {platform}</span>
              </button>
            ))}
          </div>
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="py-12 flex flex-col items-center justify-center text-center border-t border-slate-100">
          <Package
            className="w-7 h-7 text-slate-300 mb-2.5"
            aria-hidden="true"
          />
          <p className="text-sm font-medium text-slate-800">
            No matching delivery orders
          </p>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            Clear your search or reset the risk filter to view all{" "}
            {orders.length} incoming {orders.length === 1 ? "order" : "orders"}.
          </p>
          <button
            type="button"
            onClick={() => {
              setFilter("all");
              setQuery("");
            }}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer whitespace-nowrap"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto -mx-2 px-2">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Platform &amp; Store
                </th>
                <th className="py-2.5 pr-4 font-medium">
                  Order, Sender &amp; Risk Reason
                </th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Payment
                </th>
                <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">
                  Amount
                </th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Time
                </th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Risk
                </th>
                <th className="py-2.5 font-medium whitespace-nowrap">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredOrders.map((order) => {
                const isHighRisk = order.riskLevel === "High";
                const isHeld = order.status === "Held, waiting for resident";
                const isTerminal =
                  order.status === "Verified" ||
                  order.status === "Delivered" ||
                  order.status === "Approved" ||
                  order.status === "Rejected" ||
                  order.status === "Sender Blocked" ||
                  order.status === "Auto-Cancelled";
                const isReviewable = isHighRisk && !isTerminal;
                const isActive = activeOrderId === order.id;
                return (
                  <tr
                    key={order.id}
                    onClick={() => {
                      if (isReviewable && canAct) {
                        onReviewRiskyOrder(order);
                      }
                    }}
                    className={`transition-colors ${
                      isReviewable && canAct ? "cursor-pointer" : ""
                    } ${
                      isActive
                        ? "bg-emerald-50/70"
                        : isReviewable
                          ? "bg-red-50/35 hover:bg-red-50/70"
                          : "hover:bg-slate-50/80"
                    }`}
                  >
                    <td className="py-3.5 pr-4 align-top whitespace-nowrap">
                      <div className="font-medium text-slate-900">
                        {order.platform}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {order.store}
                      </div>
                      <div className="font-[family-name:var(--font-mono)] text-[11px] text-slate-400 tabular-nums mt-0.5">
                        {order.id}
                      </div>
                    </td>

                    <td className="py-3.5 pr-4 align-top min-w-[210px]">
                      <div className="font-medium text-slate-900">
                        {order.item}
                      </div>
                      <div
                        className={`text-xs mt-0.5 ${
                          isHighRisk
                            ? "text-red-800 font-medium"
                            : "text-slate-600"
                        }`}
                      >
                        {order.sender}
                      </div>
                      <div className="text-xs text-slate-500 mt-1 leading-snug">
                        {analyzingRisk && !order.riskReason
                          ? "Evaluating sender, payment, timing, and order history..."
                          : order.riskReason ?? "Pending analysis"}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-3">
                        {(isReviewable || isActive) && canAct && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onReviewRiskyOrder(order);
                            }}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer whitespace-nowrap"
                          >
                            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {isActive
                                ? "On verification call"
                                : "Call me to review order"}
                            </span>
                          </button>
                        )}
                        {isHeld && canAct && onConfirmOrderDecision && (
                          <>
                            <button
                              type="button"
                              disabled={actionInFlight}
                              onClick={(e) => {
                                e.stopPropagation();
                                onConfirmOrderDecision(order, "approve");
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-[#0D6E52] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Approve</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionInFlight}
                              onClick={(e) => {
                                e.stopPropagation();
                                onConfirmOrderDecision(order, "reject");
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                            >
                              <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Confirm Reject</span>
                            </button>
                          </>
                        )}
                        {onTrustSender &&
                          canAct &&
                          order.sender !== "Unwanted Delivery Report" &&
                          !trustedSet.has(order.sender.toLowerCase()) &&
                          order.status !== "Rejected" &&
                          order.status !== "Sender Blocked" &&
                          order.status !== "Auto-Cancelled" && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTrustSender(order.sender, order);
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#0D6E52] cursor-pointer whitespace-nowrap"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Trust sender</span>
                            </button>
                          )}
                        {onBlockSender &&
                          canAct &&
                          !actionInFlight &&
                          order.sender !== "Unwanted Delivery Report" &&
                          !blockedSet.has(order.sender.toLowerCase()) && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onBlockSender(order.sender, order);
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-red-700 cursor-pointer whitespace-nowrap"
                            >
                              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Block sender</span>
                            </button>
                          )}
                      </div>
                    </td>

                    <td className="py-3.5 pr-4 align-top whitespace-nowrap">
                      <span
                        className={`text-xs font-medium ${
                          order.paymentType === "COD"
                            ? "text-amber-800"
                            : "text-slate-700"
                        }`}
                      >
                        {order.paymentType}
                      </span>
                    </td>

                    <td className="py-3.5 pr-4 align-top text-right whitespace-nowrap font-[family-name:var(--font-mono)] text-xs sm:text-sm font-medium text-slate-900 tabular-nums">
                      {formatInr(order.amount)}
                    </td>

                    <td className="py-3.5 pr-4 align-top whitespace-nowrap">
                      <div className="font-[family-name:var(--font-mono)] text-xs text-slate-700 tabular-nums">
                        {order.time}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {order.eta}
                      </div>
                    </td>

                    <td className="py-3.5 pr-4 align-top whitespace-nowrap">
                      {renderRiskLabel(order, analyzingRisk)}
                    </td>

                    <td className="py-3.5 align-top whitespace-nowrap">
                      {renderStatusCell(
                        order,
                        autoCancelEnabled,
                        nowMs,
                        isCallInProgress
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
