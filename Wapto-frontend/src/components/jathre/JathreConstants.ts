export const JATHRE_CATEGORIES = [
  "SANITATION",
  "DRINKING_WATER",
  "TOILET",
  "CROWD_CONGESTION",
  "ROAD_ACCESS",
  "ELECTRICITY",
  "OTHER",
  "LOST_ITEM",
  "FOUND_ITEM",
  "MISSING_PERSON",
  "MEDICAL",
  "PARKING",
  "GENERAL",
  "VIOLENCE",
  "POLICE_ISSUE",
  "BBMP_ISSUE",
] as const;

export const JATHRE_DEPARTMENTS = ["POLICE", "BBMP", "MEDICAL", "GENERAL"] as const;

export const DEPARTMENT_BADGE_MAP: Record<string, string> = {
  POLICE: "bg-blue-100 text-blue-900 border-blue-300",
  BBMP: "bg-teal-100 text-teal-900 border-teal-300",
  MEDICAL: "bg-rose-100 text-rose-900 border-rose-300",
  GENERAL: "bg-slate-100 text-slate-800 border-slate-300",
};

export const JATHRE_STATUSES = [
  "NEW",
  "ASSIGNED",
  "IN_PROGRESS",
  "ESCALATED",
  "RESOLVED",
  "UNABLE_TO_RESOLVE",
  "CLOSED",
] as const;

export const JATHRE_PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

export const JATHRE_TEAMS = [
  "Community Admin",
  "Operations Manager",
  "Sanitation Team",
  "Medical Liaison",
  "Lost & Found Team",
  "General Support Team",
  "Emergency Response Liaison",
  "Police Liaison",
  "Nagarasabha / BBMP Team",
] as const;

export const JATHRE_LOCATION_CATEGORIES = [
  { value: "police_assistance", label: "Police Assistance" },
  { value: "medical_help", label: "Medical Help" },
  { value: "drinking_water", label: "Drinking Water" },
  { value: "toilets", label: "Toilets" },
  { value: "lost_found_counter", label: "Lost & Found Counter" },
  { value: "parking", label: "Parking" },
  { value: "entry_point", label: "Entry Point" },
  { value: "exit_point", label: "Exit Point" },
  { value: "helpdesk", label: "Information / Helpdesk" },
] as const;

export const PRIORITY_BADGE_MAP: Record<string, string> = {
  CRITICAL: "bg-red-100 text-red-800 border-red-300",
  HIGH: "bg-orange-100 text-orange-800 border-orange-300",
  MEDIUM: "bg-amber-100 text-amber-800 border-amber-300",
  LOW: "bg-emerald-100 text-emerald-800 border-emerald-300",
};

export const STATUS_BADGE_MAP: Record<string, string> = {
  NEW: "bg-slate-100 text-slate-800 border-slate-300",
  ASSIGNED: "bg-sky-100 text-sky-800 border-sky-300",
  IN_PROGRESS: "bg-indigo-100 text-indigo-800 border-indigo-300",
  ESCALATED: "bg-red-100 text-red-800 border-red-300",
  RESOLVED: "bg-emerald-100 text-emerald-800 border-emerald-300",
  UNABLE_TO_RESOLVE: "bg-zinc-100 text-zinc-700 border-zinc-300",
  CLOSED: "bg-emerald-50 text-emerald-900 border-emerald-200",
};
