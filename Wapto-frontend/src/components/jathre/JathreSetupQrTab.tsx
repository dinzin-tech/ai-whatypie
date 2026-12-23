/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useState } from "react";
import { Activity, HardDrive, KeyRound, Printer, QrCode, RefreshCw, ShieldAlert, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import {
  useCheckJathreStorageBucketMutation,
  useGetJathreAccessAccountsQuery,
  useGetJathreConfigQuery,
  useGetJathreQrOnboardingQuery,
  usePurgeJathreExpiredMutation,
  useRunJathreHealthCheckMutation,
  useUpdateJathreConfigMutation,
  useUpsertJathreAccessAccountMutation,
} from "@/src/redux/api/jathreApi";

export default function JathreSetupQrTab() {
  const { data: configRes } = useGetJathreConfigQuery();
  const { data: qrRes, refetch: refetchQr } = useGetJathreQrOnboardingQuery();
  const { data: accessRes, refetch: refetchAccess } = useGetJathreAccessAccountsQuery();
  const [updateConfig, { isLoading: saving }] = useUpdateJathreConfigMutation();
  const [runHealthCheck, { isLoading: checking }] = useRunJathreHealthCheckMutation();
  const [purgeExpired, { isLoading: purging }] = usePurgeJathreExpiredMutation();
  const [upsertAccess, { isLoading: savingAccess }] = useUpsertJathreAccessAccountMutation();
  const [checkStorage, { isLoading: checkingStorage }] = useCheckJathreStorageBucketMutation();
  const [storageStatus, setStorageStatus] = useState<any>(null);

  const cfg = configRes?.data?.config;
  const health = configRes?.data?.health;
  const phoneNumbers = configRes?.data?.phone_numbers || [];
  const qr = qrRes?.data;
  const accessAccounts = accessRes?.data || [];

  const [accessForm, setAccessForm] = useState({
    name: "",
    email: "",
    password: "",
    phone: "",
    desk: "POLICE",
  });

  const [form, setForm] = useState({
    project_name: "Jathre Sahayaka",
    tagline: "One WhatsApp message. One place to get help.",
    event_name: "Nelamangala Kadlekai Jathre",
    whatsapp_phone_number_id: "",
    configured_whatsapp_number: "",
    ai_enabled: false,
    messaging_mode: "numbered_text",
    public_web_url: "",
    retention_days: 7,
  });

  useEffect(() => {
    if (cfg) {
      setForm({
        project_name: cfg.project_name || "Jathre Sahayaka",
        tagline: cfg.tagline || "One WhatsApp message. One place to get help.",
        event_name: cfg.event_name || "Nelamangala Kadlekai Jathre",
        whatsapp_phone_number_id: cfg.whatsapp_phone_number_id || "",
        configured_whatsapp_number: cfg.configured_whatsapp_number || "",
        ai_enabled: Boolean(cfg.ai_enabled),
        messaging_mode: cfg.messaging_mode || "numbered_text",
        public_web_url: cfg.public_web_url || "",
        retention_days: Number(cfg.retention_days || 7),
      });
    }
  }, [cfg]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateConfig(form).unwrap();
      toast.success("Jathre configuration & Automation Flow synced");
      refetchQr();
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to update config");
    }
  };

  const handleHealthCheck = async () => {
    try {
      const res = await runHealthCheck().unwrap();
      const h = res?.data;
      if (h?.connected) {
        toast.success(`Healthy: ${h.message}`);
      } else {
        toast.error(`Connection check: ${h?.message || "Unavailable"}`);
      }
      refetchQr();
    } catch (err: any) {
      toast.error(err?.data?.message || "Health check failed");
    }
  };

  const handlePurge = async () => {
    try {
      const res = await purgeExpired().unwrap();
      toast.success(`Purged ${res?.data?.deleted_incidents || 0} expired incidents & ${res?.data?.deleted_sessions || 0} old sessions`);
    } catch {
      toast.error("Purge failed");
    }
  };

  const handleSaveAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await upsertAccess(accessForm).unwrap();
      await refetchAccess().catch(() => {});
      toast.success(
        `${res?.data?.desk} access ready for ${res?.data?.email} (Login tab: ${res?.data?.login_workspace_tab || "Agent"})`
      );
      setAccessForm({ name: "", email: "", password: "", phone: "", desk: "POLICE" });
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to provision access account");
    }
  };

  const handleCheckStorage = async () => {
    try {
      const res = await checkStorage().unwrap();
      setStorageStatus(res?.data);
      if (res?.data?.configured && res?.data?.ok) {
        toast.success(res.data.message);
      } else {
        toast.info(res?.data?.message || "Using local /uploads storage");
      }
    } catch (err: any) {
      toast.error(err?.data?.message || "Storage bucket check failed");
    }
  };

  return (
    <div className="space-y-6">
      {/* Configuration Form */}
      <form onSubmit={handleSave} className="rounded-xl border border-emerald-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 pb-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">WhatsApp Number & Event Configuration</h3>
            <p className="text-xs text-slate-500">
              Temporary 2-day community initiative setup. Do not hardcode a phone number; bind your WABA number below.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCheckStorage}
              disabled={checkingStorage}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-50 flex items-center gap-1.5"
            >
              <HardDrive size={14} /> {checkingStorage ? "Checking Bucket..." : "Check Storage Bucket"}
            </button>
            <button
              type="button"
              onClick={handleHealthCheck}
              disabled={checking}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 flex items-center gap-1.5"
            >
              <Activity size={14} /> {checking ? "Checking..." : "Test WhatsApp Health"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Public Initiative Name</label>
            <input
              value={form.project_name}
              onChange={(e) => setForm((f) => ({ ...f, project_name: e.target.value }))}
              className="w-full px-3 py-2 border border-emerald-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Tagline</label>
            <input
              value={form.tagline}
              onChange={(e) => setForm((f) => ({ ...f, tagline: e.target.value }))}
              className="w-full px-3 py-2 border border-emerald-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Select Connected WhatyPie WABA Number</label>
            <select
              value={form.whatsapp_phone_number_id}
              onChange={(e) => {
                const selected = phoneNumbers.find((p: any) => p._id === e.target.value);
                setForm((f) => ({
                  ...f,
                  whatsapp_phone_number_id: e.target.value,
                  configured_whatsapp_number: selected?.display_phone_number || f.configured_whatsapp_number,
                }));
              }}
              className="w-full px-3 py-2 border border-emerald-200 rounded-lg bg-white"
            >
              <option value="">-- Not Configured Yet --</option>
              {phoneNumbers.map((pn: any) => (
                <option key={pn._id} value={pn._id}>
                  {pn.display_phone_number} ({pn.verified_name || "WABA"})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Data Retention (Days, Temporary Event)</label>
            <input
              type="number"
              min={1}
              max={365}
              value={form.retention_days}
              onChange={(e) => setForm((f) => ({ ...f, retention_days: Number(e.target.value) }))}
              className="w-full px-3 py-2 border border-emerald-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">WhatsApp Reply Format (Web &amp; Mobile Compatibility)</label>
            <select
              value={form.messaging_mode}
              onChange={(e) => setForm((f) => ({ ...f, messaging_mode: e.target.value }))}
              className="w-full px-3 py-2 border border-emerald-200 rounded-lg bg-white"
            >
              <option value="numbered_text">WhatsApp Web &amp; Mobile Numbered Text (1-9 Replies — Recommended, 100% Reliable)</option>
              <option value="interactive">Meta Cloud API Interactive Lists &amp; Buttons (Mobile Only)</option>
            </select>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Public Visitor Website Base URL (Sent in WhatsApp &ldquo;Hi&rdquo; Reply)</label>
            <input
              placeholder="e.g. https://app.whatypie.com"
              value={form.public_web_url}
              onChange={(e) => setForm((f) => ({ ...f, public_web_url: e.target.value }))}
              className="w-full px-3 py-2 border border-emerald-200 rounded-lg"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800">
            <input
              type="checkbox"
              checked={form.ai_enabled}
              onChange={(e) => setForm((f) => ({ ...f, ai_enabled: e.target.checked }))}
            />
            Enable AI Assistant fallback (strictly bounded to verified locations & non-critical enquiries)
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePurge}
              disabled={purging}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-red-200 text-red-700 hover:bg-red-50 flex items-center gap-1.5"
            >
              <Trash2 size={14} /> Purge Expired Data
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1.5"
            >
              <RefreshCw size={14} /> {saving ? "Saving..." : "Save & Sync Flow"}
            </button>
          </div>
        </div>

        {health && (
          <div className={`p-3 rounded-lg border text-xs ${health.connected ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-amber-50 border-amber-200 text-amber-900"}`}>
            <strong>Health Status ({health.status}):</strong> {health.message}
          </div>
        )}
        {storageStatus && (
          <div className={`p-3 rounded-lg border text-xs ${storageStatus.ok || !storageStatus.configured ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-red-50 border-red-200 text-red-900"}`}>
            <strong>Storage Bucket ({storageStatus.mode}{storageStatus.bucket ? ` • ${storageStatus.bucket}` : ""}):</strong> {storageStatus.message}
          </div>
        )}
      </form>

      {/* Department & Admin Access Provisioning */}
      <div className="rounded-xl border border-emerald-200 bg-white p-5 space-y-4 print:hidden">
        <div className="flex items-center gap-2 border-b border-emerald-100 pb-3">
          <KeyRound size={18} className="text-emerald-700" />
          <div>
            <h3 className="text-base font-bold text-slate-900">Department & Admin Desk Logins</h3>
            <p className="text-xs text-slate-500">
              Create dedicated logins for <strong>Police Desk</strong> (sees Missing, Lost & Found, Violence only), <strong>Nagarasabha / BBMP Desk</strong> (sees Garbage, Water, Toilets, Lights, Roads only), or <strong>Jathre Admin</strong>.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveAccess} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
          <select
            value={accessForm.desk}
            onChange={(e) => setAccessForm((f) => ({ ...f, desk: e.target.value }))}
            className="px-3 py-2 border border-emerald-200 rounded-lg bg-white font-semibold"
          >
            <option value="VOLUNTEER">Volunteer (Jathre + Chat Only)</option>
            <option value="POLICE">Police Desk</option>
            <option value="BBMP">Nagarasabha / BBMP</option>
            <option value="ADMIN">Jathre Admin</option>
          </select>
          <input
            required
            placeholder="Officer / Admin Name"
            value={accessForm.name}
            onChange={(e) => setAccessForm((f) => ({ ...f, name: e.target.value }))}
            className="px-3 py-2 border border-emerald-200 rounded-lg"
          />
          <input
            required
            type="email"
            placeholder="Login Email"
            value={accessForm.email}
            onChange={(e) => setAccessForm((f) => ({ ...f, email: e.target.value }))}
            className="px-3 py-2 border border-emerald-200 rounded-lg"
          />
          <input
            type="password"
            placeholder="Password (min 6 chars)"
            value={accessForm.password}
            onChange={(e) => setAccessForm((f) => ({ ...f, password: e.target.value }))}
            className="px-3 py-2 border border-emerald-200 rounded-lg"
          />
          <input
            placeholder="Phone (Optional)"
            value={accessForm.phone}
            onChange={(e) => setAccessForm((f) => ({ ...f, phone: e.target.value }))}
            className="px-3 py-2 border border-emerald-200 rounded-lg"
          />
          <button
            type="submit"
            disabled={savingAccess}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 flex items-center justify-center gap-1.5"
          >
            <UserPlus size={14} /> {savingAccess ? "Saving..." : "Create / Update"}
          </button>
        </form>

        {accessAccounts.length > 0 && (
          <>
            <div className="md:hidden divide-y divide-emerald-100 border border-emerald-100 rounded-lg">
              {accessAccounts.map((acc: any) => (
                <div key={acc._id} className="p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">{acc.name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-bold text-[10px]">{acc.desk}</span>
                  </div>
                  <div className="font-mono text-slate-700 break-all">{acc.email}</div>
                  <div className="text-[11px] text-slate-500">
                    Role: {acc.role_key || acc.role}
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden md:block overflow-x-auto border border-emerald-100 rounded-lg">
              <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-emerald-50/70 border-b border-emerald-100 text-[11px] font-bold text-emerald-900 uppercase">
                  <th className="py-2 px-3">Desk</th>
                  <th className="py-2 px-3">Name</th>
                  <th className="py-2 px-3">Login Email</th>
                  <th className="py-2 px-3">Role Key</th>
                  <th className="py-2 px-3">Last Login</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-50">
                {accessAccounts.map((acc: any) => (
                  <tr key={acc._id}>
                    <td className="py-2 px-3 font-bold text-emerald-900">{acc.desk}</td>
                    <td className="py-2 px-3 text-slate-900">{acc.name}</td>
                    <td className="py-2 px-3 font-mono text-slate-700">{acc.email}</td>
                    <td className="py-2 px-3 text-slate-600">{acc.role_key || acc.role}</td>
                    <td className="py-2 px-3 text-slate-500">
                      {acc.last_login ? new Date(acc.last_login).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "Never"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {/* QR Code & Printable Poster */}
      <div className="rounded-xl border border-emerald-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <QrCode size={18} className="text-emerald-700" />
            <h3 className="text-base font-bold text-slate-900">QR Code & Printable Visitor Poster</h3>
          </div>
          {qr?.ready && (
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1.5 print:hidden"
            >
              <Printer size={14} /> Print Poster
            </button>
          )}
        </div>

        {!qr?.ready ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-6 text-center space-y-2">
            <ShieldAlert size={28} className="mx-auto text-amber-600" />
            <p className="text-sm font-semibold text-amber-900">QR Onboarding Locked Until WhatsApp Is Connected & Tested</p>
            <p className="text-xs text-amber-800">{qr?.reason || "Select a WhatsApp number and run Test WhatsApp Health above."}</p>
          </div>
        ) : (
          <div className="border-2 border-emerald-700 rounded-2xl p-6 sm:p-8 bg-white max-w-2xl mx-auto text-center space-y-4 print:border-emerald-800">
            <div className="inline-block px-3 py-1 rounded-full bg-emerald-100 text-emerald-900 text-xs font-bold">
              Community Visitor Helpdesk • Nelamangala Kadlekai Jathre
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-emerald-900">{form.project_name}</h2>
            <p className="text-sm font-medium text-emerald-700">{form.tagline}</p>
            <p className="text-sm font-semibold text-slate-700">ಜಾತ್ರೆ ಸಹಾಯಕ — ಒಂದು WhatsApp ಸಂದೇಶ, ತಕ್ಷಣ ಸಹಾಯ</p>

            <div className="flex justify-center py-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qr.qrDataUrl} alt="Jathre Sahayaka WhatsApp QR" className="w-52 h-52 border-4 border-emerald-600 rounded-xl p-1 bg-white" />
            </div>

            <div className="text-sm font-mono font-bold text-slate-900">WhatsApp: {qr.displayNumber}</div>
            <div className="text-xs text-slate-500 break-all">{qr.waUrl}</div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-left text-xs bg-emerald-50/70 p-4 rounded-xl border border-emerald-200">
              <div>• Report a Problem / ಸಮಸ್ಯೆ ವರದಿ</div>
              <div>• Lost & Found / ಕಳೆದುಹೋದ ವಸ್ತು</div>
              <div>• Missing Person / ವ್ಯಕ್ತಿ ಕಾಣೆ</div>
              <div>• Directions / ಸ್ಥಳ ಮಾಹಿತಿ</div>
              <div>• Medical Help / ವೈದ್ಯಕೀಯ ಸಹಾಯ</div>
              <div>• Parking & Volunteers / ಪಾರ್ಕಿಂಗ್</div>
            </div>

            <div className="text-[11px] text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">
              <strong>Emergency Disclaimer:</strong> Independent community volunteer initiative. Not a police, government, or hospital service. For emergencies in India, call <strong>112</strong> immediately.
            </div>
            <div className="text-xs font-semibold text-slate-500">
              Powered by WhatyPie | DinZin Technology Solutions Pvt. Ltd.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
