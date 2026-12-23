/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useMemo } from "react";
import { MapContainer, TileLayer, CircleMarker, Popup } from "react-leaflet";

interface MapCanvasProps {
  incidents: any[];
  verifiedLocations: any[];
  onSelectTicket: (id: string) => void;
}

export default function JathreMapCanvas({ incidents, verifiedLocations, onSelectTicket }: MapCanvasProps) {
  // Default center: Nelamangala, Karnataka
  const center: [number, number] = [13.0998, 77.3924];

  // Cluster incidents rounded to ~50m grid cells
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
    <div className="h-[460px] w-full rounded-xl overflow-hidden border border-emerald-200 z-0">
      <MapContainer center={center} zoom={15} scrollWheelZoom className="h-full w-full z-0">
        <TileLayer
          attribution="&copy; OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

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
                  {cluster.items.slice(0, 5).map((item) => (
                    <div key={item._id} className="border-t pt-1">
                      <button
                        type="button"
                        onClick={() => onSelectTicket(item._id)}
                        className="font-mono font-bold text-emerald-700 hover:underline"
                      >
                        {item.ticket_id}
                      </button>{" "}
                      <span>({item.priority})</span>
                      <div className="text-slate-600">{item.category} • {item.location_text}</div>
                    </div>
                  ))}
                </div>
              </Popup>
            </CircleMarker>
          );
        })}

        {verifiedLocations.map((loc: any) => (
          <CircleMarker
            key={loc._id}
            center={[loc.latitude, loc.longitude]}
            radius={7}
            pathOptions={{
              color: "#1d4ed8",
              fillColor: "#3b82f6",
              fillOpacity: 0.85,
            }}
          >
            <Popup>
              <div className="text-xs space-y-1">
                <div className="font-bold text-blue-900">{loc.name}</div>
                <div className="text-slate-600">{loc.category} • {loc.landmark}</div>
              </div>
            </Popup>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
