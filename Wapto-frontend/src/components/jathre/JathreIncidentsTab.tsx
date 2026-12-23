/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useState } from "react";
import { Camera, ExternalLink, Kanban, List, MapPin, Plus, Search, Lock, Send, X } from "lucide-react";
import { toast } from "sonner";
import { resolveUploadsUrl } from "@/src/lib/storage-url";
import {
  useCreateJathreIncidentMutation,
  useGetJathreIncidentDetailQuery,
  useGetJathreIncidentsQuery,
  useGetJathreVolunteersQuery,
  useUpdateJathreIncidentMutation,
} from "@/src/redux/api/jathreApi";
import {
  DEPARTMENT_BADGE_MAP,
  JATHRE_CATEGORIES,
  JATHRE_DEPARTMENTS,
  JATHRE_PRIORITIES,
  JATHRE_STATUSES,
  PRIORITY_BADGE_MAP,
  STATUS_BADGE_MAP,
} from "./JathreConstants";

interface IncidentsTabProps {
  departmentScope?: "POLICE" | "BBMP" | null;
  selectedTicketId: string | null;
  onSelectTicket: (id: string | null) => void;
}

function resolveIncidentPhotoUrl(photoUrl?: string | null): string | null {
  if (!photoUrl) return null;
  const clean = String(photoUrl).trim();
  if (!clean) return null;
  if (clean.startsWith("http://") || clean.startsWith("https://")) return clean;
  if (clean.startsWith("/uploads/") || clean.startsWith("uploads/")) {
    return resolveUploadsUrl(clean.startsWith("/") ? clean : `/${clean}`);
  }
  if (clean.startsWith("wa_media:")) {
    const mediaId = clean.replace("wa_media:", "").trim();
    return mediaId ? `/api/jathre/media/${encodeURIComponent(mediaId)}` : null;
  }
  return null;
}

