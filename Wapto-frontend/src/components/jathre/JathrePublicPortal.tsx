/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Car,
  CheckCircle2,
  ClipboardList,
  Compass,
  HeartPulse,
  HelpCircle,
  Loader2,
  MapPin,
  MessageCircle,
  PackageSearch,
  PhoneCall,
  Search,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import { resolveUploadsUrl } from "@/src/lib/storage-url";

type Lang = "en" | "kn";
type ViewMode =
  | "menu"
  | "problem"
  | "lost_found"
  | "missing"
  | "locations"
  | "medical"
  | "parking"
  | "general"
  | "status"
  | "volunteer"
  | "success";

const PROBLEM_CATS = [
  { key: "SANITATION", en: "Garbage / Cleanliness", kn: "ಕಸ / ಸ್ವಚ್ಛತೆ" },
  { key: "DRINKING_WATER", en: "Drinking Water", kn: "ಕುಡಿಯುವ ನೀರು" },
  { key: "TOILET", en: "Toilet / Sanitation", kn: "ಶೌಚಾಲಯ / ನೈರ್ಮಲ್ಯ" },
  { key: "CROWD_CONGESTION", en: "Crowd Congestion", kn: "ಜನಸಂದಣಿ" },
  { key: "ROAD_ACCESS", en: "Road / Entrance Access", kn: "ರಸ್ತೆ / ಪ್ರವೇಶ ದ್ವಾರ" },
  { key: "ELECTRICITY", en: "Electricity / Streetlights", kn: "ವಿದ್ಯುತ್ / ಬೀದಿ ದೀಪ" },
  { key: "VIOLENCE", en: "Violence / Safety / Police", kn: "ಹಿಂಸೆ / ಗಲಾಟೆ / ಪೊಲೀಸ್" },
  { key: "OTHER", en: "Other Issue", kn: "ಇತರೆ ಸಮಸ್ಯೆ" },
];

const LOCATION_CATS = [
  { key: "police_assistance", en: "Police Assistance", kn: "ಪೊಲೀಸ್ ಸಹಾಯ" },
  { key: "medical_help", en: "Medical Help", kn: "ವೈದ್ಯಕೀಯ ಸಹಾಯ" },
  { key: "drinking_water", en: "Drinking Water", kn: "ಕುಡಿಯುವ ನೀರು" },
  { key: "toilets", en: "Toilets", kn: "ಶೌಚಾಲಯಗಳು" },
  { key: "lost_found_counter", en: "Lost & Found Counter", kn: "ಕಳೆದುಹೋದ ವಸ್ತು ಕೌಂಟರ್" },
  { key: "parking", en: "Parking", kn: "ಪಾರ್ಕಿಂಗ್" },
  { key: "entry_point", en: "Entry Points", kn: "ಪ್ರವೇಶ ದ್ವಾರಗಳು" },
  { key: "exit_point", en: "Exit Points", kn: "ನಿರ್ಗಮನ ದ್ವಾರಗಳು" },
  { key: "helpdesk", en: "Info / Helpdesk", kn: "ಮಾಹಿತಿ / ಸಹಾಯ ಕೇಂದ್ರ" },
];

