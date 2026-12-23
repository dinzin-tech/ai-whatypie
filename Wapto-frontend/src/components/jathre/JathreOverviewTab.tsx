/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { AlertTriangle, CheckCircle2, ClipboardList, Clock, ShieldAlert, UserCheck, Users, Wifi, WifiOff } from "lucide-react";
import { PRIORITY_BADGE_MAP, STATUS_BADGE_MAP } from "./JathreConstants";

interface OverviewProps {
  overview: any;
  configData: any;
  isLoading: boolean;
  onSelectTicket: (ticketId: string) => void;
  onSwitchTab: (tab: string) => void;
}

export default function JathreOverviewTab({ overview, configData, isLoading, onSelectTicket, onSwitchTab }: OverviewProps) {
  const stats = overview?.stats || {};
  const alerts = overview?.recent_alerts || [];
  const health = configData?.health;

  const cards = [
    { label: "Total Reports", value: stats.total_reports ?? 0, icon: ClipboardList, accent: "border-emerald-200 bg-white text-emerald-700" },
    { label: "New Reports", value: stats.new_reports ?? 0, icon: Clock, accent: "border-emerald-200 bg-white text-sky-700" },
    { label: "Pending Reports", value: stats.pending_reports ?? 0, icon: AlertTriangle, accent: "border-amber-200 bg-white text-amber-700" },
    { label: "Critical Reports", value: stats.critical_reports ?? 0, icon: ShieldAlert, accent: "border-red-300 bg-red-50/70 text-red-700" },
    { label: "Assigned Reports", value: stats.assigned_reports ?? 0, icon: UserCheck, accent: "border-emerald-200 bg-white text-indigo-700" },
    { label: "Resolved Reports", value: stats.resolved_reports ?? 0, icon: CheckCircle2, accent: "border-emerald-300 bg-emerald-50/60 text-emerald-800" },
    { label: "Active Volunteers", value: stats.active_volunteers ?? 0, icon: Users, accent: "border-emerald-200 bg-white text-emerald-700" },
  ];

  return (
    <div className="space-y-6">
      {/* WhatsApp Connection Banner */}
      <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3">
          <div className={`p-2.5 rounded-lg ${health?.connected ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
            {health?.connected ? <Wifi size={20} /> : <WifiOff size={20} />}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-slate-900">WhatsApp Gateway Status</h3>
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${health?.connected ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-amber-50 text-amber-800 border-amber-200"}`}>
                {(health?.status || "unconfigured").toUpperCase()}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              {health?.phoneNumber ? `Active Number: ${health.phoneNumber} — ` : ""}
              {health?.message || "Bind a WhatsApp phone number in Setup & QR before launching QR posters."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onSwitchTab("setup")}
          className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors shrink-0"
        >
          Configure / Health Check
        </button>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <div key={c.label} className={`rounded-xl border p-4 shadow-xs ${c.accent}`}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-600">{c.label}</span>
                <Icon size={16} />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900">{isLoading ? "…" : c.value}</div>
            </div>
          );
        })}
      </div>

      {/* Recent Critical & Escalated Alerts */}
      <div className="rounded-xl border border-emerald-200 bg-white shadow-xs overflow-hidden">
        <div className="px-4 py-3.5 border-b border-emerald-100 bg-emerald-50/50 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Critical & Escalated Incidents</h3>
            <p className="text-xs text-slate-500">Live database records requiring immediate human responder attention</p>
          </div>
          <button
            type="button"
            onClick={() => onSwitchTab("incidents")}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
          >
            View All Incidents →
          </button>
        </div>

        {alerts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No critical or escalated incidents recorded yet.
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
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${PRIORITY_BADGE_MAP[inc.priority] || ""}`}>
                      {inc.priority}
                    </span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${STATUS_BADGE_MAP[inc.status] || ""}`}>
                      {inc.status}
                    </span>
                    <span className="text-xs font-medium text-slate-600">{inc.category}</span>
                  </div>
                  <p className="text-sm text-slate-800 truncate">{inc.description}</p>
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
