/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BarChart3, Building2, ClipboardList, LayoutDashboard, LifeBuoy, MapPin, QrCode, ShieldAlert, Users } from "lucide-react";
import { io as socketIo } from "socket.io-client";
import { toast } from "sonner";
import { useGetJathreConfigQuery, useGetJathreOverviewQuery } from "@/src/redux/api/jathreApi";
import { useAppSelector } from "@/src/redux/hooks";
import { ROUTES } from "@/src/constants";
import JathreOverviewTab from "./JathreOverviewTab";
import JathreIncidentsTab from "./JathreIncidentsTab";
import JathreMapTab from "./JathreMapTab";
import JathreVolunteersTab from "./JathreVolunteersTab";
import JathreLocationsTab from "./JathreLocationsTab";
import JathreAnalyticsTab from "./JathreAnalyticsTab";
import JathreSetupQrTab from "./JathreSetupQrTab";

const ADMIN_TABS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "incidents", label: "All Tickets", icon: ClipboardList },
  { id: "map", label: "Map Editor & Live Pins", icon: MapPin },
  { id: "volunteers", label: "Volunteers", icon: Users },
  { id: "locations", label: "Locations & Parking", icon: LifeBuoy },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "setup", label: "Setup & QR", icon: QrCode },
] as const;

const DEPT_TABS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "incidents", label: "Assigned Tickets", icon: ClipboardList },
  { id: "map", label: "Department Map", icon: MapPin },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
] as const;

const VOLUNTEER_TABS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "incidents", label: "Incidents", icon: ClipboardList },
  { id: "map", label: "Map View", icon: MapPin },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
] as const;