export default function JathreIncidentsTab({ departmentScope = null, selectedTicketId, onSelectTicket }: IncidentsTabProps) {
  const [viewMode, setViewMode] = useState<"table" | "kanban">("table");
  const [filters, setFilters] = useState({
    department: "",
    category: "",
    priority: "",
    status: "",
    search: "",
    start_date: "",
    end_date: "",
  });
  const [showCreateModal, setShowCreateModal] = useState(false);

  const effectiveFilters = {
    ...filters,
    ...(departmentScope ? { department: departmentScope } : {}),
  };
  const queryParams = Object.fromEntries(Object.entries(effectiveFilters).filter(([, v]) => Boolean(v)));
  const { data: incidentsRes, isLoading } = useGetJathreIncidentsQuery(queryParams);
  const { data: volunteersRes } = useGetJathreVolunteersQuery({});
  const { data: detailRes, isFetching: detailLoading } = useGetJathreIncidentDetailQuery(selectedTicketId || "", {
    skip: !selectedTicketId,
  });

  const [createIncident, { isLoading: creating }] = useCreateJathreIncidentMutation();
  const [updateIncident, { isLoading: updating }] = useUpdateJathreIncidentMutation();

  const incidents = incidentsRes?.data || [];
  const volunteers = volunteersRes?.data || [];

  const [newForm, setNewForm] = useState({
    whatsapp_number: "",
    visitor_name: "",
    language: "en",
    category: departmentScope === "POLICE" ? "POLICE_ISSUE" : "SANITATION",
    description: "",
    location_text: "",
    is_immediate_danger: false,
  });

  const [editState, setEditState] = useState({
    status: "",
    priority: "",
    department: "",
    assigned_volunteer_id: "",
    internal_note: "",
    resolution_notes: "",
    public_resolution_message: "",
    notify_visitor: false,
  });

  const detailIncident = detailRes?.data?.incident;
  const detailLogs = detailRes?.data?.logs || [];

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await createIncident(newForm).unwrap();
      toast.success(`Ticket ${res?.data?.ticket_id || ""} created`);
      setShowCreateModal(false);
      setNewForm({
        whatsapp_number: "",
        visitor_name: "",
        language: "en",
        category: departmentScope === "POLICE" ? "POLICE_ISSUE" : "SANITATION",
        description: "",
        location_text: "",
        is_immediate_danger: false,
      });
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to create ticket");
    }
  };

  const handleSaveUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailIncident) return;
    try {
      const payload: { id: string; [key: string]: any } = { id: detailIncident._id };
      if (editState.status) payload.status = editState.status;
      if (editState.priority) payload.priority = editState.priority;
      if (editState.department) payload.department = editState.department;
      if (editState.assigned_volunteer_id) payload.assigned_volunteer_id = editState.assigned_volunteer_id;
      if (editState.internal_note.trim()) payload.internal_note = editState.internal_note.trim();
      if (editState.resolution_notes.trim()) payload.resolution_notes = editState.resolution_notes.trim();
      if (editState.public_resolution_message.trim()) payload.public_resolution_message = editState.public_resolution_message.trim();
      payload.notify_visitor = editState.notify_visitor;

      await updateIncident(payload).unwrap();
      toast.success("Incident updated and audit log recorded");
      setEditState({
        status: "",
        priority: "",
        department: "",
        assigned_volunteer_id: "",
        internal_note: "",
        resolution_notes: "",
        public_resolution_message: "",
        notify_visitor: false,
      });
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to update incident");
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-200 bg-white p-3 sm:p-4 shadow-xs space-y-2.5 sm:space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={filters.search}
              onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
              placeholder="Search Ticket ID (JSH-...), location, or keyword..."
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-emerald-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
            />
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2">
            <div className="inline-flex rounded-lg border border-emerald-200 p-0.5 bg-emerald-50/40">
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1 ${viewMode === "table" ? "bg-emerald-600 text-white" : "text-slate-700"}`}
              >
                <List size={14} /> Cards / List
              </button>
              <button
                type="button"
                onClick={() => setViewMode("kanban")}
                className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1 ${viewMode === "kanban" ? "bg-emerald-600 text-white" : "text-slate-700"}`}
              >
                <Kanban size={14} /> Kanban
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1 shrink-0"
            >
              <Plus size={14} /> Log Incident
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {!departmentScope && (
            <select
              value={filters.department}
              onChange={(e) => setFilters((f) => ({ ...f, department: e.target.value }))}
              className="w-full min-w-0 px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white font-semibold text-emerald-900"
            >
              <option value="">All Departments</option>
              {JATHRE_DEPARTMENTS.map((d) => (
                <option key={d} value={d}>{d === "BBMP" ? "Nagarasabha / BBMP" : d}</option>
              ))}
            </select>
          )}

          <select
            value={filters.category}
            onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}
            className="w-full min-w-0 px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Categories</option>
            {JATHRE_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <select
            value={filters.priority}
            onChange={(e) => setFilters((f) => ({ ...f, priority: e.target.value }))}
            className="w-full min-w-0 px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Priorities</option>
            {JATHRE_PRIORITIES.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          <select
            value={filters.status}
            onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}
            className="w-full min-w-0 px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Statuses</option>
            {JATHRE_STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <input
            type="date"
            value={filters.start_date}
            onChange={(e) => setFilters((f) => ({ ...f, start_date: e.target.value }))}
            className="w-full min-w-0 px-2 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          />
          <input
            type="date"
            value={filters.end_date}
            onChange={(e) => setFilters((f) => ({ ...f, end_date: e.target.value }))}
            className="w-full min-w-0 px-2 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          />
        </div>
      </div>

      {viewMode === "table" ? (
        <div className="rounded-xl border border-emerald-200 bg-white shadow-xs overflow-hidden">
          {/* Mobile Card View */}
          <div className="md:hidden divide-y divide-emerald-100">
            {isLoading ? (
              <div className="p-6 text-center text-xs text-slate-500">Loading incidents...</div>
            ) : incidents.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">No matching incidents found.</div>
            ) : (
              incidents.map((inc: any) => {
                const thumbUrl = resolveIncidentPhotoUrl(inc.photo_url);
                return (
                  <div
                    key={inc._id}
                    onClick={() => onSelectTicket(inc._id)}
                    className="p-3.5 hover:bg-emerald-50/40 active:bg-emerald-50 cursor-pointer space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {inc.is_restricted && <Lock size={12} className="text-red-600" />}
                        <span className="font-mono font-bold text-xs text-emerald-950">{inc.ticket_id}</span>
                        <span className={`px-1.5 py-0.5 rounded-full border text-[10px] font-bold ${DEPARTMENT_BADGE_MAP[inc.department || "GENERAL"] || ""}`}>
                          {inc.department || "GENERAL"}
                        </span>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold shrink-0 ${PRIORITY_BADGE_MAP[inc.priority] || ""}`}>
                        {inc.priority}
                      </span>
                    </div>

                    <div className="flex items-start gap-2.5">
                      {thumbUrl && (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={thumbUrl}
                          alt={inc.ticket_id}
                          className="w-12 h-12 rounded-lg object-cover border border-emerald-200 shrink-0 bg-slate-50"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-xs font-bold text-slate-800">{inc.category}</div>
                        <p className="text-xs text-slate-600 line-clamp-2">{inc.description}</p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-slate-500">
                      <span className={`px-2 py-0.5 rounded-full border font-semibold ${STATUS_BADGE_MAP[inc.status] || ""}`}>
                        {inc.status}
                      </span>
                      <span className="truncate max-w-[180px]">{inc.location_text || "No location"}</span>
                      <span>{inc.assigned_volunteer?.name || inc.assigned_team}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[820px]">
              <thead>
                <tr className="bg-emerald-50/70 border-b border-emerald-100 text-[11px] font-bold uppercase text-emerald-900">
                  <th className="py-3 px-4">Ticket ID</th>
                  <th className="py-3 px-4">Dept</th>
                  <th className="py-3 px-4">Category / Photo</th>
                  <th className="py-3 px-4">Priority</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4">Team / Volunteer</th>
                  <th className="py-3 px-4">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-100 text-xs">
                {isLoading ? (
                  <tr><td colSpan={8} className="p-6 text-center text-slate-500">Loading incidents...</td></tr>
                ) : incidents.length === 0 ? (
                  <tr><td colSpan={8} className="p-6 text-center text-slate-500">No matching incidents found.</td></tr>
                ) : (
                  incidents.map((inc: any) => {
                    const thumbUrl = resolveIncidentPhotoUrl(inc.photo_url);
                    return (
                      <tr
                        key={inc._id}
                        onClick={() => onSelectTicket(inc._id)}
                        className="hover:bg-emerald-50/40 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 font-mono font-bold text-emerald-900">
                          <div className="flex items-center gap-1.5">
                            {inc.is_restricted && <Lock size={12} className="text-red-600" />}
                            {inc.ticket_id}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${DEPARTMENT_BADGE_MAP[inc.department || "GENERAL"] || ""}`}>
                            {inc.department || "GENERAL"}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-800">
                          <div className="flex items-center gap-2">
                            {thumbUrl ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={thumbUrl}
                                alt={inc.ticket_id}
                                className="w-8 h-8 rounded object-cover border border-emerald-200 shrink-0 bg-slate-50"
                              />
                            ) : inc.photo_url ? (
                              <Camera size={12} className="text-emerald-600 shrink-0" />
                            ) : null}
                            <span>{inc.category}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`px-2 py-0.5 rounded-full border font-semibold ${PRIORITY_BADGE_MAP[inc.priority] || ""}`}>
                            {inc.priority}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`px-2 py-0.5 rounded-full border font-semibold ${STATUS_BADGE_MAP[inc.status] || ""}`}>
                            {inc.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-700 max-w-[200px] truncate">{inc.location_text || "—"}</td>
                        <td className="py-3 px-4 text-slate-700">
                          <div>{inc.assigned_team}</div>
                          {inc.assigned_volunteer?.name && (
                            <div className="text-[11px] text-emerald-700 font-medium">{inc.assigned_volunteer.name}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-500">
                          {new Date(inc.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="flex md:grid md:grid-cols-3 xl:grid-cols-5 gap-3 overflow-x-auto snap-x snap-mandatory pb-2">
          {["NEW", "ASSIGNED", "IN_PROGRESS", "ESCALATED", "RESOLVED"].map((colStatus) => {
            const colItems = incidents.filter((i: any) => i.status === colStatus);
            return (
              <div key={colStatus} className="min-w-[80vw] sm:min-w-[270px] md:min-w-0 snap-start rounded-xl border border-emerald-200 bg-white flex flex-col min-h-[280px] md:min-h-[320px]">
                <div className="px-3 py-2.5 border-b border-emerald-100 bg-emerald-50/70 flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-950">{colStatus}</span>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-white text-emerald-800 border border-emerald-200">
                    {colItems.length}
                  </span>
                </div>
                <div className="p-2.5 space-y-2.5 flex-1">
                  {colItems.map((inc: any) => (
                    <div
                      key={inc._id}
                      onClick={() => onSelectTicket(inc._id)}
                      className="rounded-lg border border-emerald-100 bg-emerald-50/20 hover:bg-emerald-50 p-3 cursor-pointer space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-mono font-bold text-emerald-900">{inc.ticket_id}</span>
                        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${PRIORITY_BADGE_MAP[inc.priority] || ""}`}>
                          {inc.priority}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${DEPARTMENT_BADGE_MAP[inc.department || "GENERAL"] || ""}`}>
                          {inc.department || "GENERAL"}
                        </span>
                        <span className="text-xs font-semibold text-slate-800 truncate">{inc.category}</span>
                      </div>
                      <p className="text-xs text-slate-600 line-clamp-2">{inc.description}</p>
                      <p className="text-[11px] text-slate-500 truncate">{inc.location_text || "No location"}</p>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selectedTicketId && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-6">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl border border-emerald-200 shadow-xl w-full max-w-3xl max-h-[92dvh] sm:max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 z-10 bg-emerald-700 text-white px-4 sm:px-5 py-3.5 sm:py-4 flex items-center justify-between rounded-t-2xl">
              <div>
                <h3 className="text-base font-bold font-mono">{detailIncident?.ticket_id || "Loading Ticket..."}</h3>
                <p className="text-xs text-emerald-100">
                  {detailIncident?.department || "GENERAL"} • {detailIncident?.category} • {detailIncident?.assigned_team}
                </p>
              </div>
              <button type="button" onClick={() => onSelectTicket(null)} className="p-1.5 hover:bg-emerald-600 rounded-lg">
                <X size={18} />
              </button>
            </div>

            {detailLoading || !detailIncident ? (
              <div className="p-8 text-center text-sm text-slate-500">Loading ticket details...</div>
            ) : (
              <div className="p-5 space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-emerald-50/40 p-4 rounded-xl border border-emerald-100">
                  <div><span className="font-semibold text-slate-500">Visitor WhatsApp:</span> <span className="font-mono text-slate-900">{detailIncident.whatsapp_number}</span></div>
                  <div><span className="font-semibold text-slate-500">Department:</span> <span className={`px-2 py-0.5 rounded border font-bold ${DEPARTMENT_BADGE_MAP[detailIncident.department || "GENERAL"] || ""}`}>{detailIncident.department || "GENERAL"}</span></div>
                  <div><span className="font-semibold text-slate-500">Priority:</span> <span className={`px-2 py-0.5 rounded border font-semibold ${PRIORITY_BADGE_MAP[detailIncident.priority] || ""}`}>{detailIncident.priority}</span></div>
                  <div><span className="font-semibold text-slate-500">Status:</span> <span className={`px-2 py-0.5 rounded border font-semibold ${STATUS_BADGE_MAP[detailIncident.status] || ""}`}>{detailIncident.status}</span></div>
                  <div className="sm:col-span-2">
                    <span className="font-semibold text-slate-500">Location:</span>{" "}
                    <span className="text-slate-900">{detailIncident.location_text || "—"}</span>
                    {typeof detailIncident.latitude === "number" && typeof detailIncident.longitude === "number" && (
                      <a
                        href={`https://maps.google.com/?q=${detailIncident.latitude},${detailIncident.longitude}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-2 inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                      >
                        <MapPin size={12} /> {detailIncident.latitude.toFixed(5)}, {detailIncident.longitude.toFixed(5)} <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                  <div className="sm:col-span-2"><span className="font-semibold text-slate-500">Description:</span> <p className="mt-1 text-slate-900 text-sm">{detailIncident.description}</p></div>
                  {detailIncident.photo_url && (() => {
                    const resolvedPhoto = resolveIncidentPhotoUrl(detailIncident.photo_url);
                    return (
                      <div className="sm:col-span-2 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-500">Attached Photo:</span>
                          {resolvedPhoto && (
                            <a
                              href={resolvedPhoto}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                            >
                              Open Full Image <ExternalLink size={12} />
                            </a>
                          )}
                        </div>
                        {resolvedPhoto ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={resolvedPhoto}
                            alt={`Incident ${detailIncident.ticket_id}`}
                            className="w-full max-h-72 rounded-xl border border-emerald-200 object-contain bg-white"
                          />
                        ) : (
                          <span className="text-emerald-700 font-mono break-all">{detailIncident.photo_url}</span>
                        )}
                      </div>
                    );
                  })()}
                </div>

                <form onSubmit={handleSaveUpdate} className="space-y-3 border border-emerald-200 rounded-xl p-4">
                  <h4 className="text-sm font-bold text-slate-900">Update Assignment, Department, Status & Notes</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Status</label>
                      <select
                        value={editState.status || detailIncident.status}
                        onChange={(e) => setEditState((s) => ({ ...s, status: e.target.value }))}
                        className="w-full px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
                      >
                        {JATHRE_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Priority</label>
                      <select
                        value={editState.priority || detailIncident.priority}
                        onChange={(e) => setEditState((s) => ({ ...s, priority: e.target.value }))}
                        className="w-full px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
                      >
                        {JATHRE_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                    </div>
                    {!departmentScope && (
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Department</label>
                        <select
                          value={editState.department || detailIncident.department || "GENERAL"}
                          onChange={(e) => setEditState((s) => ({ ...s, department: e.target.value }))}
                          className="w-full px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
                        >
                          {JATHRE_DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Assign Volunteer</label>
                      <select
                        value={editState.assigned_volunteer_id || detailIncident.assigned_volunteer?._id || ""}
                        onChange={(e) => setEditState((s) => ({ ...s, assigned_volunteer_id: e.target.value }))}
                        className="w-full px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
                      >
                        <option value="">-- Keep Current --</option>
                        {volunteers.filter((v: any) => v.active).map((v: any) => (
                          <option key={v._id} value={v._id}>
                            {v.name} ({v.team} - {v.availability})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Internal Note (Team Only)</label>
                      <textarea
                        rows={2}
                        value={editState.internal_note}
                        onChange={(e) => setEditState((s) => ({ ...s, internal_note: e.target.value }))}
                        placeholder="Add internal coordination note..."
                        className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Public Resolution Message (Shown to Visitor)</label>
                      <textarea
                        rows={2}
                        value={editState.public_resolution_message}
                        onChange={(e) => setEditState((s) => ({ ...s, public_resolution_message: e.target.value }))}
                        placeholder="Public update shown when visitor checks ticket status..."
                        className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Resolution Notes</label>
                    <input
                      type="text"
                      value={editState.resolution_notes}
                      onChange={(e) => setEditState((s) => ({ ...s, resolution_notes: e.target.value }))}
                      placeholder={detailIncident.resolution_notes || "Summary of resolution actions taken"}
                      className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editState.notify_visitor}
                        onChange={(e) => setEditState((s) => ({ ...s, notify_visitor: e.target.checked }))}
                        className="rounded border-emerald-300 text-emerald-600"
                      />
                      Send WhatsApp update to visitor (when WABA connected)
                    </label>
                    <button
                      type="submit"
                      disabled={updating}
                      className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Send size={13} /> {updating ? "Saving..." : "Save Update"}
                    </button>
                  </div>
                </form>

                <div>
                  <h4 className="text-sm font-bold text-slate-900 mb-2">Audit Trail (jathre_incident_logs)</h4>
                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {detailLogs.map((log: any) => (
                      <div key={log._id} className="text-xs border border-emerald-100 rounded-lg p-2.5 bg-slate-50 flex justify-between gap-3">
                        <div>
                          <span className="font-bold text-emerald-900">{log.action}</span>
                          {log.previous_status || log.new_status ? (
                            <span className="ml-2 text-slate-600">({log.previous_status || "—"} → {log.new_status || "—"})</span>
                          ) : null}
                          <p className="text-slate-700 mt-0.5">{log.notes}</p>
                          <p className="text-[11px] text-slate-400">By: {log.performed_by}</p>
                        </div>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {new Date(log.timestamp).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={handleCreate} className="bg-white rounded-t-2xl sm:rounded-2xl border border-emerald-200 shadow-xl w-full max-w-lg max-h-[92dvh] overflow-y-auto p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-emerald-950">Log Incident Manually</h3>
              <button type="button" onClick={() => setShowCreateModal(false)}><X size={18} /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                placeholder="Visitor Phone (e.g. 919876543210)"
                value={newForm.whatsapp_number}
                onChange={(e) => setNewForm((f) => ({ ...f, whatsapp_number: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <input
                placeholder="Visitor Name (Optional)"
                value={newForm.visitor_name}
                onChange={(e) => setNewForm((f) => ({ ...f, visitor_name: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <select
                value={newForm.category}
                onChange={(e) => setNewForm((f) => ({ ...f, category: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
              >
                {JATHRE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select
                value={newForm.language}
                onChange={(e) => setNewForm((f) => ({ ...f, language: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
              >
                <option value="en">English</option>
                <option value="kn">Kannada</option>
              </select>
            </div>
            <input
              placeholder="Location / Landmark"
              value={newForm.location_text}
              onChange={(e) => setNewForm((f) => ({ ...f, location_text: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <textarea
              required
              rows={3}
              placeholder="Incident description..."
              value={newForm.description}
              onChange={(e) => setNewForm((f) => ({ ...f, description: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <label className="inline-flex items-center gap-2 text-xs text-red-700 font-medium">
              <input
                type="checkbox"
                checked={newForm.is_immediate_danger}
                onChange={(e) => setNewForm((f) => ({ ...f, is_immediate_danger: e.target.checked }))}
              />
              Immediate danger (Routes to Police / Emergency Escalation)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreateModal(false)} className="px-4 py-2 text-xs border rounded-lg">Cancel</button>
              <button type="submit" disabled={creating} className="px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700">
                {creating ? "Creating..." : "Create Ticket"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
