/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useState } from "react";
import { CheckCircle2, MapPin, Plus, Trash2, X, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import {
  useDeleteJathreLocationMutation,
  useGetJathreLocationsQuery,
  useSaveJathreLocationMutation,
} from "@/src/redux/api/jathreApi";
import { JATHRE_LOCATION_CATEGORIES } from "./JathreConstants";

export default function JathreLocationsTab() {
  const [catFilter, setCatFilter] = useState("");
  const { data, isLoading } = useGetJathreLocationsQuery(catFilter ? { category: catFilter } : {});
  const [saveLocation, { isLoading: saving }] = useSaveJathreLocationMutation();
  const [deleteLocation] = useDeleteJathreLocationMutation();

  const locations = data?.data || [];
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState({
    name: "",
    name_kn: "",
    category: "helpdesk",
    description: "",
    description_kn: "",
    landmark: "",
    latitude: "",
    longitude: "",
    verified: false,
  });

  const openModal = (loc?: any) => {
    setEditing(loc || null);
    setForm({
      name: loc?.name || "",
      name_kn: loc?.name_kn || "",
      category: loc?.category || "helpdesk",
      description: loc?.description || "",
      description_kn: loc?.description_kn || "",
      landmark: loc?.landmark || "",
      latitude: loc?.latitude ?? "",
      longitude: loc?.longitude ?? "",
      verified: Boolean(loc?.verified),
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveLocation({
        ...(editing ? { id: editing._id } : {}),
        ...form,
        latitude: form.latitude === "" ? null : Number(form.latitude),
        longitude: form.longitude === "" ? null : Number(form.longitude),
      }).unwrap();
      toast.success("Location record saved");
      setModalOpen(false);
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to save location");
    }
  };

  const handleToggleVerified = async (loc: any) => {
    try {
      await saveLocation({
        id: loc._id,
        name: loc.name,
        name_kn: loc.name_kn,
        category: loc.category,
        description: loc.description,
        description_kn: loc.description_kn,
        landmark: loc.landmark,
        latitude: loc.latitude,
        longitude: loc.longitude,
        verified: !loc.verified,
      }).unwrap();
      toast.success(!loc.verified ? "Marked Verified (Visible to Visitors)" : "Marked Unverified (Hidden from Bot)");
    } catch {
      toast.error("Failed to toggle verified flag");
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Facility & Parking Categories</option>
            {JATHRE_LOCATION_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
          <span className="text-xs text-slate-500">
            Chatbot displays ONLY records with <strong>verified = true</strong>. Unverified queries route to human volunteers.
          </span>
        </div>
        <button
          type="button"
          onClick={() => openModal()}
          className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1.5"
        >
          <Plus size={14} /> Add Verified Location
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {isLoading ? (
          <div className="col-span-full p-8 text-center text-sm text-slate-500">Loading locations...</div>
        ) : locations.length === 0 ? (
          <div className="col-span-full p-8 text-center text-sm text-slate-500 bg-white rounded-xl border border-emerald-200">
            No locations configured yet. Add organizer-verified facilities and parking areas here.
          </div>
        ) : (
          locations.map((loc: any) => (
            <div key={loc._id} className="rounded-xl border border-emerald-200 bg-white p-4 space-y-2.5 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                    {loc.category}
                  </span>
                  <h4 className="text-sm font-bold text-slate-900 mt-1.5">{loc.name}</h4>
                  {loc.name_kn && <p className="text-xs text-slate-600">{loc.name_kn}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleVerified(loc)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 border shrink-0 ${
                    loc.verified
                      ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                      : "bg-amber-50 text-amber-800 border-amber-200"
                  }`}
                >
                  {loc.verified ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                  {loc.verified ? "Verified" : "Unverified"}
                </button>
              </div>
              {loc.landmark && (
                <p className="text-xs text-slate-700 flex items-center gap-1">
                  <MapPin size={13} className="text-emerald-600 shrink-0" /> {loc.landmark}
                </p>
              )}
              {loc.description && <p className="text-xs text-slate-600">{loc.description}</p>}
              {loc.latitude !== null && loc.longitude !== null && (
                <p className="text-[11px] font-mono text-slate-500">
                  GPS: {loc.latitude}, {loc.longitude}
                </p>
              )}
              <div className="flex items-center justify-between pt-2 border-t border-emerald-100 text-xs">
                <button type="button" onClick={() => openModal(loc)} className="text-emerald-700 font-semibold hover:underline">
                  Edit
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteLocation(loc._id);
                    toast.success("Location removed");
                  }}
                  className="text-red-600 hover:underline inline-flex items-center gap-1"
                >
                  <Trash2 size={12} /> Remove
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={handleSave} className="bg-white rounded-t-2xl sm:rounded-2xl border border-emerald-200 shadow-xl w-full max-w-lg p-4 sm:p-5 space-y-3 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-emerald-950">{editing ? "Edit Location" : "Add Location"}</h3>
              <button type="button" onClick={() => setModalOpen(false)}><X size={18} /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                placeholder="Location Name (English)"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <input
                placeholder="Location Name (Kannada)"
                value={form.name_kn}
                onChange={(e) => setForm((f) => ({ ...f, name_kn: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
            </div>
            <select
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
            >
              {JATHRE_LOCATION_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <input
              placeholder="Landmark"
              value={form.landmark}
              onChange={(e) => setForm((f) => ({ ...f, landmark: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <div className="grid grid-cols-2 gap-3">
              <input
                type="number"
                step="any"
                placeholder="Latitude (e.g. 13.0998)"
                value={form.latitude}
                onChange={(e) => setForm((f) => ({ ...f, latitude: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <input
                type="number"
                step="any"
                placeholder="Longitude (e.g. 77.3924)"
                value={form.longitude}
                onChange={(e) => setForm((f) => ({ ...f, longitude: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
            </div>
            <textarea
              rows={2}
              placeholder="Description (English)"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <textarea
              rows={2}
              placeholder="Description (Kannada)"
              value={form.description_kn}
              onChange={(e) => setForm((f) => ({ ...f, description_kn: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-900">
              <input
                type="checkbox"
                checked={form.verified}
                onChange={(e) => setForm((f) => ({ ...f, verified: e.target.checked }))}
              />
              Organizer Verified (publish to WhatsApp chatbot)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 text-xs border rounded-lg">Cancel</button>
              <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700">
                {saving ? "Saving..." : "Save Location"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
