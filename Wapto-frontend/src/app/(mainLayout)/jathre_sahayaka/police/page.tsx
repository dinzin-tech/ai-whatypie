import JathreDashboard from "@/src/components/jathre/JathreDashboard";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Police Coordination Desk | Jathre Sahayaka",
  description: "Police Liaison Dashboard for Missing Persons, Personal Belongings, and Violence/Safety Incidents.",
};

export default function JathrePolicePage() {
  return <JathreDashboard mode="POLICE" />;
}
