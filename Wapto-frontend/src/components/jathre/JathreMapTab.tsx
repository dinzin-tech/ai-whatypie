/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useGetJathreMapPointsQuery } from "@/src/redux/api/jathreApi";
import { JATHRE_CATEGORIES, JATHRE_PRIORITIES } from "./JathreConstants";

const JathreMapCanvas = dynamic(() => import("./JathreMapCanvas"), {
  ssr: false,
  loading: () => <div className="h-[460px] flex items-center justify-center border border-emerald-200 rounded-xl bg-white text-sm text-slate-500">Loading interactive map...</div>,
});

export default function JathreMapTab({ onSelectTicket }: { onSelectTicket: (id: string) => void }) {
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState("");

  const { data } = useGetJathreMapPointsQuery({
    ...(category ? { category } : {}),
    ...(priority ? { priority } : {}),
  });

  const incidents = data?.data?.incidents || [];
  const verifiedLocations = data?.data?.verified_locations || [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-emerald-900">
          <ShieldCheck size={16} className="text-emerald-600 shrink-0" />
          <span>
            Privacy guard active: Missing-person incidents and sensitive visitor details are excluded from map pins.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Public Categories</option>
            {JATHRE_CATEGORIES.filter((c) => c !== "MISSING_PERSON").map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Priorities</option>
            {JATHRE_PRIORITIES.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>

      <JathreMapCanvas incidents={incidents} verifiedLocations={verifiedLocations} onSelectTicket={onSelectTicket} />

      <div className="flex flex-wrap gap-4 text-xs text-slate-600 px-1">
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-red-500 inline-block" /> High / Critical Incident Cluster</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-emerald-500 inline-block" /> Standard Incident Cluster</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-blue-500 inline-block" /> Verified Facility / Helpdesk</span>
        <span className="ml-auto font-medium text-slate-700">{incidents.length} geocoded incidents • {verifiedLocations.length} verified facilities</span>
      </div>
    </div>
  );
}
