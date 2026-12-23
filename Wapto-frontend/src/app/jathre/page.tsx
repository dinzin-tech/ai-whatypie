import JathrePublicPortal from "@/src/components/jathre/JathrePublicPortal";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Jathre Sahayaka – Visitor Help Portal | WhatyPie",
  description:
    "Bilingual Kannada & English visitor assistance portal for Nelamangala Kadlekai Jathre: report issues, Lost & Found, Medical Help, Verified Locations & Ticket Tracker.",
};

export default function JathreVisitorPortalPage() {
  return <JathrePublicPortal />;
}
