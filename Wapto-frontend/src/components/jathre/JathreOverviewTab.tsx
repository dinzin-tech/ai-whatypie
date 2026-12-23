/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { AlertTriangle, Building2, CheckCircle2, ClipboardList, Clock, ShieldAlert, UserCheck, Users, Wifi, WifiOff } from "lucide-react";
import { DEPARTMENT_BADGE_MAP, PRIORITY_BADGE_MAP, STATUS_BADGE_MAP } from "./JathreConstants";

interface OverviewProps {
  mode?: "ALL" | "POLICE" | "BBMP";
  overview: any;
  configData: any;
  isLoading: boolean;
  onSelectTicket: (ticketId: string) => void;
  onSwitchTab: (tab: string) => void;
}

export default function JathreOverviewTab({
  mode = "ALL",
  overview,
  configData,
  isLoading,
  onSelectTicket,
  onSwitchTab,
}: OverviewProps) {
  const stats = overview?.stats || {};
  const byCat = stats.by_category || {};
  const alerts = overview?.recent_alerts || [];
  const health = configData?.health;

  const cards =
    mode === "POLICE"
      ? [
          { label: "Total Police Cases", value: stats.total_reports ?? 0, icon: ShieldAlert, accent: "border-blue-200 bg-white text-blue-800" },
          { label: "Missing Person / Child", value: byCat.MISSING_PERSON ?? 0, icon: AlertTriangle, accent: "border-red-300 bg-red-50/70 text-red-700" },
          { label: "Lost & Found Belongings", value: (byCat.LOST_ITEM ?? 0) + (byCat.FOUND_ITEM ?? 0), icon: ClipboardList, accent: "border-blue-200 bg-white text-indigo-700" },
          { label: "Violence / Safety / Crowd", value: (byCat.VIOLENCE ?? 0) + (byCat.POLICE_ISSUE ?? 0) + (byCat.CROWD_CONGESTION ?? 0), icon: ShieldAlert, accent: "border-orange-200 bg-orange-50/50 text-orange-800" },
          { label: "Pending Action", value: stats.pending_reports ?? 0, icon: Clock, accent: "border-amber-200 bg-white text-amber-700" },
          { label: "Critical Active", value: stats.critical_reports ?? 0, icon: AlertTriangle, accent: "border-red-200 bg-white text-red-700" },
          { label: "Resolved Cases", value: stats.resolved_reports ?? 0, icon: CheckCircle2, accent: "border-emerald-300 bg-emerald-50/60 text-emerald-800" },
        ]
      : mode === "BBMP"
      ? [
          { label: "Total Civic Issues", value: stats.total_reports ?? 0, icon: Building2, accent: "border-teal-200 bg-white text-teal-800" },
          { label: "Garbage / Cleanliness", value: byCat.SANITATION ?? 0, icon: ClipboardList, accent: "border-teal-200 bg-white text-emerald-700" },
          { label: "Drinking Water", value: byCat.DRINKING_WATER ?? 0, icon: Clock, accent: "border-sky-200 bg-white text-sky-700" },
          { label: "Toilet / Sanitation", value: byCat.TOILET ?? 0, icon: AlertTriangle, accent: "border-amber-200 bg-white text-amber-700" },
          { label: "Streetlights / Roads", value: (byCat.ELECTRICITY ?? 0) + (byCat.ROAD_ACCESS ?? 0) + (byCat.BBMP_ISSUE ?? 0), icon: UserCheck, accent: "border-indigo-200 bg-white text-indigo-700" },
          { label: "Pending Civic", value: stats.pending_reports ?? 0, icon: Clock, accent: "border-amber-200 bg-white text-amber-700" },
          { label: "Resolved Issues", value: stats.resolved_reports ?? 0, icon: CheckCircle2, accent: "border-emerald-300 bg-emerald-50/60 text-emerald-800" },
        ]
      : [
          { label: "Total Reports (All)", value: stats.total_reports ?? 0, icon: ClipboardList, accent: "border-emerald-200 bg-white text-emerald-700" },
          { label: "Police Desk Tickets", value: stats.police_reports ?? 0, icon: ShieldAlert, accent: "border-blue-200 bg-blue-50/40 text-blue-800" },
          { label: "Nagarasabha / BBMP", value: stats.bbmp_reports ?? 0, icon: Building2, accent: "border-teal-200 bg-teal-50/40 text-teal-800" },
          { label: "Critical Reports", value: stats.critical_reports ?? 0, icon: AlertTriangle, accent: "border-red-300 bg-red-50/70 text-red-700" },
          { label: "Pending Reports", value: stats.pending_reports ?? 0, icon: Clock, accent: "border-amber-200 bg-white text-amber-700" },
          { label: "Resolved Reports", value: stats.resolved_reports ?? 0, icon: CheckCircle2, accent: "border-emerald-300 bg-emerald-50/60 text-emerald-800" },
          { label: "Active Volunteers", value: stats.active_volunteers ?? 0, icon: Users, accent: "border-emerald-200 bg-white text-emerald-700" },
        ];

  return (
    <div className="space-y-4 sm:space-y-6">
      {mode === "ALL" && (
        <div className="rounded-xl border border-emerald-200 bg-white p-3.5 sm:p-4 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className={`p-2 sm:p-2.5 rounded-lg shrink-0 ${health?.connected ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
              {health?.connected ? <Wifi size={18} /> : <WifiOff size={18} />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-semibold text-slate-900">WhatsApp Gateway Status</h3>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${health?.connected ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-amber-50 text-amber-800 border-amber-200"}`}>
                  {(health?.status || "unconfigured").toUpperCase()}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-0.5 break-words">
                {health?.phoneNumber ? `Active Number: ${health.phoneNumber} — ` : ""}
                {health?.message || "Bind a WhatsApp phone number in Setup & QR before launching QR posters."}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={() => onSwitchTab("map")}
              className="px-3 py-2 rounded-lg text-xs font-semibold border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 transition-colors text-center"
            >
              Update Map
            </button>
            <button
              type="button"
              onClick={() => onSwitchTab("setup")}
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors text-center"
            >
              Setup &amp; Health
            </button>
          </div>
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-2.5 sm:gap-3">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <div key={c.label} className={`rounded-xl border p-3 sm:p-4 shadow-xs ${c.accent}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] sm:text-xs font-medium text-slate-600 leading-tight">{c.label}</span>
                <Icon size={15} className="shrink-0" />
              </div>
              <div className="mt-1.5 sm:mt-2 text-xl sm:text-2xl font-bold text-slate-900">{isLoading ? "…" : c.value}</div>
            </div>
          );
        })}
      </div>

      {/* Priority Queue */}
      <div className="rounded-xl border border-emerald-200 bg-white shadow-xs overflow-hidden">
        <div className="px-4 py-3.5 border-b border-emerald-100 bg-emerald-50/50 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {mode === "POLICE"
                ? "Priority Police Coordination Queue (Missing / Violence / Escalated)"
                : mode === "BBMP"
                ? "Priority Nagarasabha / BBMP Civic Queue"
                : "Critical & Escalated Incidents (All Departments)"}
            </h3>
            <p className="text-xs text-slate-500">Live database records requiring responder attention</p>
          </div>
          <button
            type="button"
            onClick={() => onSwitchTab("incidents")}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
          >
            View All Tickets →
          </button>
        </div>

        {alerts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No critical or escalated incidents recorded in this queue yet.
          </div>
        ) : (
          <div className="divide-y divide-emerald-100">
            {alerts.map((inc: any) => (
              <div
                key={inc._id}
                onClick={() => onSelectTicket(inc._id)}
                className="p-4 hover:bg-emerald-50/40 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-emerald-900 font-mono">{inc.ticket_id}</span>
                    {inc.department && (
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${DEPARTMENT_BADGE_MAP[inc.department] || ""}`}>
                        {inc.department}
                      </span>
                    )}
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${PRIORITY_BADGE_MAP[inc.priority] || ""}`}>
                      {inc.priority}
                    </span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${STATUS_BADGE_MAP[inc.status] || ""}`}>
                      {inc.status}
                    </span>
                    <span className="text-xs font-medium text-slate-600">{inc.category}</span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-800 line-clamp-2 sm:truncate">{inc.description}</p>
                  <p className="text-xs text-slate-500">
                    Location: {inc.location_text || "Not specified"} • Team: {inc.assigned_team}
                    {inc.assigned_volunteer?.name ? ` • Volunteer: ${inc.assigned_volunteer.name}` : ""}
                  </p>
                </div>
                <span className="text-xs text-slate-400 shrink-0">
                  {new Date(inc.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
