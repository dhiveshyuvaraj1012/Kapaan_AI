import { useMemo, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { IncidentEntry } from "../data/mockOrders";

type IncidentCategory = "all" | "blocks" | "approvals" | "governance";

interface IncidentHistoryProps {
  incidents: IncidentEntry[];
  canAct?: boolean;
  draftingId?: string | null;
  onGenerateComplaintDraft?: (incident: IncidentEntry) => void;
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function escapeCsvCell(value: string | undefined): string {
  const raw = String(value ?? "");
  return `"${raw.replace(/"/g, '""')}"`;
}

function isComplaintEligible(entry: IncidentEntry): boolean {
  const action = entry.action.toLowerCase();
  return (
    action.includes("reject") ||
    action.includes("block") ||
    action.includes("auto-cancel") ||
    action.includes("unwanted")
  );
}

export function IncidentHistory({
  incidents,
  canAct = true,
  draftingId = null,
  onGenerateComplaintDraft,
}: IncidentHistoryProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<IncidentCategory>("all");

  const filteredIncidents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return incidents.filter((entry) => {
      const actionLower = entry.action.toLowerCase();
      if (category === "blocks" && !isComplaintEligible(entry)) {
        return false;
      }
      if (
        category === "approvals" &&
        !actionLower.includes("approv") &&
        !actionLower.includes("trust")
      ) {
        return false;
      }
      if (
        category === "governance" &&
        !actionLower.includes("lock") &&
        !actionLower.includes("policy") &&
        !actionLower.includes("alert") &&
        !actionLower.includes("unblock") &&
        !actionLower.includes("governance")
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.orderId.toLowerCase().includes(q) ||
        (entry.platform ?? "").toLowerCase().includes(q) ||
        entry.action.toLowerCase().includes(q) ||
        entry.reason.toLowerCase().includes(q) ||
        (entry.evidence ?? "").toLowerCase().includes(q) ||
        (entry.complaintDraft ?? "").toLowerCase().includes(q)
      );
    });
  }, [category, incidents, search]);

  const handleCopyComplaint = (id: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1800);
  };

  const handleExportJson = () => {
    triggerDownload(
      `kaapaan-incidents-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          count: filteredIncidents.length,
          incidents: filteredIncidents,
        },
        null,
        2
      ),
      "application/json"
    );
  };

  const handleExportCsv = () => {
    const header = [
      "Time",
      "Order ID",
      "Platform",
      "Action",
      "Reason",
      "Evidence",
      "Complaint Draft",
    ].join(",");
    const rows = filteredIncidents.map((item) =>
      [
        escapeCsvCell(item.time),
        escapeCsvCell(item.orderId),
        escapeCsvCell(item.platform ?? "System"),
        escapeCsvCell(item.action),
        escapeCsvCell(item.reason),
        escapeCsvCell(item.evidence),
        escapeCsvCell(item.complaintDraft),
      ].join(",")
    );
    triggerDownload(
      `kaapaan-incidents-${new Date().toISOString().slice(0, 10)}.csv`,
      [header, ...rows].join("\n"),
      "text/csv;charset=utf-8"
    );
  };

  return (
    <section
      aria-label="Incident history"
      className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-8 flex flex-col"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
        <div>
          <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-slate-900">
            Incident history &amp; evidence
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5 tabular-nums">
            {incidents.length === 0
              ? "No guardian decisions logged yet"
              : `${filteredIncidents.length} of ${incidents.length} recorded ${incidents.length === 1 ? "incident" : "incidents"}`}
          </p>
        </div>

        {incidents.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </button>
          </div>
        )}
      </div>

      {incidents.length > 0 && (
        <div className="py-4 flex flex-wrap items-center gap-3 border-b border-slate-100">
          <div className="relative flex-1 min-w-[210px]">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search incidents by order, action, reason, or evidence..."
              aria-label="Search incident history"
              className="w-full h-9 pl-10 pr-3 text-xs bg-slate-50/70 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#0D6E52]"
            />
          </div>
          <div
            role="group"
            aria-label="Filter incidents by category"
            className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            {(
              [
                { key: "all", label: "All" },
                { key: "blocks", label: "Rejects & Blocks" },
                { key: "approvals", label: "Approvals" },
                { key: "governance", label: "Locks & Policies" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setCategory(tab.key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  category === tab.key
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {incidents.length === 0 ? (
        <div className="py-8 flex flex-col items-center justify-center text-center">
          <Clock className="w-6 h-6 text-slate-300 mb-2" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-700">
            No incidents logged yet
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-md">
            Voice decisions (approve, reject, block sender, set policy, lock
            address, alert contact, and auto-cancel timeouts) appear here with
            their time and reason.
          </p>
        </div>
      ) : filteredIncidents.length === 0 ? (
        <div className="py-8 flex flex-col items-center justify-center text-center">
          <Clock className="w-6 h-6 text-slate-300 mb-2" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-700">
            No matching incidents
          </p>
          <p className="text-xs text-slate-500 mt-1 mb-3">
            Clear your search or select All to inspect all recorded evidence.
          </p>
          <button
            type="button"
            onClick={() => {
              setCategory("all");
              setSearch("");
            }}
            className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            Reset incident filters
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto -mx-2 px-2 mt-2">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Time
                </th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Order
                </th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                  Action
                </th>
                <th className="py-2.5 font-medium">Reason &amp; Evidence</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredIncidents.map((entry) => {
                const showDraftButton =
                  canAct &&
                  onGenerateComplaintDraft &&
                  !entry.complaintDraft &&
                  isComplaintEligible(entry);
                const isDrafting = draftingId === entry.id;
                return (
                  <tr key={entry.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-4 align-top whitespace-nowrap font-[family-name:var(--font-mono)] text-xs text-slate-600 tabular-nums">
                      {entry.time}
                    </td>
                    <td className="py-3 pr-4 align-top whitespace-nowrap">
                      <span className="font-[family-name:var(--font-mono)] text-xs font-medium text-slate-900 tabular-nums">
                        {entry.orderId}
                      </span>
                      {entry.platform && (
                        <span className="text-xs text-slate-500 ml-1.5">
                          · {entry.platform}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-4 align-top whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-900">
                        <ShieldAlert
                          className="w-3.5 h-3.5 text-[#0D6E52] shrink-0"
                          aria-hidden="true"
                        />
                        <span>{entry.action}</span>
                      </span>
                    </td>
                    <td className="py-3 align-top text-xs text-slate-700 leading-relaxed min-w-[230px]">
                      <div>{entry.reason}</div>
                      {entry.evidence && (
                        <div className="mt-1 text-[11px] text-slate-500 font-[family-name:var(--font-mono)]">
                          Evidence: {entry.evidence}
                        </div>
                      )}
                      {showDraftButton && (
                        <div className="mt-2">
                          <button
                            type="button"
                            disabled={Boolean(draftingId)}
                            onClick={() => onGenerateComplaintDraft(entry)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-[11px] font-medium text-[#0D6E52] cursor-pointer"
                          >
                            <Sparkles className="w-3 h-3" aria-hidden="true" />
                            <span>
                              {isDrafting ? "Drafting..." : "Draft complaint"}
                            </span>
                          </button>
                        </div>
                      )}
                      {entry.complaintDraft && (
                        <div className="mt-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-700">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-800">
                              <FileText
                                className="w-3 h-3 text-[#0D6E52]"
                                aria-hidden="true"
                              />
                              <span>Complaint draft</span>
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyComplaint(
                                  entry.id,
                                  entry.complaintDraft ?? ""
                                )
                              }
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D6E52] hover:text-[#0A5740] cursor-pointer"
                            >
                              {copiedId === entry.id ? (
                                <>
                                  <Check className="w-3 h-3" aria-hidden="true" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                          <p className="text-xs leading-relaxed whitespace-pre-line">
                            {entry.complaintDraft}
                          </p>
                        </div>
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
