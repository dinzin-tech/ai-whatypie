/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useMemo } from "react";
import { MapContainer, TileLayer, CircleMarker, Popup, useMapEvents } from "react-leaflet";
import { resolveUploadsUrl } from "@/src/lib/storage-url";

interface MapCanvasProps {
  incidents: any[];
  verifiedLocations: any[];
  isPlacingPin?: boolean;
  draftCoords?: { lat: number; lng: number } | null;
  onSelectTicket: (id: string) => void;
  onMapClick?: (lat: number, lng: number) => void;
  onEditLocation?: (loc: any) => void;
}

function MapClickHandler({ enabled, onMapClick }: { enabled: boolean; onMapClick?: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      if (enabled && onMapClick) {
        onMapClick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      }
    },
  });
  return null;
}

export default function JathreMapCanvas({
  incidents,
  verifiedLocations,
  isPlacingPin = false,
  draftCoords = null,
  onSelectTicket,
  onMapClick,
  onEditLocation,
}: MapCanvasProps) {
  const center: [number, number] = [13.0998, 77.3924];

  const clusters = useMemo(() => {
    const map = new Map<string, { lat: number; lng: number; items: any[] }>();
    for (const inc of incidents) {
      if (typeof inc.latitude !== "number" || typeof inc.longitude !== "number") continue;
      const key = `${inc.latitude.toFixed(3)},${inc.longitude.toFixed(3)}`;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(inc);
      } else {
        map.set(key, { lat: inc.latitude, lng: inc.longitude, items: [inc] });
      }
    }
    return Array.from(map.values());
  }, [incidents]);

  return (
    <div className={`h-[340px] sm:h-[480px] w-full rounded-xl overflow-hidden border border-emerald-200 z-0 ${isPlacingPin ? "cursor-crosshair ring-2 ring-emerald-500" : ""}`}>
      <MapContainer center={center} zoom={15} scrollWheelZoom className="h-full w-full z-0">
        <TileLayer
          attribution="&copy; OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <MapClickHandler enabled={isPlacingPin} onMapClick={onMapClick} />

        {clusters.map((cluster, idx) => {
          const hasCritical = cluster.items.some((i) => i.priority === "CRITICAL" || i.priority === "HIGH");
          return (
            <CircleMarker
              key={`inc-${idx}`}
              center={[cluster.lat, cluster.lng]}
              radius={Math.min(20, 8 + cluster.items.length * 3)}
              pathOptions={{
                color: hasCritical ? "#dc2626" : "#059669",
                fillColor: hasCritical ? "#ef4444" : "#10b981",
                fillOpacity: 0.75,
              }}
            >
              <Popup>
                <div className="space-y-1.5 text-xs max-w-[220px]">
                  <div className="font-bold text-slate-900">
                    {cluster.items.length} Incident{cluster.items.length > 1 ? "s" : ""} in area
                  </div>
                  {cluster.items.slice(0, 5).map((item) => {
                    const thumb = item.photo_url
                      ? (item.photo_url.startsWith("http")
                          ? item.photo_url
                          : item.photo_url.startsWith("/uploads/")
                          ? resolveUploadsUrl(item.photo_url)
                          : item.photo_url.startsWith("wa_media:")
                          ? `/api/jathre/media/${encodeURIComponent(item.photo_url.replace("wa_media:", "").trim())}`
                          : null)
                      : null;
                    return (
                      <div key={item._id} className="border-t pt-1 space-y-1">
                        <div>
                          <button
                            type="button"
                            onClick={() => onSelectTicket(item._id)}
                            className="font-mono font-bold text-emerald-700 hover:underline"
                          >
                            {item.ticket_id}
                          </button>{" "}
                          <span>({item.priority})</span>
                        </div>
                        <div className="text-slate-600">{item.category} • {item.location_text}</div>
                        {thumb && (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img src={thumb} alt={item.ticket_id} className="w-full max-h-24 object-cover rounded border border-emerald-100" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </Popup>
            </CircleMarker>
          );
        })}

        {verifiedLocations.map((loc: any) => (
          <CircleMarker
            key={loc._id}
            center={[loc.latitude, loc.longitude]}
            radius={8}
            pathOptions={{
              color: loc.verified ? "#1d4ed8" : "#d97706",
              fillColor: loc.verified ? "#3b82f6" : "#f59e0b",
              fillOpacity: 0.9,
            }}
          >
            <Popup>
              <div className="text-xs space-y-1 min-w-[170px]">
                <div className="font-bold text-blue-900">{loc.name}</div>
                {loc.name_kn && <div className="text-slate-700">{loc.name_kn}</div>}
                <div className="text-slate-600">{loc.category} • {loc.landmark || "No landmark"}</div>
                <div className={`font-semibold ${loc.verified ? "text-emerald-700" : "text-amber-700"}`}>
                  {loc.verified ? "Live on Visitor WhatsApp Queries" : "Draft (Hidden from WhatsApp)"}
                </div>
                {onEditLocation && (
                  <button
                    type="button"
                    onClick={() => onEditLocation(loc)}
                    className="mt-1 px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700"
                  >
                    Edit / Move Point
                  </button>
                )}
              </div>
            </Popup>
          </CircleMarker>
        ))}

        {draftCoords && (
          <CircleMarker
            center={[draftCoords.lat, draftCoords.lng]}
            radius={9}
            pathOptions={{ color: "#7c3aed", fillColor: "#8b5cf6", fillOpacity: 0.9 }}
          >
            <Popup>
              <div className="text-xs font-semibold text-purple-900">
                Selected New Point ({draftCoords.lat}, {draftCoords.lng})
              </div>
            </Popup>
          </CircleMarker>
        )}
      </MapContainer>
    </div>
  );
}