export default function JathrePublicPortal() {
  const [lang, setLang] = useState<Lang>("en");
  const [view, setView] = useState<ViewMode>("menu");
  const [initData, setInitData] = useState<any>(null);
  const [visitorPhone, setVisitorPhone] = useState("");
  const [visitorName, setVisitorName] = useState("");
  const [gps, setGps] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [photoUrl, setPhotoUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [createdResult, setCreatedResult] = useState<any>(null);

  // Form fields across flows
  const [probCat, setProbCat] = useState("SANITATION");
  const [probDesc, setProbDesc] = useState("");
  const [probLoc, setProbLoc] = useState("");
  const [probDanger, setProbDanger] = useState(false);

  const [lfBranch, setLfBranch] = useState<"LOST_ITEM" | "FOUND_ITEM">("LOST_ITEM");
  const [lfItemName, setLfItemName] = useState("");
  const [lfCategory, setLfCategory] = useState("");
  const [lfColour, setLfColour] = useState("");
  const [lfDesc, setLfDesc] = useState("");
  const [lfLoc, setLfLoc] = useState("");
  const [lfTime, setLfTime] = useState("");
  const [lfHandedOver, setLfHandedOver] = useState(false);
  const [lfHandoverLoc, setLfHandoverLoc] = useState("");

  const [mpName, setMpName] = useState("");
  const [mpAge, setMpAge] = useState("");
  const [mpClothing, setMpClothing] = useState("");
  const [mpLoc, setMpLoc] = useState("");

  const [medType, setMedType] = useState("");
  const [medLoc, setMedLoc] = useState("");
  const [medLandmark, setMedLandmark] = useState("");
  const [medEmergency, setMedEmergency] = useState(false);

  const [parkVehicle, setParkVehicle] = useState("Two-wheeler");
  const [parkLoc, setParkLoc] = useState("");
  const [parkNeed, setParkNeed] = useState("");

  const [genMsg, setGenMsg] = useState("");

  const [locCategory, setLocCategory] = useState("drinking_water");
  const [verifiedLocations, setVerifiedLocations] = useState<any[]>([]);
  const [loadingLocations, setLoadingLocations] = useState(false);

  const [statusTicketId, setStatusTicketId] = useState("");
  const [statusResult, setStatusResult] = useState<any>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const t = useCallback((enText: string, knText: string) => (lang === "kn" ? knText : enText), [lang]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlLang = params.get("lang");
    if (urlLang === "kn" || urlLang === "en") {
      setLang(urlLang);
    } else {
      const saved = window.localStorage.getItem("jathre_lang");
      if (saved === "kn" || saved === "en") setLang(saved);
    }
    const p = params.get("p") || params.get("phone") || "";
    const sig = params.get("sig") || "";
    if (p) setVisitorPhone(p);

    const qs = new URLSearchParams();
    if (p) qs.set("p", p);
    if (sig) qs.set("sig", sig);
    fetch(`/api/jathre-public/init${qs.toString() ? `?${qs.toString()}` : ""}`)
      .then((r) => r.json())
      .then((res) => {
        if (res?.data) {
          setInitData(res.data);
          if (res.data.verified_phone) setVisitorPhone(res.data.verified_phone);
        }
      })
      .catch(() => {});
  }, []);

  const switchLang = (next: Lang) => {
    setLang(next);
    window.localStorage.setItem("jathre_lang", next);
  };

  const fetchLocations = useCallback(async (category?: string) => {
    setLoadingLocations(true);
    try {
      const qs = category ? `?category=${encodeURIComponent(category)}` : "";
      const res = await fetch(`/api/jathre-public/locations${qs}`);
      const json = await res.json();
      setVerifiedLocations(Array.isArray(json?.data) ? json.data : []);
    } catch {
      setVerifiedLocations([]);
    } finally {
      setLoadingLocations(false);
    }
  }, []);

  useEffect(() => {
    if (view === "locations") {
      fetchLocations(locCategory);
    } else if (view === "parking") {
      fetchLocations("parking");
    }
  }, [view, locCategory, fetchLocations]);

  const handleGetGps = () => {
    if (!navigator.geolocation) {
      setErrorMsg(t("Location access is not supported in this browser.", "ಈ ಬ್ರೌಸರ್‌ನಲ್ಲಿ GPS ಸ್ಥಳ ಲಭ್ಯವಿಲ್ಲ."));
      return;
    }
    setLocating(true);
    setErrorMsg("");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) });
        setLocating(false);
      },
      () => {
        setErrorMsg(t("Could not get GPS permission. Please type your nearest landmark instead.", "GPS ಅನುಮತಿ ಸಿಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಹತ್ತಿರದ ಗುರುತನ್ನು ಟೈಪ್ ಮಾಡಿ."));
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setErrorMsg("");
    try {
      const fd = new FormData();
      fd.append("photo", file);
      const res = await fetch("/api/jathre-public/upload", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok || !json?.data?.url) {
        throw new Error(json?.message || "Upload failed");
      }
      setPhotoUrl(json.data.url);
    } catch (err: any) {
      setErrorMsg(err?.message || "Photo upload failed");
    } finally {
      setUploading(false);
    }
  };

  const submitIncident = async (payload: Record<string, any>) => {
    setErrorMsg("");
    const phoneDigits = visitorPhone.replace(/\D/g, "");
    if (phoneDigits.length < 10) {
      setErrorMsg(t("Please enter a valid 10-digit WhatsApp / Mobile number.", "ದಯವಿಟ್ಟು ಸರಿಯಾದ 10 ಅಂಕಿಗಳ WhatsApp / ಮೊಬೈಲ್ ಸಂಖ್ಯೆಯನ್ನು ನಮೂದಿಸಿ."));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/jathre-public/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          whatsapp_number: phoneDigits,
          visitor_name: visitorName.trim(),
          language: lang,
          latitude: gps?.lat ?? null,
          longitude: gps?.lng ?? null,
          photo_url: photoUrl || null,
          ...payload,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || "Failed to submit");
      }
      setCreatedResult(json.data);
      setStatusTicketId(json.data?.ticket_id || "");
      setPhotoUrl("");
      setView("success");
    } catch (err: any) {
      setErrorMsg(err?.message || "Submission failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setStatusResult(null);
    const phoneDigits = visitorPhone.replace(/\D/g, "");
    if (!statusTicketId.trim() || phoneDigits.length < 10) {
      setErrorMsg(t("Enter both Ticket ID (e.g. JSH-20261223-0001) and your 10-digit mobile number.", "ಟಿಕೆಟ್ ಸಂಖ್ಯೆ ಮತ್ತು ನಿಮ್ಮ ಮೊಬೈಲ್ ಸಂಖ್ಯೆಯನ್ನು ನಮೂದಿಸಿ."));
      return;
    }
    setCheckingStatus(true);
    try {
      const qs = new URLSearchParams({ ticket_id: statusTicketId.trim().toUpperCase(), phone: phoneDigits });
      const res = await fetch(`/api/jathre-public/tickets/status?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || "Ticket not found");
      }
      setStatusResult(json.data);
    } catch (err: any) {
      setErrorMsg(err?.message || "Unable to find matching ticket");
    } finally {
      setCheckingStatus(false);
    }
  };

  const waDigits = String(initData?.whatsapp_number || "917411001943").replace(/\D/g, "");
  const waHref = waDigits ? `https://wa.me/${waDigits.startsWith("91") ? waDigits : `91${waDigits}`}?text=HELP` : "";

  const PhoneAndGpsInputs = (
    <div className="space-y-3 bg-emerald-50/60 border border-emerald-200 rounded-xl p-3.5">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label className="block text-[11px] font-bold text-emerald-950 mb-1">
            {t("Your WhatsApp / Mobile Number *", "ನಿಮ್ಮ WhatsApp / ಮೊಬೈಲ್ ಸಂಖ್ಯೆ *")}
          </label>
          <input
            required
            type="tel"
            placeholder={t("e.g. 9876543210 or 919876543210", "ಉದಾ: 9876543210")}
            value={visitorPhone}
            onChange={(e) => setVisitorPhone(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-emerald-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-emerald-950 mb-1">
            {t("Your Name (Optional)", "ನಿಮ್ಮ ಹೆಸರು (ಐಚ್ಛಿಕ)")}
          </label>
          <input
            type="text"
            placeholder={t("Optional name", "ಹೆಸರು")}
            value={visitorName}
            onChange={(e) => setVisitorName(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-emerald-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleGetGps}
          disabled={locating}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100"
        >
          {locating ? <Loader2 size={14} className="animate-spin" /> : <MapPin size={14} />}
          {gps
            ? t(`GPS Attached (${gps.lat}, ${gps.lng})`, `GPS ಸೇರಿಸಲಾಗಿದೆ (${gps.lat}, ${gps.lng})`)
            : t("Attach My Current GPS Pin", "ನನ್ನ ಪ್ರಸ್ತುತ GPS ಸ್ಥಳ ಸೇರಿಸಿ")}
        </button>
        {gps && (
          <button
            type="button"
            onClick={() => setGps(null)}
            className="text-[11px] text-slate-500 underline"
          >
            {t("Clear GPS", "ತೆಗೆಯಿರಿ")}
          </button>
        )}
      </div>
    </div>
  );

  const PhotoUploadControl = (
    <div className="space-y-2">
      <label className="block text-xs font-semibold text-slate-700">
        {t("Upload Photo (Optional)", "ಫೋಟೋ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ (ಐಚ್ಛಿಕ)")}
      </label>
      <div className="flex items-center gap-3 flex-wrap">
        <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-50 border border-emerald-300 text-emerald-900 cursor-pointer hover:bg-emerald-100">
          {uploading ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
          {uploading ? t("Uploading...", "ಅಪ್‌ಲೋಡ್ ಆಗುತ್ತಿದೆ...") : t("Choose / Capture Photo", "ಫೋಟೋ ಆಯ್ಕೆಮಾಡಿ")}
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotoUpload} />
        </label>
        {photoUrl && (
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photoUrl.startsWith("http") ? photoUrl : resolveUploadsUrl(photoUrl)}
              alt="Preview"
              className="w-12 h-12 rounded-lg object-cover border border-emerald-300 bg-white"
            />
            <span className="text-xs font-semibold text-emerald-700">
              ✓ {t("Photo attached", "ಫೋಟೋ ಲಗತ್ತಿಸಲಾಗಿದೆ")}
            </span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-gradient-to-b from-emerald-50 via-white to-emerald-50/40 text-slate-900 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-emerald-800 text-white shadow-sm">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {view !== "menu" && (
              <button
                type="button"
                onClick={() => { setErrorMsg(""); setView("menu"); }}
                className="p-1.5 rounded-lg bg-emerald-700/80 hover:bg-emerald-600 shrink-0"
                aria-label="Back to Menu"
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold truncate">
                {t(
                  `${initData?.project_name || "Jathre Sahayaka"} – Powered by WhatyPie`,
                  "ಜಾತ್ರೆ ಸಹಾಯಕ – WhatyPie ಸಹಯೋಗದೊಂದಿಗೆ"
                )}
              </h1>
              <p className="text-[11px] text-emerald-100 truncate">
                {t(
                  `${initData?.event_name || "Nelamangala Kadlekai Jathre"} • ${initData?.location_label || "Nelamangala, Karnataka"}`,
                  "ನೆಲಮಂಗಲ ಕಡಲೆಕಾಯಿ ಜಾತ್ರೆ • ನೆಲಮಂಗಲ, ಕರ್ನಾಟಕ"
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-emerald-900/70 p-1 rounded-lg shrink-0">
            <button
              type="button"
              onClick={() => switchLang("en")}
              className={`px-2.5 py-1 rounded-md text-xs font-bold ${lang === "en" ? "bg-white text-emerald-900" : "text-emerald-100"}`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => switchLang("kn")}
              className={`px-2.5 py-1 rounded-md text-xs font-bold ${lang === "kn" ? "bg-white text-emerald-900" : "text-emerald-100"}`}
            >
              ಕನ್ನಡ
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 py-4 sm:py-6 space-y-4">
        {/* Emergency & Disclaimer Banner */}
        <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-[11px] text-amber-950 flex items-start gap-2">
          <ShieldAlert size={16} className="text-amber-700 shrink-0 mt-0.5" />
          <div>
            <strong>{t("Community Initiative Notice:", "ಸಮುದಾಯ ಸಹಾಯ ಸೂಚನೆ:")}</strong>{" "}
            {lang === "kn" ? initData?.disclaimer_kn : initData?.disclaimer_en || t(
              "Independent community volunteer initiative. Not an official police, government, or hospital service. For emergencies in India, call 112 immediately.",
              "ಇದು ಸ್ವತಂತ್ರ ಸಮುದಾಯದ ಸಹಾಯ ಸೇವೆ. ಅಧಿಕೃತ ಪೊಲೀಸ್, ಸರ್ಕಾರಿ ಅಥವಾ ವೈದ್ಯಕೀಯ ಸೇವೆಯಲ್ಲ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ ತಕ್ಷಣ 112 ಕರೆ ಮಾಡಿ."
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
            ⚠️ {errorMsg}
          </div>
        )}

        {/* MENU VIEW (Mirrors all 9 WhatsApp Options) */}
        {view === "menu" && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-white border border-emerald-200 p-4 shadow-xs">
              <h2 className="text-base sm:text-lg font-extrabold text-emerald-950">
                {t("Namaskara! 🙏 How can we help you today?", "ನಮಸ್ಕಾರ! 🙏 ನಿಮಗೆ ಯಾವ ಸಹಾಯ ಬೇಕಾಗಿದೆ?")}
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                {t(
                  "Choose any service below — every request immediately creates a tracked ticket for Jathre volunteers, Police, or Nagarasabha / BBMP.",
                  "ಕೆಳಗಿನ ಯಾವುದೇ ಸೇವೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ — ನಿಮ್ಮ ವಿನಂತಿ ತಕ್ಷಣ ಸ್ವಯಂಸೇವಕರು, ಪೊಲೀಸ್ ಅಥವಾ ನಗರಸಭೆ ತಂಡಕ್ಕೆ ತಲುಪುತ್ತದೆ."
                )}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { id: "problem", num: "1", en: "Report a Problem", kn: "ಸಮಸ್ಯೆಯನ್ನು ವರದಿ ಮಾಡಿ", subEn: "Garbage, water, toilets, crowd, lights, violence", subKn: "ಕಸ, ನೀರು, ಶೌಚಾಲಯ, ಜನಸಂದಣಿ, ವಿದ್ಯುತ್", icon: ClipboardList, tone: "border-emerald-200 bg-white hover:border-emerald-500" },
                { id: "lost_found", num: "2", en: "Lost & Found", kn: "ಕಳೆದುಹೋದ / ಸಿಕ್ಕ ವಸ್ತುಗಳು", subEn: "Report lost or found belongings privately", subKn: "ಕಳೆದುಹೋದ ಅಥವಾ ಸಿಕ್ಕ ವಸ್ತುಗಳ ಮಾಹಿತಿ", icon: PackageSearch, tone: "border-emerald-200 bg-white hover:border-emerald-500" },
                { id: "missing", num: "3", en: "Missing Person / Child (CRITICAL)", kn: "ವ್ಯಕ್ತಿ / ಮಗು ಕಾಣೆಯಾಗಿದ್ದಾರೆ (ತುರ್ತು)", subEn: "Immediate emergency escalation + 112 notice", subKn: "ತಕ್ಷಣದ ತುರ್ತು ಸಹಾಯ ಮತ್ತು ಪೊಲೀಸ್ ಸಂಪರ್ಕ", icon: AlertTriangle, tone: "border-red-300 bg-red-50/70 hover:border-red-500 text-red-950" },
                { id: "locations", num: "4", en: "Location & Directions", kn: "ಸ್ಥಳ ಮತ್ತು ದಾರಿ ಮಾಹಿತಿ", subEn: "Verified water, toilets, police, medical & exits", subKn: "ದೃಢೀಕೃತ ನೀರು, ಶೌಚಾಲಯ, ಪೊಲೀಸ್, ವೈದ್ಯಕೀಯ ಸ್ಥಳ", icon: Compass, tone: "border-emerald-200 bg-white hover:border-emerald-500" },
                { id: "medical", num: "5", en: "Medical Assistance", kn: "ವೈದ್ಯಕೀಯ ಸಹಾಯ", subEn: "First aid & urgent medical liaison", subKn: "ಪ್ರಥಮ ಚಿಕಿತ್ಸೆ ಮತ್ತು ವೈದ್ಯಕೀಯ ಸಂಪರ್ಕ", icon: HeartPulse, tone: "border-rose-200 bg-rose-50/40 hover:border-rose-400" },
                { id: "parking", num: "6", en: "Parking Information", kn: "ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ", subEn: "Confirmed parking areas & access help", subKn: "ದೃಢೀಕೃತ ಪಾರ್ಕಿಂಗ್ ಸ್ಥಳಗಳು ಮತ್ತು ಸಹಾಯ", icon: Car, tone: "border-emerald-200 bg-white hover:border-emerald-500" },
                { id: "general", num: "7", en: "Other Assistance", kn: "ಇತರೆ ಸಹಾಯ", subEn: "General questions or festival help", subKn: "ಸಾಮಾನ್ಯ ಪ್ರಶ್ನೆಗಳು ಅಥವಾ ಸಹಾಯ", icon: HelpCircle, tone: "border-emerald-200 bg-white hover:border-emerald-500" },
                { id: "status", num: "8", en: "Check Complaint Status", kn: "ನನ್ನ ದೂರಿನ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ", subEn: "Track using your JSH Ticket ID", subKn: "ಟಿಕೆಟ್ ಸಂಖ್ಯೆಯಿಂದ ಪ್ರಸ್ತುತ ಸ್ಥಿತಿ ತಿಳಿಯಿರಿ", icon: Search, tone: "border-emerald-200 bg-white hover:border-emerald-500" },
                { id: "volunteer", num: "9", en: "Talk to a Volunteer", kn: "ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಮಾತನಾಡಿ", subEn: "Connect with a human volunteer", subKn: "ಮಾನವ ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸಿ", icon: UserCheck, tone: "border-emerald-300 bg-emerald-50/70 hover:border-emerald-600" },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => { setErrorMsg(""); setView(item.id as ViewMode); }}
                    className={`text-left rounded-2xl border p-4 shadow-xs transition-all flex items-start gap-3 ${item.tone}`}
                  >
                    <div className="w-9 h-9 rounded-xl bg-emerald-700 text-white font-extrabold text-xs flex items-center justify-center shrink-0">
                      <Icon size={18} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900">
                        {item.num}. {t(item.en, item.kn)}
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">{t(item.subEn, item.subKn)}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            {waHref && (
              <div className="text-center pt-2">
                <a
                  href={waHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800"
                >
                  <MessageCircle size={15} /> {t("Continue on WhatsApp Chat", "WhatsApp ಚಾಟ್‌ನಲ್ಲಿ ಮುಂದುವರಿಸಿ")}
                </a>
              </div>
            )}
          </div>
        )}

        {/* 1. REPORT A PROBLEM */}
        {view === "problem" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitIncident({
                category: probCat,
                subcategory: PROBLEM_CATS.find((c) => c.key === probCat)?.en || "",
                description: probDesc,
                location_text: probLoc,
                is_immediate_danger: probDanger || probCat === "VIOLENCE",
              });
            }}
            className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4 shadow-xs"
          >
            <h2 className="text-base font-extrabold text-emerald-950">
              1. {t("Report a Problem", "ಸಮಸ್ಯೆಯನ್ನು ವರದಿ ಮಾಡಿ")}
            </h2>
            {PhoneAndGpsInputs}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                {t("Select Problem Category *", "ಸಮಸ್ಯೆಯ ವರ್ಗವನ್ನು ಆಯ್ಕೆಮಾಡಿ *")}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {PROBLEM_CATS.map((cat) => (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setProbCat(cat.key)}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold border text-left ${
                      probCat === cat.key
                        ? "bg-emerald-700 text-white border-emerald-700"
                        : "bg-white text-slate-700 border-emerald-200 hover:bg-emerald-50"
                    }`}
                  >
                    {t(cat.en, cat.kn)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {t("Describe the problem *", "ಸಮಸ್ಯೆಯನ್ನು ವಿವರಿಸಿ *")}
              </label>
              <textarea
                required
                rows={3}
                value={probDesc}
                onChange={(e) => setProbDesc(e.target.value)}
                placeholder={t("Describe what happened...", "ಏನಾಗಿದೆ ಎಂದು ವಿವರಿಸಿ...")}
                className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {t("Location or Nearest Landmark *", "ಸ್ಥಳ ಅಥವಾ ಹತ್ತಿರದ ಗುರುತು (Landmark) *")}
              </label>
            <input
              required
              placeholder={t("e.g. Near Main Temple Gate", "ಉದಾ: ಮುಖ್ಯ ದೇವಸ್ಥಾನದ ಗೇಟ್ ಹತ್ತಿರ")}
              value={probLoc}
              onChange={(e) => setProbLoc(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            </div>
            {PhotoUploadControl}
            <label className="flex items-center gap-2 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">
              <input type="checkbox" checked={probDanger} onChange={(e) => setProbDanger(e.target.checked)} />
              {t("There is immediate danger to visitors right now (Escalates immediately)", "ಸಾರ್ವಜನಿಕರಿಗೆ ತಕ್ಷಣದ ಅಪಾಯವಿದೆ (ತುರ್ತು ಕ್ರಮಕ್ಕೆ ಕಳುಹಿಸಿ)")}
            </label>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800 disabled:opacity-50"
            >
              {submitting ? t("Submitting...", "ದಾಖಲಾಗುತ್ತಿದೆ...") : t("Submit Complaint", "ದೂರು ದಾಖಲಿಸಿ")}
            </button>
          </form>
        )}

        {/* 2. LOST & FOUND */}
        {view === "lost_found" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const summary = [
                `${lfBranch === "LOST_ITEM" ? "Lost" : "Found"} Item: ${lfItemName}`,
                lfCategory ? `Category: ${lfCategory}` : "",
                lfColour ? `Colour: ${lfColour}` : "",
                `Description: ${lfDesc}`,
                lfTime ? `Approx Time: ${lfTime}` : "",
                lfBranch === "FOUND_ITEM" ? `Handed Over: ${lfHandedOver ? "Yes" : "No"}` : "",
                lfHandoverLoc ? `Handover Location: ${lfHandoverLoc}` : "",
              ]
                .filter(Boolean)
                .join(" | ");
              submitIncident({
                category: lfBranch,
                subcategory: lfCategory || lfItemName,
                description: summary,
                location_text: lfLoc,
                metadata: { item_name: lfItemName, colour: lfColour, handed_over: lfHandedOver, handover_location: lfHandoverLoc },
              });
            }}
            className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4 shadow-xs"
          >
            <h2 className="text-base font-extrabold text-emerald-950">2. {t("Lost & Found", "ಕಳೆದುಹೋದ / ಸಿಕ್ಕ ವಸ್ತುಗಳು")}</h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setLfBranch("LOST_ITEM")}
                className={`py-2 rounded-lg text-xs font-bold border ${lfBranch === "LOST_ITEM" ? "bg-emerald-700 text-white border-emerald-700" : "border-emerald-200"}`}
              >
                {t("A. I LOST Something", "A. ವಸ್ತು ಕಳೆದುಕೊಂಡಿದ್ದೇನೆ")}
              </button>
              <button
                type="button"
                onClick={() => setLfBranch("FOUND_ITEM")}
                className={`py-2 rounded-lg text-xs font-bold border ${lfBranch === "FOUND_ITEM" ? "bg-emerald-700 text-white border-emerald-700" : "border-emerald-200"}`}
              >
                {t("B. I FOUND Something", "B. ವಸ್ತು ಸಿಕ್ಕಿದೆ")}
              </button>
            </div>
            {PhoneAndGpsInputs}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input required placeholder={t("Item Name *", "ವಸ್ತುವಿನ ಹೆಸರು *")} value={lfItemName} onChange={(e) => setLfItemName(e.target.value)} className="px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
              {lfBranch === "LOST_ITEM" && (
                <>
                  <input placeholder={t("Category (Bag, Mobile, Wallet)", "ವರ್ಗ (ಬ್ಯಾಗ್, ಮೊಬೈಲ್, ಪರ್ಸ್)")} value={lfCategory} onChange={(e) => setLfCategory(e.target.value)} className="px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
                  <input placeholder={t("Colour", "ಬಣ್ಣ")} value={lfColour} onChange={(e) => setLfColour(e.target.value)} className="px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
                  <input placeholder={t("Approximate Time", "ಅಂದಾಜು ಸಮಯ")} value={lfTime} onChange={(e) => setLfTime(e.target.value)} className="px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
                </>
              )}
            </div>
            <textarea required rows={3} placeholder={t("Description (do not include ID/card numbers) *", "ವಿವರಣೆ (ಸೂಕ್ಷ್ಮ ದಾಖಲೆ ಸಂಖ್ಯೆ ಹಾಕಬೇಡಿ) *")} value={lfDesc} onChange={(e) => setLfDesc(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
            <input required placeholder={lfBranch === "LOST_ITEM" ? t("Last known location *", "ಕೊನೆಯದಾಗಿ ಕಂಡ ಸ್ಥಳ *") : t("Location where found *", "ಸಿಕ್ಕ ಸ್ಥಳ *")} value={lfLoc} onChange={(e) => setLfLoc(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
            {lfBranch === "FOUND_ITEM" && (
              <>
                {PhotoUploadControl}
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input type="checkbox" checked={lfHandedOver} onChange={(e) => setLfHandedOver(e.target.checked)} />
                  {t("Handed over to an authorized person / helpdesk", "ಅಧಿಕೃತ ವ್ಯಕ್ತಿ / ಸಹಾಯ ಕೇಂದ್ರಕ್ಕೆ ಹಸ್ತಾಂತರಿಸಲಾಗಿದೆ")}
                </label>
                {lfHandedOver && (
                  <input placeholder={t("Handover location / counter", "ಹಸ್ತಾಂತರಿಸಿದ ಕೌಂಟರ್ / ಸ್ಥಳ")} value={lfHandoverLoc} onChange={(e) => setLfHandoverLoc(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
                )}
              </>
            )}
            <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800">
              {submitting ? t("Submitting...", "ದಾಖಲಾಗುತ್ತಿದೆ...") : t("Submit Lost & Found Report", "ವರದಿ ದಾಖಲಿಸಿ")}
            </button>
          </form>
        )}

        {/* 3. MISSING PERSON / CHILD */}
        {view === "missing" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitIncident({
                category: "MISSING_PERSON",
                subcategory: "Missing Person / Child",
                description: `CRITICAL MISSING PERSON | Name: ${mpName} | Age: ${mpAge} | Clothing: ${mpClothing} | Last Seen: ${mpLoc} | Reporter Contact: ${visitorPhone}`,
                location_text: mpLoc,
                is_immediate_danger: true,
                metadata: { missing_person_name: mpName, age: mpAge, clothing: mpClothing, last_known_location: mpLoc },
              });
            }}
            className="rounded-2xl border-2 border-red-400 bg-white p-5 space-y-4 shadow-xs"
          >
            <div className="rounded-xl bg-red-600 text-white p-3.5 text-xs space-y-1">
              <div className="font-extrabold text-sm flex items-center gap-1.5">
                <PhoneCall size={16} /> {t("CRITICAL: Missing Person / Child Emergency", "ಅತ್ಯಂತ ತುರ್ತು: ವ್ಯಕ್ತಿ / ಮಗು ಕಾಣೆ ವರದಿ")}
              </div>
              <p>
                {t(
                  "Do not wait for a WhatsApp or web response. Immediately approach nearby police personnel or an authorized helpdesk. For emergencies in India, call 112.",
                  "WhatsApp ಅಥವಾ ವೆಬ್ ಉತ್ತರಕ್ಕಾಗಿ ಕಾಯಬೇಡಿ. ತಕ್ಷಣ ಹತ್ತಿರದ ಪೊಲೀಸ್ ಸಿಬ್ಬಂದಿ ಅಥವಾ ಸಹಾಯ ಕೇಂದ್ರವನ್ನು ಸಂಪರ್ಕಿಸಿ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ 112 ಕರೆ ಮಾಡಿ."
                )}
              </p>
            </div>
            {PhoneAndGpsInputs}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input required placeholder={t("Missing Person's Name *", "ಕಾಣೆಯಾದವರ ಹೆಸರು *")} value={mpName} onChange={(e) => setMpName(e.target.value)} className="px-3 py-2 text-xs border border-red-200 rounded-lg" />
              <input required placeholder={t("Approximate Age *", "ಅಂದಾಜು ವಯಸ್ಸು *")} value={mpAge} onChange={(e) => setMpAge(e.target.value)} className="px-3 py-2 text-xs border border-red-200 rounded-lg" />
            </div>
            <textarea required rows={2} placeholder={t("Clothing & physical description *", "ಬಟ್ಟೆಗಳ ವಿವರ ಮತ್ತು ಗುರುತುಗಳು *")} value={mpClothing} onChange={(e) => setMpClothing(e.target.value)} className="w-full px-3 py-2 text-xs border border-red-200 rounded-lg" />
            <input required placeholder={t("Last known location *", "ಕೊನೆಯದಾಗಿ ಕಂಡ ಸ್ಥಳ *")} value={mpLoc} onChange={(e) => setMpLoc(e.target.value)} className="w-full px-3 py-2 text-xs border border-red-200 rounded-lg" />
            <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl bg-red-600 text-white text-sm font-bold hover:bg-red-700">
              {submitting ? t("Escalating...", "ತುರ್ತು ರವಾನೆಯಾಗುತ್ತಿದೆ...") : t("Escalate Immediately to Emergency Team", "ತಕ್ಷಣ ತುರ್ತು ತಂಡಕ್ಕೆ ಕಳುಹಿಸಿ")}
            </button>
          </form>
        )}

        {/* 4. LOCATION & DIRECTIONS (Verified Only) */}
        {view === "locations" && (
          <div className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4 shadow-xs">
            <h2 className="text-base font-extrabold text-emerald-950">4. {t("Verified Location & Directions", "ದೃಢೀಕೃತ ಸ್ಥಳ ಮತ್ತು ದಾರಿ ಮಾಹಿತಿ")}</h2>
            <div className="flex flex-wrap gap-1.5">
              {LOCATION_CATS.map((cat) => (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setLocCategory(cat.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                    locCategory === cat.key
                      ? "bg-emerald-700 text-white border-emerald-700"
                      : "bg-emerald-50/60 text-emerald-900 border-emerald-200"
                  }`}
                >
                  {t(cat.en, cat.kn)}
                </button>
              ))}
            </div>

            {loadingLocations ? (
              <div className="py-8 text-center text-xs text-slate-500">{t("Loading verified locations...", "ದೃಢೀಕೃತ ಸ್ಥಳಗಳನ್ನು ಲೋಡ್ ಮಾಡಲಾಗುತ್ತಿದೆ...")}</div>
            ) : verifiedLocations.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs space-y-3">
                <p className="text-amber-950 font-medium">
                  {t(
                    "No verified locations are configured for this category yet. We never guess directions — connect with a volunteer for confirmed directions.",
                    "ಈ ವಿಭಾಗಕ್ಕೆ ದೃಢೀಕೃತ ಸ್ಥಳ ಇನ್ನೂ ನಮೂದಾಗಿಲ್ಲ. ದಯವಿಟ್ಟು ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸಿ."
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => setView("volunteer")}
                  className="px-3.5 py-2 rounded-lg bg-emerald-700 text-white font-semibold"
                >
                  {t("Ask a Human Volunteer", "ಸ್ವಯಂಸೇವಕರನ್ನು ಕೇಳಿ")}
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {verifiedLocations.map((loc: any) => (
                  <div key={loc._id} className="rounded-xl border border-emerald-200 p-3.5 flex items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-emerald-950">{lang === "kn" && loc.name_kn ? loc.name_kn : loc.name}</div>
                      {loc.landmark && <div className="text-xs text-slate-600 mt-0.5">📌 {loc.landmark}</div>}
                      {(loc.description || loc.description_kn) && (
                        <div className="text-xs text-slate-500 mt-1">{lang === "kn" && loc.description_kn ? loc.description_kn : loc.description}</div>
                      )}
                    </div>
                    {loc.latitude != null && loc.longitude != null && (
                      <a
                        href={`https://maps.google.com/?q=${loc.latitude},${loc.longitude}`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold shrink-0 hover:bg-emerald-800"
                      >
                        {t("Open Map", "ನಕ್ಷೆ ತೆರೆಯಿರಿ")}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 5. MEDICAL ASSISTANCE */}
        {view === "medical" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitIncident({
                category: "MEDICAL",
                subcategory: medType,
                description: `Medical Assistance: ${medType} | Landmark: ${medLandmark}`,
                location_text: `${medLoc} (${medLandmark})`,
                is_immediate_danger: medEmergency,
                is_medical_emergency: medEmergency,
              });
            }}
            className="rounded-2xl border border-rose-200 bg-white p-5 space-y-4 shadow-xs"
          >
            <h2 className="text-base font-extrabold text-rose-950">5. {t("Medical Assistance", "ವೈದ್ಯಕೀಯ ಸಹಾಯ")}</h2>
            <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-900">
              {t(
                "For serious or life-threatening emergencies, immediately approach nearby medical personnel or call 112. This service does not diagnose medical conditions.",
                "ಗಂಭೀರ ವೈದ್ಯಕೀಯ ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ ತಕ್ಷಣ ಹತ್ತಿರದ ವೈದ್ಯಕೀಯ ಸಿಬ್ಬಂದಿಯನ್ನು ಸಂಪರ್ಕಿಸಿ ಅಥವಾ 112 ಕರೆ ಮಾಡಿ."
              )}
            </div>
            {PhoneAndGpsInputs}
            <input required placeholder={t("Type of medical help needed *", "ಬೇಕಾದ ವೈದ್ಯಕೀಯ ಸಹಾಯ (ಉದಾ: ಪ್ರಥಮ ಚಿಕಿತ್ಸೆ, ಗಾಯ) *")} value={medType} onChange={(e) => setMedType(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
            <input required placeholder={t("Your current location *", "ನಿಮ್ಮ ಪ್ರಸ್ತುತ ಸ್ಥಳ *")} value={medLoc} onChange={(e) => setMedLoc(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
            <input required placeholder={t("Nearest landmark *", "ಹತ್ತಿರದ ಗುರುತು (Landmark) *")} value={medLandmark} onChange={(e) => setMedLandmark(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
            <label className="flex items-center gap-2 text-xs font-semibold text-rose-900 bg-rose-50 border border-rose-200 rounded-lg p-3">
              <input type="checkbox" checked={medEmergency} onChange={(e) => setMedEmergency(e.target.checked)} />
              {t("This is a serious medical emergency", "ಇದು ಗಂಭೀರ ವೈದ್ಯಕೀಯ ತುರ್ತು ಪರಿಸ್ಥಿತಿ")}
            </label>
            <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700">
              {submitting ? t("Sending...", "ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ...") : t("Request Medical Liaison", "ವೈದ್ಯಕೀಯ ಸಹಾಯ ಕೋರಿ")}
            </button>
          </form>
        )}

        {/* 6. PARKING INFORMATION */}
        {view === "parking" && (
          <div className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4 shadow-xs">
            <h2 className="text-base font-extrabold text-emerald-950">6. {t("Parking Information", "ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ")}</h2>
            {loadingLocations ? (
              <div className="text-xs text-slate-500">{t("Loading verified parking...", "ದೃಢೀಕೃತ ಪಾರ್ಕಿಂಗ್ ಲೋಡ್ ಆಗುತ್ತಿದೆ...")}</div>
            ) : verifiedLocations.length > 0 ? (
              <div className="space-y-2">
                {verifiedLocations.map((p: any) => (
                  <div key={p._id} className="rounded-xl border border-emerald-200 p-3 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-emerald-950">🅿️ {lang === "kn" && p.name_kn ? p.name_kn : p.name}</div>
                      {p.landmark && <div className="text-[11px] text-slate-600">{p.landmark}</div>}
                    </div>
                    {p.latitude != null && p.longitude != null && (
                      <a href={`https://maps.google.com/?q=${p.latitude},${p.longitude}`} target="_blank" rel="noreferrer" className="px-3 py-1 rounded-lg bg-emerald-700 text-white text-xs font-semibold">
                        {t("Map", "ನಕ್ಷೆ")}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900">
                {t("No organizer-confirmed parking locations are configured yet. Submit your request below for General Support assistance.", "ದೃಢೀಕೃತ ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ ಇನ್ನೂ ನಮೂದಾಗಿಲ್ಲ. ಸಹಾಯಕ್ಕಾಗಿ ಕೆಳಗೆ ವಿನಂತಿ ಸಲ್ಲಿಸಿ.")}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitIncident({
                  category: "PARKING",
                  subcategory: parkVehicle,
                  description: `Parking Assistance (${parkVehicle}): ${parkNeed}`,
                  location_text: parkLoc,
                });
              }}
              className="space-y-3 pt-2 border-t border-emerald-100"
            >
              <div className="text-xs font-bold text-slate-800">{t("Need Parking Assistance?", "ಪಾರ್ಕಿಂಗ್ ಸಹಾಯ ಬೇಕೇ?")}</div>
              {PhoneAndGpsInputs}
              <select value={parkVehicle} onChange={(e) => setParkVehicle(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white">
                <option value="Two-wheeler">{t("Two-wheeler", "ದ್ವಿಚಕ್ರ ವಾಹನ")}</option>
                <option value="Car">{t("Car / Four-wheeler", "ಕಾರು / ನಾಲ್ಕು ಚಕ್ರ")}</option>
                <option value="Bus / Heavy Vehicle">{t("Bus / Heavy Vehicle", "ಬಸ್ / ಭಾರಿ ವಾಹನ")}</option>
              </select>
              <input required placeholder={t("Current location / approaching road *", "ಪ್ರಸ್ತುತ ಸ್ಥಳ / ರಸ್ತೆ *")} value={parkLoc} onChange={(e) => setParkLoc(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
              <input required placeholder={t("Assistance needed *", "ಯಾವ ಸಹಾಯ ಬೇಕು *")} value={parkNeed} onChange={(e) => setParkNeed(e.target.value)} className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg" />
              <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800">
                {submitting ? t("Submitting...", "ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ...") : t("Request Parking Help", "ಪಾರ್ಕಿಂಗ್ ಸಹಾಯ ಕೇಳಿ")}
              </button>
            </form>
          </div>
        )}

        {/* 7 & 9. GENERAL ASSISTANCE / VOLUNTEER HANDOVER */}
        {(view === "general" || view === "volunteer") && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitIncident({
                category: "GENERAL",
                subcategory: view === "volunteer" ? "Talk to Volunteer (Web Request)" : "General Visitor Assistance",
                description: genMsg || "Visitor requested to talk to a human volunteer",
              });
            }}
            className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4 shadow-xs"
          >
            <h2 className="text-base font-extrabold text-emerald-950">
              {view === "volunteer"
                ? `9. ${t("Talk to a Volunteer", "ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಮಾತನಾಡಿ")}`
                : `7. ${t("Other Assistance", "ಇತರೆ ಸಹಾಯ")}`}
            </h2>
            {PhoneAndGpsInputs}
            <textarea
              required
              rows={4}
              value={genMsg}
              onChange={(e) => setGenMsg(e.target.value)}
              placeholder={t("Write how a volunteer can assist you...", "ಸ್ವಯಂಸೇವಕರು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಬಹುದು ಎಂದು ಬರೆಯಿರಿ...")}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800">
              {submitting ? t("Sending...", "ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ...") : t("Connect With Volunteer Team", "ಸ್ವಯಂಸೇವಕರ ತಂಡಕ್ಕೆ ಕಳುಹಿಸಿ")}
            </button>
          </form>
        )}

        {/* 8. CHECK COMPLAINT STATUS */}
        {view === "status" && (
          <div className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4 shadow-xs">
            <h2 className="text-base font-extrabold text-emerald-950">8. {t("Check My Complaint Status", "ನನ್ನ ದೂರಿನ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ")}</h2>
            <form onSubmit={handleCheckStatus} className="space-y-3">
              <input
                required
                placeholder={t("Ticket ID (e.g. JSH-20261223-0001)", "ಟಿಕೆಟ್ ಸಂಖ್ಯೆ (ಉದಾ: JSH-20261223-0001)")}
                value={statusTicketId}
                onChange={(e) => setStatusTicketId(e.target.value.toUpperCase())}
                className="w-full px-3 py-2 text-xs font-mono border border-emerald-200 rounded-lg"
              />
              <input
                required
                type="tel"
                placeholder={t("Your WhatsApp / Mobile Number used for this ticket *", "ದೂರು ನೀಡಿದ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ *")}
                value={visitorPhone}
                onChange={(e) => setVisitorPhone(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <button type="submit" disabled={checkingStatus} className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold hover:bg-emerald-800">
                {checkingStatus ? t("Checking...", "ಪರಿಶೀಲಿಸಲಾಗುತ್ತಿದೆ...") : t("Check Status", "ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ")}
              </button>
            </form>

            {statusResult && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-1.5 text-xs">
                <div className="font-mono font-extrabold text-emerald-950 text-sm">{statusResult.ticket_id}</div>
                <div><strong>{t("Category:", "ವರ್ಗ:")}</strong> {statusResult.category}</div>
                <div><strong>{t("Status:", "ಸ್ಥಿತಿ:")}</strong> <span className="font-bold text-emerald-800">{statusResult.status}</span></div>
                <div><strong>{t("Team:", "ತಂಡ:")}</strong> {statusResult.assigned_team}</div>
                <div><strong>{t("Last Update:", "ಕೊನೆಯ ನವೀಕರಣ:")}</strong> {new Date(statusResult.updated_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</div>
                {statusResult.public_resolution_message && (
                  <div className="mt-2 p-2.5 bg-white border border-emerald-200 rounded-lg">
                    <strong>{t("Volunteer Update:", "ಸ್ವಯಂಸೇವಕರ ಮಾಹಿತಿ:")}</strong> {statusResult.public_resolution_message}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* SUCCESS CONFIRMATION SCREEN */}
        {view === "success" && createdResult && (
          <div className="rounded-2xl border border-emerald-300 bg-white p-6 space-y-4 text-center shadow-xs">
            <CheckCircle2 size={44} className="mx-auto text-emerald-600" />
            <h2 className="text-lg font-extrabold text-emerald-950">
              {t("Request Recorded Successfully", "ನಿಮ್ಮ ವಿನಂತಿ ಯಶಸ್ವಿಯಾಗಿ ದಾಖಲಾಗಿದೆ")}
            </h2>
            <div className="inline-block px-4 py-2 rounded-xl bg-emerald-100 text-emerald-950 font-mono text-base font-extrabold">
              {createdResult.ticket_id}
            </div>
            <div className="text-xs text-slate-700 space-y-1">
              <div><strong>{t("Category:", "ವರ್ಗ:")}</strong> {createdResult.category}</div>
              <div><strong>{t("Assigned Team:", "ನಿಯೋಜಿತ ತಂಡ:")}</strong> {createdResult.assigned_team}</div>
              <div><strong>{t("Status:", "ಸ್ಥಿತಿ:")}</strong> {createdResult.status}</div>
              {createdResult.assigned_volunteer_name && (
                <div><strong>{t("Volunteer:", "ಸ್ವಯಂಸೇವಕರು:")}</strong> {createdResult.assigned_volunteer_name}</div>
              )}
            </div>
            {createdResult.notice && (
              <div className="rounded-xl bg-red-50 border border-red-300 p-3 text-xs font-bold text-red-900">
                🚨 {createdResult.notice}
              </div>
            )}
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setView("status")}
                className="px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800"
              >
                {t("Check Ticket Status", "ಟಿಕೆಟ್ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ")}
              </button>
              <button
                type="button"
                onClick={() => { setCreatedResult(null); setView("menu"); }}
                className="px-4 py-2 rounded-xl border border-emerald-300 text-emerald-900 text-xs font-bold hover:bg-emerald-50"
              >
                {t("Back to Main Menu", "ಮುಖ್ಯ ಮೆನುಗೆ ಹಿಂತಿರುಗಿ")}
              </button>
            </div>
          </div>
        )}
      </main>

      <footer className="py-3 text-center text-[11px] text-slate-500 border-t border-emerald-100 bg-white">
        {t(
          initData?.powered_by || "Jathre Sahayaka – Powered by WhatyPie",
          "ಜಾತ್ರೆ ಸಹಾಯಕ – WhatyPie ಸಹಯೋಗದೊಂದಿಗೆ"
        )}
      </footer>
    </div>
  );
}
