/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import dynamic from "next/dynamic";
import { useGetJathreAnalyticsQuery } from "@/src/redux/api/jathreApi";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

export default function JathreAnalyticsTab({ departmentScope = null }: { departmentScope?: "POLICE" | "BBMP" | null }) {
  const { data, isLoading } = useGetJathreAnalyticsQuery(departmentScope ? { department: departmentScope } : {});
  const a = data?.data;

  if (isLoading) {
    return <div className="p-8 text-center text-sm text-slate-500">Loading real-time analytics...</div>;
  }

  const byCategory = a?.reports_by_category || [];
  const byHour = a?.reports_by_hour || [];
  const byLocation = a?.reports_by_location || [];
  const pvr = a?.pending_vs_resolved || { pending: 0, resolved: 0 };
  const workload = a?.volunteer_workload || [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-emerald-200 bg-white p-4">
          <div className="text-xs text-slate-500">Average Resolution Time</div>
          <div className="text-2xl font-bold text-emerald-900 mt-1">
            {a?.avg_resolution_minutes ?? 0} mins
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            Based on {a?.resolved_sample_size ?? 0} resolved incidents
          </div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-white p-4">
          <div className="text-xs text-slate-500">Pending Incidents</div>
          <div className="text-2xl font-bold text-amber-700 mt-1">{pvr.pending ?? 0}</div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-white p-4">
          <div className="text-xs text-slate-500">Resolved / Closed Incidents</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{pvr.resolved ?? 0}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="rounded-xl border border-emerald-200 bg-white p-3.5 sm:p-4 overflow-hidden">
          <h4 className="text-sm font-bold text-slate-900 mb-3">Reports by Category</h4>
          {byCategory.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-xs text-slate-400">No incident data yet</div>
          ) : (
            <Chart
              type="bar"
              height={260}
              options={{
                chart: { toolbar: { show: false } },
                colors: ["#059669"],
                xaxis: { categories: byCategory.map((c: any) => c.category) },
              }}
              series={[{ name: "Incidents", data: byCategory.map((c: any) => c.count) }]}
            />
          )}
        </div>

        <div className="rounded-xl border border-emerald-200 bg-white p-3.5 sm:p-4 overflow-hidden">
          <h4 className="text-sm font-bold text-slate-900 mb-3">Reports by Hour (IST)</h4>
          {byHour.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-xs text-slate-400">No hourly data yet</div>
          ) : (
            <Chart
              type="area"
              height={260}
              options={{
                chart: { toolbar: { show: false } },
                colors: ["#10b981"],
                xaxis: { categories: byHour.map((h: any) => h.hour) },
              }}
              series={[{ name: "Reports", data: byHour.map((h: any) => h.count) }]}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="rounded-xl border border-emerald-200 bg-white p-3.5 sm:p-4 overflow-hidden">
          <h4 className="text-sm font-bold text-slate-900 mb-3">Pending vs Resolved</h4>
          <Chart
            type="donut"
            height={240}
            options={{
              labels: ["Pending", "Resolved"],
              colors: ["#f59e0b", "#059669"],
            }}
            series={[pvr.pending || 0, pvr.resolved || 0]}
          />
        </div>

        <div className="rounded-xl border border-emerald-200 bg-white p-3.5 sm:p-4 overflow-hidden">
          <h4 className="text-sm font-bold text-slate-900 mb-3">Top Incident Locations</h4>
          {byLocation.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">No location data recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {byLocation.map((l: any) => (
                <div key={l.location} className="flex items-center justify-between text-xs border-b border-emerald-50 pb-1.5">
                  <span className="text-slate-700 truncate pr-2">{l.location}</span>
                  <span className="font-bold text-emerald-800">{l.count}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-emerald-200 bg-white p-4">
        <h4 className="text-sm font-bold text-slate-900 mb-3">Volunteer Workload</h4>
        {workload.length === 0 ? (
          <p className="text-xs text-slate-400">No volunteers configured yet.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {workload.map((v: any) => (
              <div key={v._id} className="border border-emerald-100 rounded-lg p-3 flex items-center justify-between text-xs">
                <div>
                  <div className="font-bold text-slate-900">{v.name}</div>
                  <div className="text-slate-500">{v.team} • {v.availability}</div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 font-bold">
                  {v.assigned_ticket_count}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
