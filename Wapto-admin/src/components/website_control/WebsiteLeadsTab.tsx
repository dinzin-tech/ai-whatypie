"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/src/elements/ui/button";
import { Input } from "@/src/elements/ui/input";
import {
  useDeleteMarketingLeadMutation,
  useGetMarketingLeadsQuery,
  useUpdateMarketingLeadMutation,
} from "@/src/redux/api/marketingWebsiteApi";

const WebsiteLeadsTab = () => {
  const [type, setType] = useState<string>("");
  const [status, setStatus] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});

  const { data, isLoading } = useGetMarketingLeadsQuery({
    ...(type ? { type } : {}),
    ...(status ? { status } : {}),
    ...(search ? { search } : {}),
  });
  const [updateLead] = useUpdateMarketingLeadMutation();
  const [deleteLead] = useDeleteMarketingLeadMutation();

  const leads = data?.data?.leads || [];

  const handleUpdate = async (id: string, nextStatus: string, notes?: string) => {
    try {
      await updateLead({ id, status: nextStatus, admin_notes: notes }).unwrap();
      toast.success("Lead updated");
    } catch {
      toast.error("Failed to update lead");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this website lead?")) return;
    try {
      await deleteLead(id).unwrap();
      toast.success("Lead deleted");
    } catch {
      toast.error("Failed to delete lead");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          placeholder="Search name, email, phone, company..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-xs"
        />
        <select
          value={type}
          onChange={(e) => setType(e.target.value)}
          className="h-10 rounded-lg border border-gray-200 dark:border-(--card-border-color) bg-white dark:bg-(--dark-body) px-3 text-sm"
        >
          <option value="">All types</option>
          <option value="booking">Demo Bookings</option>
          <option value="contact">Contact Forms</option>
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="h-10 rounded-lg border border-gray-200 dark:border-(--card-border-color) bg-white dark:bg-(--dark-body) px-3 text-sm"
        >
          <option value="">All statuses</option>
          <option value="pending">Pending</option>
          <option value="contacted">Contacted</option>
          <option value="scheduled">Scheduled</option>
          <option value="replied">Replied</option>
          <option value="archived">Archived</option>
        </select>
      </div>

      {isLoading ? (
        <p className="text-sm text-gray-500 py-8 text-center">Loading website leads...</p>
      ) : leads.length === 0 ? (
        <p className="text-sm text-gray-500 py-8 text-center">No website leads or demo requests yet.</p>
      ) : (
        <div className="space-y-3">
          {leads.map((lead) => {
            const noteValue = notesDraft[lead._id] ?? lead.admin_notes ?? "";
            return (
              <div
                key={lead._id}
                className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm">{lead.name}</span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-primary/10 text-primary uppercase">
                        {lead.type === "booking" ? "Demo Call" : "Contact"}
                      </span>
                      {lead.selected_plan && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-700">
                          {lead.selected_plan}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      {lead.email}
                      {lead.phone ? ` · ${lead.phone}` : ""}
                      {lead.company ? ` · ${lead.company}` : ""}
                    </p>
                    {lead.subject && <p className="text-xs font-medium mt-1">Subject: {lead.subject}</p>}
                    {lead.message && <p className="text-sm text-gray-700 dark:text-gray-300 mt-1">{lead.message}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-400">
                      {new Date(lead.created_at).toLocaleString()}
                    </span>
                    <Button type="button" size="sm" variant="ghost" onClick={() => handleDelete(lead._id)}>
                      <Trash2 className="w-4 h-4 text-red-500" />
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={lead.status}
                    onChange={(e) => handleUpdate(lead._id, e.target.value, noteValue)}
                    className="h-9 rounded-lg border border-gray-200 dark:border-(--card-border-color) bg-white dark:bg-(--dark-body) px-3 text-xs font-medium"
                  >
                    <option value="pending">Pending</option>
                    <option value="contacted">Contacted</option>
                    <option value="scheduled">Scheduled</option>
                    <option value="replied">Replied</option>
                    <option value="archived">Archived</option>
                  </select>
                  <Input
                    value={noteValue}
                    placeholder="Admin notes..."
                    onChange={(e) => setNotesDraft({ ...notesDraft, [lead._id]: e.target.value })}
                    className="flex-1 h-9 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleUpdate(lead._id, lead.status, noteValue)}
                  >
                    Save Note
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default WebsiteLeadsTab;
