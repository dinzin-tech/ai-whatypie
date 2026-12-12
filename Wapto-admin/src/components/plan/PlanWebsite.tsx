"use client";

import { Input } from "@/src/elements/ui/input";
import { Label } from "@/src/elements/ui/label";
import { Switch } from "@/src/elements/ui/switch";

export interface PlanWebsiteForm {
  show_on_website: boolean;
  website_group: string;
  website_sort_order: string;
  is_popular: boolean;
  is_custom_price: boolean;
  tagline: string;
  cta_label: string;
  cta_url: string;
  website_features_text: string;
}

interface PlanWebsiteProps {
  formData: PlanWebsiteForm;
  onFieldChange: (field: string, value: string | boolean) => void;
}

const PlanWebsite = ({ formData, onFieldChange }: PlanWebsiteProps) => {
  return (
    <div className="dark:bg-(--card-color) dark:border-(--card-border-color) bg-white rounded-lg shadow-sm sm:p-6 p-4">
      <div className="mb-6">
        <h2 className="text-xl font-medium text-gray-900 dark:text-white">Website pricing card</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          These fields control whatypie.in only. Give the monthly and yearly versions of a plan the same website group so the homepage can pair their prices.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="flex items-center justify-between p-4 rounded-xl border border-gray-100 dark:border-(--card-border-color)">
          <Label htmlFor="show_on_website">Show on website</Label>
          <Switch id="show_on_website" checked={formData.show_on_website} onCheckedChange={(checked) => onFieldChange("show_on_website", checked)} />
        </div>
        <div className="flex items-center justify-between p-4 rounded-xl border border-gray-100 dark:border-(--card-border-color)">
          <div>
            <Label htmlFor="is_popular">Most popular</Label>
            <p className="text-xs text-gray-500">Only one plan keeps this badge.</p>
          </div>
          <Switch id="is_popular" checked={formData.is_popular} onCheckedChange={(checked) => onFieldChange("is_popular", checked)} />
        </div>
        <div className="flex items-center justify-between p-4 rounded-xl border border-gray-100 dark:border-(--card-border-color) md:col-span-2">
          <div>
            <Label htmlFor="is_custom_price">Custom price</Label>
            <p className="text-xs text-gray-500">Enterprise card shows Custom and a demo button.</p>
          </div>
          <Switch id="is_custom_price" checked={formData.is_custom_price} onCheckedChange={(checked) => onFieldChange("is_custom_price", checked)} />
        </div>
        <div>
          <Label htmlFor="website_group">Website group</Label>
          <Input id="website_group" value={formData.website_group} onChange={(e) => onFieldChange("website_group", e.target.value)} placeholder="growth" />
        </div>
        <div>
          <Label htmlFor="website_sort_order">Website sort order</Label>
          <Input id="website_sort_order" type="number" value={formData.website_sort_order} onChange={(e) => onFieldChange("website_sort_order", e.target.value)} />
        </div>
        <div className="md:col-span-2">
          <Label htmlFor="tagline">Tagline</Label>
          <Input id="tagline" value={formData.tagline} onChange={(e) => onFieldChange("tagline", e.target.value)} placeholder="For growing sales teams" />
        </div>
        <div>
          <Label htmlFor="cta_label">Button label</Label>
          <Input id="cta_label" value={formData.cta_label} onChange={(e) => onFieldChange("cta_label", e.target.value)} placeholder="Start free trial" />
        </div>
        <div>
          <Label htmlFor="cta_url">Button URL</Label>
          <Input id="cta_url" value={formData.cta_url} onChange={(e) => onFieldChange("cta_url", e.target.value)} placeholder="Leave blank to use the register link" />
        </div>
        <div className="md:col-span-2">
          <Label htmlFor="website_features_text">Card bullets</Label>
          <textarea
            id="website_features_text"
            value={formData.website_features_text}
            onChange={(e) => onFieldChange("website_features_text", e.target.value)}
            rows={6}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-gray-50/50 px-3 py-2 text-sm dark:bg-page-body dark:border-(--card-border-color)"
            placeholder={"Shared team inbox\nApproved template campaigns\n- White-label | Not included"}
          />
          <p className="text-xs text-gray-500 mt-1">One bullet per line. Start a line with - to mark it as not included. Add | and a note for a tooltip.</p>
        </div>
      </div>
    </div>
  );
};

export const featuresToText = (features?: { text: string; included: boolean; tooltip?: string }[]) => {
  if (!features?.length) return "";
  return features
    .map((feature) => {
      const prefix = feature.included === false ? "- " : "";
      const tip = feature.tooltip ? ` | ${feature.tooltip}` : "";
      return `${prefix}${feature.text}${tip}`;
    })
    .join("\n");
};

export const textToFeatures = (value: string) => {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const excluded = line.startsWith("-");
      const raw = excluded ? line.replace(/^-+\s*/, "") : line;
      const [text, tooltip] = raw.split("|").map((part) => part.trim());
      return { text, included: !excluded, ...(tooltip ? { tooltip } : {}) };
    })
    .filter((feature) => feature.text);
};

export default PlanWebsite;
