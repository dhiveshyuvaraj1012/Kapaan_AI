import { useState } from "react";
import { Check, Clock, Copy, FileText, ShieldAlert } from "lucide-react";
import type { IncidentEntry } from "../data/mockOrders";

interface IncidentHistoryProps {
  incidents: IncidentEntry[];
}

export function IncidentHistory({ incidents }: IncidentHistoryProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopyComplaint = (id: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1800);
  };

  return (
    <section
      aria-label="Incident history"
      className="w-full bg-white border border-slate-200/90 rounded-2xl shadow-sm p-6 sm:p-8 flex flex-col"
    >
      <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
        <div>
          <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-slate-900">
            Incident history &amp; evidence
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5 tabular-nums">
            {incidents.length === 0
              ? "No guardian decisions logged yet"
              : `${incidents.length} recorded ${incidents.length === 1 ? "incident" : "incidents"}`}
          </p>
        </div>
      </div>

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
              {incidents.map((entry) => (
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
                        <p className="text-xs leading-relaxed">
                          {entry.complaintDraft}
                        </p>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
