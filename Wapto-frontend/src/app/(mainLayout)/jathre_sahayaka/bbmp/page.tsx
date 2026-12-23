import JathreDashboard from "@/src/components/jathre/JathreDashboard";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Nagarasabha / BBMP Civic Desk | Jathre Sahayaka",
  description: "Municipal Civic Issues Dashboard for Garbage, Drinking Water, Toilets, Streetlights & Roads.",
};

export default function JathreBbmpPage() {
  return <JathreDashboard mode="BBMP" />;
}