export default function JathreDashboard({ mode = "ALL" }: { mode?: "ALL" | "POLICE" | "BBMP" }) {
  const { user } = useAppSelector((state) => state.auth);
  const baseRole = String(user?.role || "").toLowerCase();
  const roleKey = String(user?.role_key || "").toLowerCase();
  const isBaseAdmin = baseRole === "user" || baseRole === "super_admin";
  const isLockedPolice = !isBaseAdmin && roleKey === "police";
  const isLockedBbmp = !isBaseAdmin && (roleKey === "bbmp" || roleKey === "nagarasabha");
  const isVolunteerOnly = !isBaseAdmin && roleKey === "jathre_volunteer";
  const effectiveMode: "ALL" | "POLICE" | "BBMP" = isLockedPolice ? "POLICE" : isLockedBbmp ? "BBMP" : mode;
  const isAdminUser = isBaseAdmin || (!isLockedPolice && !isLockedBbmp && !isVolunteerOnly);

  const [activeTab, setActiveTab] = useState<string>("overview");
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);

  const departmentScope = effectiveMode === "ALL" ? null : effectiveMode;
  const { data: overviewRes, isLoading: overviewLoading, refetch: refetchOverview } = useGetJathreOverviewQuery(
    departmentScope ? { department: departmentScope } : {}
  );
  const { data: configRes } = useGetJathreConfigQuery();

  useEffect(() => {
    const socketUrl = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL?.replace(/\/api\/?$/, "") || "http://localhost:5000";
    const socket = socketIo(socketUrl, { path: "/socket.io", transports: ["websocket", "polling"] });

    socket.on("jathre:alert", (alert: any) => {
      toast.error(`🚨 ${alert.priority}: ${alert.ticket_id} — ${alert.reason || alert.category}`);
      refetchOverview();
    });
    socket.on("jathre:incident_created", () => {
      refetchOverview();
    });
    socket.on("jathre:incident_updated", () => {
      refetchOverview();
    });

    return () => {
      socket.disconnect();
    };
  }, [refetchOverview]);

  const handleOpenTicket = (ticketObjectId: string) => {
    setSelectedTicketId(ticketObjectId);
    setActiveTab("incidents");
  };

  const tabs = isVolunteerOnly ? VOLUNTEER_TABS : (effectiveMode === "ALL" ? ADMIN_TABS : DEPT_TABS);

  const headerConfig =
    effectiveMode === "POLICE"
      ? {
          gradient: "from-slate-800 to-blue-800",
          badge: "POLICE COORDINATION DESK (COMMUNITY LIAISON)",
          title: "Jathre Sahayaka – Police Desk",
          subtitle: "Missing Persons, Personal Belongings (Lost & Found), Violence & Crowd Safety Reports",
        }
      : effectiveMode === "BBMP"
      ? {
          gradient: "from-teal-800 to-emerald-700",
          badge: "NAGARASABHA / BBMP CIVIC DESK",
          title: "Jathre Sahayaka – Nagarasabha / BBMP Desk",
          subtitle: "Garbage / Cleanliness, Drinking Water, Toilets, Streetlights & Road Access Issues",
        }
      : {
          gradient: "from-emerald-700 to-emerald-600",
          badge: "NELAMANGALA KADLEKAI JATHRE • MASTER ADMIN",
          title: "Jathre Sahayaka – Powered by WhatyPie",
          subtitle: "All Tickets (Police + BBMP + General), Live Map Point Editor & QR Onboarding",
        };

  return (
    <div className="-m-4 md:-m-6 min-h-screen bg-emerald-50/40 p-2.5 sm:p-5 lg:p-6 space-y-3 sm:space-y-5 overflow-x-hidden">
      {/* Header */}
      <div className={`rounded-xl sm:rounded-2xl bg-gradient-to-r ${headerConfig.gradient} text-white p-3.5 sm:p-5 shadow-sm print:hidden`}>
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="px-2 sm:px-2.5 py-0.5 rounded-full bg-white/20 text-[10px] sm:text-[11px] font-bold tracking-wide">
                {headerConfig.badge}
              </span>
              <span className="px-2 sm:px-2.5 py-0.5 rounded-full bg-black/20 text-[10px] sm:text-[11px] font-medium">
                Community Initiative
              </span>
            </div>
            <h1 className="text-lg sm:text-2xl font-extrabold mt-1.5 tracking-tight leading-snug">
              {headerConfig.title}
            </h1>
            <p className="text-[11px] sm:text-sm text-white/85 mt-0.5 leading-snug">
              {headerConfig.subtitle}
            </p>
          </div>

          {/* Desk Switcher + Disclaimer */}
          <div className="flex flex-col sm:items-end gap-2 w-full lg:w-auto">
            {isAdminUser && (
              <div className="grid grid-cols-3 sm:flex items-center gap-1.5 w-full sm:w-auto">
                <Link
                  href={ROUTES.JathreSahayaka}
                  className={`px-2 sm:px-3 py-2 sm:py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 sm:gap-1.5 border truncate ${
                    effectiveMode === "ALL" ? "bg-white text-emerald-900 border-white" : "bg-white/10 text-white border-white/25 hover:bg-white/20"
                  }`}
                >
                  <LayoutDashboard size={13} className="shrink-0" />
                  <span className="truncate">Admin (All)</span>
                </Link>
                <Link
                  href={ROUTES.JathrePolice}
                  className={`px-2 sm:px-3 py-2 sm:py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 sm:gap-1.5 border truncate ${
                    effectiveMode === "POLICE" ? "bg-white text-blue-900 border-white" : "bg-white/10 text-white border-white/25 hover:bg-white/20"
                  }`}
                >
                  <ShieldAlert size={13} className="shrink-0" />
                  <span className="truncate">Police Desk</span>
                </Link>
                <Link
                  href={ROUTES.JathreBbmp}
                  className={`px-2 sm:px-3 py-2 sm:py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 sm:gap-1.5 border truncate ${
                    effectiveMode === "BBMP" ? "bg-white text-teal-900 border-white" : "bg-white/10 text-white border-white/25 hover:bg-white/20"
                  }`}
                >
                  <Building2 size={13} className="shrink-0" />
                  <span className="truncate">BBMP Desk</span>
                </Link>
              </div>
            )}
            <div className="text-[10px] sm:text-[11px] text-white/80">
              Non-official community initiative • Emergencies in India: Dial 112
            </div>
          </div>
        </div>

        {/* Mobile-first Horizontal Tab Bar */}
        <div className="mt-3 sm:mt-4 flex items-center gap-1.5 overflow-x-auto snap-x snap-mandatory pb-1 no-scrollbar -mx-1 px-1">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`snap-start px-3 sm:px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[36px] transition-colors ${
                  active ? "bg-white text-slate-900 shadow-xs" : "bg-black/20 text-white hover:bg-black/30"
                }`}
              >
                <Icon size={14} /> {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Tab Content */}
      <div>
        {activeTab === "overview" && (
          <JathreOverviewTab
            mode={effectiveMode}
            overview={overviewRes?.data}
            configData={configRes?.data}
            isLoading={overviewLoading}
            onSelectTicket={handleOpenTicket}
            onSwitchTab={setActiveTab}
          />
        )}
        {activeTab === "incidents" && (
          <JathreIncidentsTab
            departmentScope={departmentScope}
            selectedTicketId={selectedTicketId}
            onSelectTicket={setSelectedTicketId}
          />
        )}
        {activeTab === "map" && (
          <JathreMapTab departmentScope={departmentScope} onSelectTicket={handleOpenTicket} />
        )}
        {effectiveMode === "ALL" && isAdminUser && activeTab === "volunteers" && <JathreVolunteersTab />}
        {effectiveMode === "ALL" && isAdminUser && activeTab === "locations" && <JathreLocationsTab />}
        {activeTab === "analytics" && <JathreAnalyticsTab departmentScope={departmentScope} />}
        {effectiveMode === "ALL" && isAdminUser && activeTab === "setup" && <JathreSetupQrTab />}
      </div>
    </div>
  );
}
