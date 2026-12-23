/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useState } from "react";
import { Edit2, KeyRound, Plus, ShieldCheck, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import {
  useCreateJathreVolunteerMutation,
  useGetJathreAccessAccountsQuery,
  useGetJathreVolunteersQuery,
  useUpdateJathreVolunteerMutation,
  useUpsertJathreAccessAccountMutation,
} from "@/src/redux/api/jathreApi";
import { useAppSelector } from "@/src/redux/hooks";
import { JATHRE_TEAMS } from "./JathreConstants";

export default function JathreVolunteersTab() {
  const { user } = useAppSelector((state) => state.auth);
  const canProvisionLogins = user?.role === "super_admin" || user?.role === "user";

  const [teamFilter, setTeamFilter] = useState("");
  const { data, isLoading } = useGetJathreVolunteersQuery(teamFilter ? { team: teamFilter } : {});
  const [createVolunteer, { isLoading: creating }] = useCreateJathreVolunteerMutation();
  const [updateVolunteer, { isLoading: updating }] = useUpdateJathreVolunteerMutation();
  const { data: accessRes, refetch: refetchAccess } = useGetJathreAccessAccountsQuery(undefined, { skip: !canProvisionLogins });
  const [upsertAccess, { isLoading: savingAccess }] = useUpsertJathreAccessAccountMutation();

  const volunteers = data?.data || [];
  const accessAccounts = accessRes?.data || [];
  const [modalOpen, setModalOpen] = useState(false);
  const [accessModalOpen, setAccessModalOpen] = useState(false);
  const [editingVol, setEditingVol] = useState<any>(null);
  const [accessForm, setAccessForm] = useState({
    desk: "VOLUNTEER",
    name: "",
    email: "",
    password: "",
    phone: "",
  });
  const [form, setForm] = useState({
    name: "",
    phone: "",
    team: "General Support Team",
    role: "Volunteer",
    availability: "available",
    active: true,
    notes: "",
  });

  const openAdd = () => {
    setEditingVol(null);
    setForm({
      name: "",
      phone: "",
      team: "General Support Team",
      role: "Volunteer",
      availability: "available",
      active: true,
      notes: "",
    });
    setModalOpen(true);
  };

  const openEdit = (v: any) => {
    setEditingVol(v);
    setForm({
      name: v.name || "",
      phone: v.phone || "",
      team: v.team || "General Support Team",
      role: v.role || "Volunteer",
      availability: v.availability || "available",
      active: Boolean(v.active),
      notes: v.notes || "",
    });
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingVol) {
        await updateVolunteer({ id: editingVol._id, ...form }).unwrap();
        toast.success("Volunteer updated");
      } else {
        await createVolunteer(form).unwrap();
        toast.success("Volunteer added");
      }
      setModalOpen(false);
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to save volunteer");
    }
  };

  const handleQuickPatch = async (id: string, patch: Record<string, any>) => {
    try {
      await updateVolunteer({ id, ...patch }).unwrap();
      toast.success("Updated volunteer status");
    } catch (err: any) {
      toast.error(err?.data?.message || "Update failed");
    }
  };

  const handleSaveAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await upsertAccess(accessForm).unwrap();
      await refetchAccess().catch(() => {});
      toast.success(
        `Login ready: ${res?.data?.email} (${res?.data?.desk} • Use "${res?.data?.login_workspace_tab || "Agent"}" tab on Login)`
      );
      setAccessForm({ desk: "VOLUNTEER", name: "", email: "", password: "", phone: "" });
      setAccessModalOpen(false);
    } catch (err: any) {
      toast.error(err?.data?.message || "Failed to save portal login");
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-200 bg-white p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value)}
            className="w-full sm:w-auto px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
          >
            <option value="">All 7 Volunteer Teams</option>
            {JATHRE_TEAMS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <span className="text-xs text-slate-500">
            Round-robin assignment selects only Active + Available volunteers.
          </span>
        </div>
        <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
          {canProvisionLogins && (
            <button
              type="button"
              onClick={() => setAccessModalOpen(true)}
              className="px-3 py-2 rounded-lg text-xs font-semibold border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 flex items-center justify-center gap-1.5"
            >
              <KeyRound size={14} /> Assign Login
            </button>
          )}
          <button
            type="button"
            onClick={openAdd}
            className="px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center justify-center gap-1.5"
          >
            <UserPlus size={14} /> Add Volunteer
          </button>
        </div>
      </div>

      {/* Team Summary Pills */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        {JATHRE_TEAMS.map((team) => {
          const teamMembers = volunteers.filter((v: any) => v.team === team);
          const avail = teamMembers.filter((v: any) => v.active && v.availability === "available").length;
          return (
            <div key={team} className="rounded-xl border border-emerald-200 bg-white p-3">
              <div className="text-[11px] font-bold text-emerald-900 truncate" title={team}>{team}</div>
              <div className="mt-1 text-lg font-bold text-slate-900">{avail} <span className="text-xs font-normal text-slate-500">/ {teamMembers.length} avail</span></div>
            </div>
          );
        })}
      </div>

      {/* Volunteers Mobile Cards */}
      <div className="md:hidden space-y-2.5">
        {isLoading ? (
          <div className="rounded-xl border border-emerald-200 bg-white p-6 text-center text-xs text-slate-500">Loading volunteers...</div>
        ) : volunteers.length === 0 ? (
          <div className="rounded-xl border border-emerald-200 bg-white p-6 text-center text-xs text-slate-500">No volunteers registered yet.</div>
        ) : (
          volunteers.map((v: any) => (
            <div key={v._id} className="rounded-xl border border-emerald-200 bg-white p-3.5 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-[11px] font-bold text-emerald-900">{v.volunteer_id}</div>
                  <div className="text-sm font-bold text-slate-900">{v.name}</div>
                  <div className="text-slate-600">{v.team} • {v.role}</div>
                  <div className="font-mono text-slate-500 mt-0.5">{v.phone}</div>
                </div>
                <button
                  type="button"
                  onClick={() => openEdit(v)}
                  className="p-2 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg"
                >
                  <Edit2 size={14} />
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-emerald-100">
                <select
                  value={v.availability}
                  onChange={(e) => handleQuickPatch(v._id, { availability: e.target.value })}
                  className="px-2.5 py-1.5 text-xs border border-emerald-200 rounded-lg bg-white"
                >
                  <option value="available">Available</option>
                  <option value="busy">Busy</option>
                  <option value="offline">Offline</option>
                </select>
                <button
                  type="button"
                  onClick={() => handleQuickPatch(v._id, { active: !v.active })}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                    v.active ? "bg-emerald-100 text-emerald-800 border-emerald-300" : "bg-slate-100 text-slate-600 border-slate-300"
                  }`}
                >
                  {v.active ? "Active" : "Inactive"}
                </button>
                <span className="font-bold text-slate-800">Tickets: {v.assigned_ticket_count ?? 0}</span>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Volunteers Table (Desktop) */}
      <div className="hidden md:block rounded-xl border border-emerald-200 bg-white shadow-xs overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[700px]">
          <thead>
            <tr className="bg-emerald-50/70 border-b border-emerald-100 text-[11px] font-bold uppercase text-emerald-900">
              <th className="py-3 px-4">ID</th>
              <th className="py-3 px-4">Name</th>
              <th className="py-3 px-4">Team & Role</th>
              <th className="py-3 px-4">Phone</th>
              <th className="py-3 px-4">Availability</th>
              <th className="py-3 px-4">Active</th>
              <th className="py-3 px-4">Assigned Count</th>
              <th className="py-3 px-4 text-right">Edit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-emerald-100 text-xs">
            {isLoading ? (
              <tr><td colSpan={8} className="p-6 text-center text-slate-500">Loading volunteers...</td></tr>
            ) : volunteers.length === 0 ? (
              <tr><td colSpan={8} className="p-6 text-center text-slate-500">No volunteers registered yet. Add volunteers for each team.</td></tr>
            ) : (
              volunteers.map((v: any) => (
                <tr key={v._id} className="hover:bg-emerald-50/30">
                  <td className="py-3 px-4 font-mono font-semibold text-emerald-900">{v.volunteer_id}</td>
                  <td className="py-3 px-4 font-semibold text-slate-900">{v.name}</td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-800">{v.team}</div>
                    <div className="text-[11px] text-slate-500">{v.role}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-700">{v.phone}</td>
                  <td className="py-3 px-4">
                    <select
                      value={v.availability}
                      onChange={(e) => handleQuickPatch(v._id, { availability: e.target.value })}
                      className="px-2 py-1 text-xs border border-emerald-200 rounded-md bg-white"
                    >
                      <option value="available">Available</option>
                      <option value="busy">Busy</option>
                      <option value="offline">Offline</option>
                    </select>
                  </td>
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => handleQuickPatch(v._id, { active: !v.active })}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                        v.active ? "bg-emerald-100 text-emerald-800 border-emerald-300" : "bg-slate-100 text-slate-600 border-slate-300"
                      }`}
                    >
                      {v.active ? "Active" : "Inactive"}
                    </button>
                  </td>
                  <td className="py-3 px-4 font-bold text-slate-900">{v.assigned_ticket_count ?? 0}</td>
                  <td className="py-3 px-4 text-right">
                    <button type="button" onClick={() => openEdit(v)} className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-md">
                      <Edit2 size={14} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={handleSubmit} className="bg-white rounded-t-2xl sm:rounded-2xl border border-emerald-200 shadow-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-emerald-950">{editingVol ? "Edit Volunteer" : "Add Volunteer"}</h3>
              <button type="button" onClick={() => setModalOpen(false)}><X size={18} /></button>
            </div>
            <input
              required
              placeholder="Full Name"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <input
              required
              placeholder="Phone Number (e.g. 919876543210)"
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <select
              value={form.team}
              onChange={(e) => setForm((f) => ({ ...f, team: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
            >
              {JATHRE_TEAMS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                placeholder="Role (e.g. Team Lead)"
                value={form.role}
                onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg"
              />
              <select
                value={form.availability}
                onChange={(e) => setForm((f) => ({ ...f, availability: e.target.value }))}
                className="px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white"
              >
                <option value="available">Available</option>
                <option value="busy">Busy</option>
                <option value="offline">Offline</option>
              </select>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
              />
              Volunteer Active
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 text-xs border rounded-lg">Cancel</button>
              <button type="submit" disabled={creating || updating} className="px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 flex items-center gap-1">
                <Plus size={13} /> Save
              </button>
            </div>
          </form>
        </div>
      )}

      {canProvisionLogins && accessAccounts.length > 0 && (
        <div className="rounded-xl border border-emerald-200 bg-white p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck size={16} className="text-emerald-700" />
              <div>
                <h4 className="text-sm font-bold text-slate-900">Portal Access Accounts (Auto-Assigned Workspace)</h4>
                <p className="text-[11px] text-slate-500">Volunteers get access ONLY to Jathre Sahayaka (/jathre_sahayaka) &amp; Team Inbox Chat (/wa_chat).</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAccessModalOpen(true)}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1"
            >
              <KeyRound size={13} /> New / Update Login
            </button>
          </div>
          <div className="md:hidden divide-y divide-emerald-100 border border-emerald-100 rounded-lg">
            {accessAccounts.map((acc: any) => (
              <div key={acc._id} className="p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-emerald-950">{acc.name}</span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-bold text-[10px]">{acc.desk}</span>
                </div>
                <div className="font-mono text-slate-600 break-all">{acc.email}</div>
                <div className="text-[11px] text-slate-500">
                  {acc.desk === "VOLUNTEER"
                    ? "Jathre Sahayaka + Chat Only"
                    : acc.desk === "POLICE"
                    ? "Police Desk Only"
                    : acc.desk === "BBMP"
                    ? "BBMP / Nagarasabha Only"
                    : "Full Admin"}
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
                  <th className="py-2 px-3">Email</th>
                  <th className="py-2 px-3">Access Scope</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-50">
                {accessAccounts.map((acc: any) => (
                  <tr key={acc._id}>
                    <td className="py-2 px-3 font-bold text-emerald-900">{acc.desk}</td>
                    <td className="py-2 px-3 text-slate-900">{acc.name}</td>
                    <td className="py-2 px-3 font-mono text-slate-700">{acc.email}</td>
                    <td className="py-2 px-3 text-slate-600">
                      {acc.desk === "VOLUNTEER"
                        ? "Jathre Sahayaka + Chat Only"
                        : acc.desk === "POLICE"
                        ? "Police Desk Only"
                        : acc.desk === "BBMP"
                        ? "BBMP / Nagarasabha Only"
                        : "Full Admin"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {accessModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={handleSaveAccess} className="bg-white rounded-t-2xl sm:rounded-2xl border border-emerald-200 shadow-xl w-full max-w-md max-h-[92dvh] overflow-y-auto p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-emerald-950">Create / Assign Portal Login</h3>
              <button type="button" onClick={() => setAccessModalOpen(false)}><X size={18} /></button>
            </div>
            <p className="text-[11px] text-slate-500">
              Creates or updates a separate volunteer/officer login and auto-assigns your Workspace + WABA. Do not enter your main Admin email under Volunteer — use a separate email (e.g. volunteer2@jathre.local).
            </p>
            <select
              value={accessForm.desk}
              onChange={(e) => setAccessForm((f) => ({ ...f, desk: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg bg-white font-semibold"
            >
              <option value="VOLUNTEER">Volunteer (/jathre_sahayaka + /wa_chat Only)</option>
              <option value="POLICE">Police Desk</option>
              <option value="BBMP">Nagarasabha / BBMP Desk</option>
              <option value="ADMIN">Jathre Admin</option>
            </select>
            <input
              required
              placeholder="Volunteer / Officer Name"
              value={accessForm.name}
              onChange={(e) => setAccessForm((f) => ({ ...f, name: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <input
              required
              type="email"
              placeholder="Login Email (e.g. volunteer1@jathre.local)"
              value={accessForm.email}
              onChange={(e) => setAccessForm((f) => ({ ...f, email: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <input
              type="password"
              placeholder="Password (min 6 chars; leave blank to keep existing)"
              value={accessForm.password}
              onChange={(e) => setAccessForm((f) => ({ ...f, password: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <input
              placeholder="Phone (Optional)"
              value={accessForm.phone}
              onChange={(e) => setAccessForm((f) => ({ ...f, phone: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-emerald-200 rounded-lg"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAccessModalOpen(false)} className="px-4 py-2 text-xs border rounded-lg">Cancel</button>
              <button
                type="submit"
                disabled={savingAccess}
                className="px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 flex items-center gap-1"
              >
                <KeyRound size={13} /> {savingAccess ? "Saving..." : "Save & Assign Workspace"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
