/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { CheckCircle2, MapPinPlus, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import {
  useDeleteJathreLocationMutation,
  useGetJathreMapPointsQuery,
  useSaveJathreLocationMutation,
} from "@/src/redux/api/jathreApi";
import { JATHRE_CATEGORIES, JATHRE_LOCATION_CATEGORIES, JATHRE_PRIORITIES } from "./JathreConstants";

const JathreMapCanvas = dynamic(() => import("./JathreMapCanvas"), {
  ssr: false,
  loading: () => <div className="h-[480px] flex items-center justify-center border border-emerald-200 rounded-xl bg-white text-sm text-slate-500">Loading interactive map...</div>,
});

const QUICK_FACILITY_BUTTONS = [
  { key: "toilets", label: "Toilet Point" },
  { key: "drinking_water", label: "Drinking Water" },
  { key: "parking", label: "Parking Point" },
  { key: "entry_point", label: "Entry Point" },
  { key: "exit_point", label: "Exit Point" },
  { key: "helpdesk", label: "Help Desk" },
  { key: "police_assistance", label: "Police Point" },
  { key: "medical_help", label: "Medical Point" },
  { key: "lost_found_counter", label: "Lost & Found" },
];

export default function JathreMapTab({
  departmentScope = null,
  onSelectTicket,
}: {
  departmentScope?: "POLICE" | "BBMP" | null;
  onSelectTicket: (id: string) => void;
}) {
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState("");
  const [isPlacingPin, setIsPlacingPin] = useState(false);
  const [selectedPresetCat, setSelectedPresetCat] = useState("toilets");
  const [draftCoords, setDraftCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingLoc, setEditingLoc] = useState<any>(null);

  const [saveLocation, { isLoading: saving }] = useSaveJathreLocationMutation();
  const [deleteLocation] = useDeleteJathreLocationMutation();

  const [locForm, setLocForm] = useState({
    name: "",
    name_kn: "",
    category: "toilets",
    description: "",
    description_kn: "",
    landmark: "",
    latitude: "",
    longitude: "",
    verified: true,
  });

  const isAdminEditor = !departmentScope;

  const { data } = useGetJathreMapPointsQuery({
    ...(departmentScope ? { department: departmentScope } : {}),
    ...(category ? { category } : {}),
    ...(priority ? { priority } : {}),
    ...(isAdminEditor ? { include_unverified: "true" } : {}),
  });

  const incidents = data?.data?.incidents || [];
  const facilityLocations = data?.data?.verified_locations || [];

  const handleMapClick = (lat: number, lng: number) => {
    setDraftCoords({ lat, lng });
    setEditingLoc(null);
    const presetLabel = QUICK_FACILITY_BUTTONS.find((b) => b.key === selectedPresetCat)?.label || "Facility";
    setLocForm({
      name: "",
      name_kn: "",
      category: selectedPresetCat,
      description: "",
      description_kn: "",
      landmark: "",
      latitude: String(lat),
      longitude: String(lng),
      verified: true,
    });
    toast.info(`Coordinates captured for ${presetLabel}: ${lat}, ${lng}`);
    setModalOpen(true);
    setIsPlacingPin(false);
  };

  const handleEditLocation = (loc: any) => {
    setEditingLoc(loc);
    setDraftCoords(
      typeof loc.latitude === "number" && typeof loc.longitude === "number"
        ? { lat: loc.latitude, lng: loc.longitude }
        : null
    );
    setLocForm({
      name: loc.name || "",
      name_kn: loc.name_kn || "",
      category: loc.category || "helpdesk",
      description: loc.description || "",
      description_kn: loc.description_kn || "",
      landmark: loc.landmark || "",
      latitude: loc.latitude !== null && loc.latitude !== undefined ? String(loc.latitude) : "",
      longitude: loc.longitude !== null && loc.longitude !== undefined ? String(loc.longitude) : "",
      verified: Boolean(loc.verified),
    });
    setModalOpen(true);
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveLocation({
        ...(editingLoc ? { id: editingLoc._id } : {}),
        ...locForm,
        latitude: locForm.latitude === "" ? null : Number(locForm.latitude),
        longitude: locForm.longitude === "" ? null : Number(locForm.longitude),
      }).unwrap();
      toast.success(
        locForm.verified
          ? "Map point saved & published to people's WhatsApp queries!"
          : "Map point saved as draft (not yet visible on WhatsApp)"
      );
      setModalOpen(false);
      setDraftCoords(null);
      setEditingLoc(null);
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to save map point");
    }
  };

  return (
    <div className="space-y-4">
      {isAdminEditor && (
        <div className="rounded-xl border border-emerald-300 bg-white p-4 shadow-xs space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-emerald-950 flex items-center gap-1.5">
                <MapPinPlus size={16} className="text-emerald-600" />
                Admin Map Point Editor (Synced Live to Visitor WhatsApp Queries)
              </h3>
              <p className="text-xs text-slate-600">
                Choose a facility type, click <strong>Drop Pin on Map</strong>, then click anywhere on the map (or click an existing blue/amber pin to update). Verified pins appear immediately when visitors ask for Toilet, Water, Parking, Entry/Exit, Help Desk, Police, or Medical directions on WhatsApp.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsPlacingPin((v) => !v)}
              className={`px-4 py-2 rounded-lg text-xs font-semibold shrink-0 transition-colors ${
                isPlacingPin
                  ? "bg-purple-600 text-white hover:bg-purple-700"
                  : "bg-emerald-600 text-white hover:bg-emerald-700"
              }`}
            >
              {isPlacingPin ? "Click Map Now to Drop Pin (Cancel)" : "Drop Pin on Map"}
            </button>
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar sm:flex-wrap">
            {QUICK_FACILITY_BUTTONS.map((btn) => (
              <button
                key={btn.key}
                type="button"
                onClick={() => {
                  setSelectedPresetCat(btn.key);
                  setIsPlacingPin(true);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border whitespace-nowrap shrink-0 transition-colors ${
                  selectedPresetCat === btn.key && isPlacingPin
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-emerald-50/70 text-emerald-900 border-emerald-200 hover:bg-emerald-100"
                }`}
              >
                + {btn.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-emerald-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-emerald-900">
          <ShieldCheck size={16} className="text-emerald-600 shrink-0" />
          <span>
            Privacy guard active: Missing-person incidents and sensitive visitor details are excluded from map pins.
          </span>
        </div>
        <div className="grid grid-cols-1 sm:flex sm:items-center gap-2">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full sm:w-auto px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Public Categories</option>
            {JATHRE_CATEGORIES.filter((c) => c !== "MISSING_PERSON").map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            className="w-full sm:w-auto px-2.5 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All Priorities</option>
            {JATHRE_PRIORITIES.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>

      <JathreMapCanvas
        incidents={incidents}
        verifiedLocations={facilityLocations}
        isPlacingPin={isPlacingPin}
        draftCoords={draftCoords}
        onSelectTicket={onSelectTicket}
        onMapClick={handleMapClick}
        onEditLocation={isAdminEditor ? handleEditLocation : undefined}
      />

      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600 px-1">
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-red-500 inline-block" /> High / Critical Incident</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-emerald-500 inline-block" /> Standard Incident</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-blue-500 inline-block" /> Verified Facility (Live on WhatsApp)</span>
        {isAdminEditor && (
          <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-amber-500 inline-block" /> Unverified Draft Facility</span>
        )}
        <span className="w-full sm:w-auto sm:ml-auto font-medium text-slate-700">{incidents.length} geocoded incidents • {facilityLocations.length} map points</span>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={handleSaveLocation} className="bg-white rounded-t-2xl sm:rounded-2xl border border-emerald-200 shadow-xl w-full max-w-lg p-4 sm:p-5 space-y-3 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-emerald-950">
                {editingLoc ? "Update Map Facility Point" : "Add Map Facility Point"}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)}><X size={18} /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                placeholder="Point Name (English, e.g. North Gate Toilet)"
                value={locForm.name}
                onChange={(e) => setLocForm((f) => ({ ...f, name: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <input
                placeholder="Point Name (Kannada)"
                value={locForm.name_kn}
                onChange={(e) => setLocForm((f) => ({ ...f, name_kn: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
            </div>
            <select
              value={locForm.category}
              onChange={(e) => setLocForm((f) => ({ ...f, category: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
            >
              {JATHRE_LOCATION_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <input
              placeholder="Landmark / Directions Note"
              value={locForm.landmark}
              onChange={(e) => setLocForm((f) => ({ ...f, landmark: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <div className="grid grid-cols-2 gap-3">
              <input
                type="number"
                step="any"
                required
                placeholder="Latitude"
                value={locForm.latitude}
                onChange={(e) => setLocForm((f) => ({ ...f, latitude: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <input
                type="number"
                step="any"
                required
                placeholder="Longitude"
                value={locForm.longitude}
                onChange={(e) => setLocForm((f) => ({ ...f, longitude: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
            </div>
            <textarea
              rows={2}
              placeholder="Description shown to visitors (English)"
              value={locForm.description}
              onChange={(e) => setLocForm((f) => ({ ...f, description: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <textarea
              rows={2}
              placeholder="Description shown to visitors (Kannada)"
              value={locForm.description_kn}
              onChange={(e) => setLocForm((f) => ({ ...f, description_kn: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-900">
              <input
                type="checkbox"
                checked={locForm.verified}
                onChange={(e) => setLocForm((f) => ({ ...f, verified: e.target.checked }))}
              />
              <CheckCircle2 size={14} className="text-emerald-600" />
              Verified (Immediately visible on people&apos;s WhatsApp queries)
            </label>
            <div className="flex items-center justify-between pt-2">
              {editingLoc ? (
                <button
                  type="button"
                  onClick={async () => {
                    await deleteLocation(editingLoc._id);
                    toast.success("Map point removed");
                    setModalOpen(false);
                  }}
                  className="px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 rounded-lg"
                >
                  Delete Point
                </button>
              ) : <span />}
              <div className="flex gap-2">
                <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 text-xs border rounded-lg">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700">
                  {saving ? "Saving..." : "Save Map Point"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
