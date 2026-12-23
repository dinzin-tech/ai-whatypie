import JathreDashboard from "@/src/components/jathre/JathreDashboard";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Jathre Sahayaka | WhatyPie",
  description: "Bilingual WhatsApp Visitor Assistance & Incident Operations Dashboard for Nelamangala Kadlekai Jathre.",
};

export default function JathreSahayakaPage() {
  return <JathreDashboard />;
}
