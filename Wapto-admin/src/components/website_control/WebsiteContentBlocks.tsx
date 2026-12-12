"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/src/elements/ui/button";
import { Input } from "@/src/elements/ui/input";
import { Label } from "@/src/elements/ui/label";
import { Switch } from "@/src/elements/ui/switch";
import { Textarea } from "@/src/elements/ui/textarea";
import { WebsiteDocument } from "@/src/types/marketingWebsite";

type BlockKey =
  | "logos"
  | "stats"
  | "problems"
  | "features"
  | "steps"
  | "industries"
  | "integrations"
  | "testimonials"
  | "trust"
  | "faqs"
  | "ctas";

const BLOCK_TABS: { key: BlockKey; label: string }[] = [
  { key: "logos", label: "Client Logos" },
  { key: "stats", label: "Stats" },
  { key: "problems", label: "Problem Cards" },
  { key: "features", label: "Features" },
  { key: "steps", label: "How It Works" },
  { key: "industries", label: "Industries" },
  { key: "integrations", label: "Integrations" },
  { key: "testimonials", label: "Testimonials" },
  { key: "trust", label: "Trust Items" },
  { key: "faqs", label: "FAQs" },
  { key: "ctas", label: "Bridge & Final CTA" },
];

interface Props {
  doc: WebsiteDocument;
  onChange: (next: WebsiteDocument) => void;
  onUploadImage: (file: File) => Promise<string | null>;
}

