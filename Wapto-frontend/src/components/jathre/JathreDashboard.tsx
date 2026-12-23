/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useState } from "react";
import { BarChart3, ClipboardList, LayoutDashboard, LifeBuoy, MapPin, QrCode, Users } from "lucide-react";
import { io as socketIo } from "socket.io-client";
import { toast } from "sonner";
import { useGetJathreConfigQuery, useGetJathreOverviewQuery } from "@/src/redux/api/jathreApi";
import JathreOverviewTab from "./JathreOverviewTab";
import JathreIncidentsTab from "./JathreIncidentsTab";
import JathreMapTab from "./JathreMapTab";
import JathreVolunteersTab from "./JathreVolunteersTab";
import JathreLocationsTab from "./JathreLocationsTab";
import JathreAnalyticsTab from "./JathreAnalyticsTab";
import JathreSetupQrTab from "./JathreSetupQrTab";

const TABS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "incidents", label: "Incidents", icon: ClipboardList },
  { id: "map", label: "Map View", icon: MapPin },
  { id: "volunteers", label: "Volunteers", icon: Users },
  { id: "locations", label: "Locations & Parking", icon: LifeBuoy },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "setup", label: "Setup & QR", icon: QrCode },
] as const;

export default function JathreDashboard() {
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);

  const { data: overviewRes, isLoading: overviewLoading, refetch: refetchOverview } = useGetJathreOverviewQuery();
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

  return (
    <div className="min-h-screen bg-emerald-50/40 p-3 sm:p-6 space-y-5">
      {/* Green & White Brand Header */}
      <div className="rounded-2xl bg-gradient-to-r from-emerald-700 to-emerald-600 text-white p-5 shadow-sm print:hidden">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-white/20 text-[11px] font-bold tracking-wide">
                NELAMANGALA KADLEKAI JATHRE
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-950/30 text-[11px] font-medium">
                Temporary Community Initiative
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold mt-1.5 tracking-tight">
              Jathre Sahayaka – Powered by WhatyPie
            </h1>
            <p className="text-xs sm:text-sm text-emerald-100 mt-0.5">
              One WhatsApp message. One place to get help. (Kannada & English)
            </p>
          </div>
          <div className="text-xs bg-white/15 rounded-xl px-3.5 py-2.5 border border-white/20">
            <div className="font-semibold">Non-Official Community Helpdesk</div>
            <div className="text-emerald-100">Emergencies in India: Dial 112</div>
          </div>
        </div>

        {/* Mobile-first Horizontal Tab Bar */}
        <div className="mt-4 flex items-center gap-1.5 overflow-x-auto pb-1">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  active ? "bg-white text-emerald-900 shadow-xs" : "bg-emerald-800/40 text-white hover:bg-emerald-800/60"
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
            overview={overviewRes?.data}
            configData={configRes?.data}
            isLoading={overviewLoading}
            onSelectTicket={handleOpenTicket}
            onSwitchTab={setActiveTab}
          />
        )}
        {activeTab === "incidents" && (
          <JathreIncidentsTab
            selectedTicketId={selectedTicketId}
            onSelectTicket={setSelectedTicketId}
          />
        )}
        {activeTab === "map" && <JathreMapTab onSelectTicket={handleOpenTicket} />}
        {activeTab === "volunteers" && <JathreVolunteersTab />}
        {activeTab === "locations" && <JathreLocationsTab />}
        {activeTab === "analytics" && <JathreAnalyticsTab />}
        {activeTab === "setup" && <JathreSetupQrTab />}
      </div>
    </div>
  );
}