const WebsiteContentBlocks = ({ doc, onChange, onUploadImage }: Props) => {
  const [block, setBlock] = useState<BlockKey>("features");

  const updateList = <K extends keyof WebsiteDocument>(key: K, items: WebsiteDocument[K]) => {
    onChange({ ...doc, [key]: items });
  };

  const removeAt = <T,>(list: T[], idx: number): T[] => list.filter((_, i) => i !== idx);

  const patchAt = <T,>(list: T[], idx: number, patch: Partial<T>): T[] =>
    list.map((item, i) => (i === idx ? { ...item, ...patch } : item));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        {BLOCK_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setBlock(tab.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition ${
              block === tab.key
                ? "bg-primary text-white shadow-sm"
                : "bg-gray-100 dark:bg-(--dark-body) text-gray-600 dark:text-gray-300 hover:bg-gray-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {block === "logos" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Client Logos ({doc.logos.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => updateList("logos", [...doc.logos, { name: "", image: "", url: "", visible: true }])}
            >
              <Plus className="w-4 h-4 mr-1" /> Add Logo
            </Button>
          </div>
          {doc.logos.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("logos", patchAt(doc.logos, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("logos", removeAt(doc.logos, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <Label>Company Name</Label>
                  <Input
                    value={item.name}
                    onChange={(e) => updateList("logos", patchAt(doc.logos, idx, { name: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Image Filename or URL</Label>
                  <div className="flex gap-2">
                    <Input
                      value={item.image}
                      onChange={(e) => updateList("logos", patchAt(doc.logos, idx, { image: e.target.value }))}
                    />
                    <label className="px-3 py-2 text-xs font-medium rounded-lg border cursor-pointer hover:bg-gray-50 shrink-0">
                      Upload
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const url = await onUploadImage(file);
                          if (url) updateList("logos", patchAt(doc.logos, idx, { image: url }));
                        }}
                      />
                    </label>
                  </div>
                </div>
                <div>
                  <Label>Link URL (optional)</Label>
                  <Input
                    value={item.url}
                    onChange={(e) => updateList("logos", patchAt(doc.logos, idx, { url: e.target.value }))}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "stats" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Stats ({doc.stats.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => updateList("stats", [...doc.stats, { value: "", label: "", visible: true }])}
            >
              <Plus className="w-4 h-4 mr-1" /> Add Stat
            </Button>
          </div>
          {doc.stats.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("stats", patchAt(doc.stats, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("stats", removeAt(doc.stats, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>Value</Label>
                  <Input
                    value={item.value}
                    placeholder="500+"
                    onChange={(e) => updateList("stats", patchAt(doc.stats, idx, { value: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Label</Label>
                  <Input
                    value={item.label}
                    placeholder="Businesses automated"
                    onChange={(e) => updateList("stats", patchAt(doc.stats, idx, { label: e.target.value }))}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {(block === "problems" || block === "steps" || block === "trust") && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold capitalize">
              {block} ({doc[block].length})
            </h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => updateList(block, [...doc[block], { title: "", body: "", visible: true }])}
            >
              <Plus className="w-4 h-4 mr-1" /> Add Item
            </Button>
          </div>
          {doc[block].map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList(block, patchAt(doc[block], idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList(block, removeAt(doc[block], idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div>
                <Label>Title</Label>
                <Input
                  value={item.title}
                  onChange={(e) => updateList(block, patchAt(doc[block], idx, { title: e.target.value }))}
                />
              </div>
              <div>
                <Label>Body</Label>
                <Textarea
                  rows={2}
                  value={item.body}
                  onChange={(e) => updateList(block, patchAt(doc[block], idx, { body: e.target.value }))}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "features" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Features ({doc.features.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                updateList("features", [
                  ...doc.features,
                  { title: "", h3: "", body: "", bullets: [], image: "", alt: "", link: "", visible: true },
                ])
              }
            >
              <Plus className="w-4 h-4 mr-1" /> Add Feature
            </Button>
          </div>
          {doc.features.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("features", patchAt(doc.features, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("features", removeAt(doc.features, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>Short Title</Label>
                  <Input
                    value={item.title}
                    onChange={(e) => updateList("features", patchAt(doc.features, idx, { title: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Card Heading (H3)</Label>
                  <Input
                    value={item.h3}
                    onChange={(e) => updateList("features", patchAt(doc.features, idx, { h3: e.target.value }))}
                  />
                </div>
              </div>
              <div>
                <Label>Description</Label>
                <Textarea
                  rows={2}
                  value={item.body}
                  onChange={(e) => updateList("features", patchAt(doc.features, idx, { body: e.target.value }))}
                />
              </div>
              <div>
                <Label>Bullets (one per line)</Label>
                <Textarea
                  rows={3}
                  value={(item.bullets || []).join("\n")}
                  onChange={(e) =>
                    updateList(
                      "features",
                      patchAt(doc.features, idx, {
                        bullets: e.target.value.split("\n").map((l) => l.trim()).filter(Boolean),
                      })
                    )
                  }
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <Label>Screenshot URL</Label>
                  <Input
                    value={item.image}
                    onChange={(e) => updateList("features", patchAt(doc.features, idx, { image: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Image Alt</Label>
                  <Input
                    value={item.alt}
                    onChange={(e) => updateList("features", patchAt(doc.features, idx, { alt: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Learn More URL</Label>
                  <Input
                    value={item.link}
                    onChange={(e) => updateList("features", patchAt(doc.features, idx, { link: e.target.value }))}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "industries" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Industries ({doc.industries.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => updateList("industries", [...doc.industries, { title: "", body: "", url: "", visible: true }])}
            >
              <Plus className="w-4 h-4 mr-1" /> Add Industry
            </Button>
          </div>
          {doc.industries.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("industries", patchAt(doc.industries, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("industries", removeAt(doc.industries, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>Industry Title</Label>
                  <Input
                    value={item.title}
                    onChange={(e) => updateList("industries", patchAt(doc.industries, idx, { title: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Page URL</Label>
                  <Input
                    value={item.url}
                    onChange={(e) => updateList("industries", patchAt(doc.industries, idx, { url: e.target.value }))}
                  />
                </div>
              </div>
              <div>
                <Label>Use Case Summary</Label>
                <Textarea
                  rows={2}
                  value={item.body}
                  onChange={(e) => updateList("industries", patchAt(doc.industries, idx, { body: e.target.value }))}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "integrations" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Integrations ({doc.integrations.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => updateList("integrations", [...doc.integrations, { name: "", detail: "", visible: true }])}
            >
              <Plus className="w-4 h-4 mr-1" /> Add Integration
            </Button>
          </div>
          {doc.integrations.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("integrations", patchAt(doc.integrations, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("integrations", removeAt(doc.integrations, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>Name</Label>
                  <Input
                    value={item.name}
                    onChange={(e) => updateList("integrations", patchAt(doc.integrations, idx, { name: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Detail</Label>
                  <Input
                    value={item.detail}
                    onChange={(e) => updateList("integrations", patchAt(doc.integrations, idx, { detail: e.target.value }))}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "testimonials" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Testimonials ({doc.testimonials.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                updateList("testimonials", [
                  ...doc.testimonials,
                  { quote: "", name: "", role: "", company: "", metric: "", url: "", visible: true },
                ])
              }
            >
              <Plus className="w-4 h-4 mr-1" /> Add Testimonial
            </Button>
          </div>
          {doc.testimonials.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("testimonials", patchAt(doc.testimonials, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("testimonials", removeAt(doc.testimonials, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div>
                <Label>Quote</Label>
                <Textarea
                  rows={2}
                  value={item.quote}
                  onChange={(e) => updateList("testimonials", patchAt(doc.testimonials, idx, { quote: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <Label>Name</Label>
                  <Input value={item.name} onChange={(e) => updateList("testimonials", patchAt(doc.testimonials, idx, { name: e.target.value }))} />
                </div>
                <div>
                  <Label>Role</Label>
                  <Input value={item.role} onChange={(e) => updateList("testimonials", patchAt(doc.testimonials, idx, { role: e.target.value }))} />
                </div>
                <div>
                  <Label>Company</Label>
                  <Input value={item.company} onChange={(e) => updateList("testimonials", patchAt(doc.testimonials, idx, { company: e.target.value }))} />
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>Metric (optional)</Label>
                  <Input value={item.metric} onChange={(e) => updateList("testimonials", patchAt(doc.testimonials, idx, { metric: e.target.value }))} />
                </div>
                <div>
                  <Label>Case Study URL</Label>
                  <Input value={item.url} onChange={(e) => updateList("testimonials", patchAt(doc.testimonials, idx, { url: e.target.value }))} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "faqs" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">FAQs ({doc.faqs.length})</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => updateList("faqs", [...doc.faqs, { question: "", answer: "", visible: true }])}
            >
              <Plus className="w-4 h-4 mr-1" /> Add FAQ
            </Button>
          </div>
          {doc.faqs.map((item, idx) => (
            <div key={idx} className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.visible}
                    onCheckedChange={(v) => updateList("faqs", patchAt(doc.faqs, idx, { visible: v }))}
                  />
                  <span className="text-xs font-medium text-gray-500">Visible</span>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => updateList("faqs", removeAt(doc.faqs, idx))}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
              <div>
                <Label>Question</Label>
                <Input value={item.question} onChange={(e) => updateList("faqs", patchAt(doc.faqs, idx, { question: e.target.value }))} />
              </div>
              <div>
                <Label>Answer (supports strong, em, and links)</Label>
                <Textarea rows={3} value={item.answer} onChange={(e) => updateList("faqs", patchAt(doc.faqs, idx, { answer: e.target.value }))} />
              </div>
            </div>
          ))}
        </div>
      )}

      {block === "ctas" && (
        <div className="space-y-6">
          <div className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
            <h3 className="text-base font-semibold">Done-for-You Bridge CTA</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <Label>Button Label</Label>
                <Input
                  value={doc.bridge.label}
                  onChange={(e) => onChange({ ...doc, bridge: { ...doc.bridge, label: e.target.value } })}
                />
              </div>
              <div>
                <Label>Button URL (optional)</Label>
                <Input
                  value={doc.bridge.url}
                  onChange={(e) => onChange({ ...doc, bridge: { ...doc.bridge, url: e.target.value } })}
                />
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
            <h3 className="text-base font-semibold">Final CTA Band</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <Label>Primary Label</Label>
                <Input
                  value={doc.final.primary_label}
                  onChange={(e) => onChange({ ...doc, final: { ...doc.final, primary_label: e.target.value } })}
                />
              </div>
              <div>
                <Label>Primary URL</Label>
                <Input
                  value={doc.final.primary_url}
                  onChange={(e) => onChange({ ...doc, final: { ...doc.final, primary_url: e.target.value } })}
                />
              </div>
              <div>
                <Label>Secondary Label</Label>
                <Input
                  value={doc.final.secondary_label}
                  onChange={(e) => onChange({ ...doc, final: { ...doc.final, secondary_label: e.target.value } })}
                />
              </div>
              <div>
                <Label>Secondary URL (empty opens demo modal)</Label>
                <Input
                  value={doc.final.secondary_url}
                  onChange={(e) => onChange({ ...doc, final: { ...doc.final, secondary_url: e.target.value } })}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WebsiteContentBlocks;
