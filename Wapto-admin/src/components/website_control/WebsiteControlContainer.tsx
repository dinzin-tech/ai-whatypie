"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  CreditCard,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Layers,
  LayoutList,
  MessageSquare,
  Rocket,
  RotateCcw,
  Save,
  Search,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/src/constants";
import { Button } from "@/src/elements/ui/button";
import { Input } from "@/src/elements/ui/input";
import { Label } from "@/src/elements/ui/label";
import { Switch } from "@/src/elements/ui/switch";
import { Textarea } from "@/src/elements/ui/textarea";
import {
  useGetMarketingWebsiteQuery,
  usePublishMarketingWebsiteMutation,
  useRevertMarketingWebsiteMutation,
  useSaveMarketingWebsiteDraftMutation,
  useUploadMarketingImageMutation,
} from "@/src/redux/api/marketingWebsiteApi";
import { useGetAllPlansQuery, useTogglePlanWebsiteMutation } from "@/src/redux/api/planApi";
import CommonHeader from "@/src/shared/CommonHeader";
import { WebsiteDocument } from "@/src/types/marketingWebsite";
import WebsiteBlogsTab from "./WebsiteBlogsTab";
import WebsiteContentBlocks from "./WebsiteContentBlocks";
import WebsiteLeadsTab from "./WebsiteLeadsTab";

type TabId = "seo" | "hero" | "sections" | "blocks" | "pricing" | "blogs" | "leads";

const TABS: { id: TabId; label: string; icon: typeof Globe; desc: string }[] = [
  { id: "seo", label: "SEO & Mode", icon: Search, desc: "Meta tags & / route mode" },
  { id: "hero", label: "Hero & Banner", icon: Rocket, desc: "Announcement, H1 & hero" },
  { id: "sections", label: "Sections & Order", icon: LayoutList, desc: "Visibility, order & copy" },
  { id: "blocks", label: "Content Blocks", icon: Layers, desc: "Logos, features, FAQs & CTAs" },
  { id: "pricing", label: "Pricing Sync", icon: CreditCard, desc: "Plans sync & tax notes" },
  { id: "blogs", label: "Blog Posts", icon: FileText, desc: "Manage whatypie.in/blog" },
  { id: "leads", label: "Website Leads", icon: MessageSquare, desc: "Demos & contact forms" },
];

const WebsiteControlContainer = () => {
  const { data, isLoading, refetch } = useGetMarketingWebsiteQuery();
  const { data: plansData, isLoading: plansLoading } = useGetAllPlansQuery({ page: 1, limit: 50 });
  const [togglePlanWebsite] = useTogglePlanWebsiteMutation();
  const [saveDraft, { isLoading: saving }] = useSaveMarketingWebsiteDraftMutation();
  const [publishSite, { isLoading: publishing }] = usePublishMarketingWebsiteMutation();
  const [revertSite, { isLoading: reverting }] = useRevertMarketingWebsiteMutation();
  const [uploadImage] = useUploadMarketingImageMutation();

  const [activeTab, setActiveTab] = useState<TabId>("seo");
  const [draft, setDraft] = useState<WebsiteDocument | null>(null);
  const [localDirty, setLocalDirty] = useState(false);

  useEffect(() => {
    if (data?.data?.draft) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraft(data.data.draft);
      setLocalDirty(false);
    }
  }, [data]);

  const websiteUrl = data?.data?.website_url || "https://whatypie.in";
  const previewUrl = data?.data?.preview_url || `${websiteUrl}/product?preview=1`;
  const hasUnpublished = Boolean(data?.data?.dirty || localDirty);
  const revisions = data?.data?.revisions || [];

  const updateDraft = (next: WebsiteDocument) => {
    setDraft(next);
    setLocalDirty(true);
  };

  const handleUpload = async (file: File): Promise<string | null> => {
    const fd = new FormData();
    fd.append("image", file);
    try {
      const res = await uploadImage(fd).unwrap();
      toast.success("Image uploaded");
      return res.imageUrl;
    } catch {
      toast.error("Image upload failed");
      return null;
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    try {
      await saveDraft(draft).unwrap();
      setLocalDirty(false);
      toast.success("Website draft saved");
    } catch {
      toast.error("Failed to save website draft");
    }
  };

  const handlePublish = async () => {
    if (!draft) return;
    try {
      await publishSite(draft).unwrap();
      setLocalDirty(false);
      toast.success("Published live to whatypie.in");
      refetch();
    } catch {
      toast.error("Failed to publish website");
    }
  };

  const handleRevert = async () => {
    if (!confirm("Revert live website to the previous published version?")) return;
    try {
      await revertSite().unwrap();
      setLocalDirty(false);
      toast.success("Reverted to previous published version");
      refetch();
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string } })?.data?.message || "No revision available to revert";
      toast.error(msg);
    }
  };

  const moveSection = (idx: number, dir: -1 | 1) => {
    if (!draft) return;
    const target = idx + dir;
    if (target < 0 || target >= draft.sections.length) return;
    const next = [...draft.sections];
    [next[idx], next[target]] = [next[target], next[idx]];
    updateDraft({ ...draft, sections: next });
  };

  const heroSection = draft?.sections.find((s) => s.id === "hero");
  const updateHeroSection = (patch: Partial<{ eyebrow: string; heading: string; subheading: string }>) => {
    if (!draft) return;
    updateDraft({
      ...draft,
      sections: draft.sections.map((s) => (s.id === "hero" ? { ...s, ...patch } : s)),
    });
  };

  return (
    <div className="flex flex-col min-h-full pb-10">
      <CommonHeader
        title="Website Control (whatypie.in)"
        description="Control live pages, SEO, sections, blogs, and leads on the WhatyPie marketing website"
        onRefresh={refetch}
        isLoading={isLoading}
      />

      <div className="bg-white dark:bg-(--card-color) border border-gray-100 dark:border-(--card-border-color) rounded-xl p-4 mb-6 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={websiteUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <Globe className="w-4 h-4" />
            {websiteUrl}
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          {hasUnpublished && (
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
              Unpublished changes
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={previewUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-gray-200 dark:border-(--card-border-color) text-xs font-semibold hover:bg-gray-50"
          >
            <Eye className="w-3.5 h-3.5" />
            Preview Draft
          </a>
          <Button type="button" variant="outline" size="sm" onClick={handleRevert} disabled={reverting || revisions.length === 0}>
            <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
            Revert
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={handleSaveDraft} disabled={saving || !draft}>
            <Save className="w-3.5 h-3.5 mr-1.5" />
            {saving ? "Saving..." : "Save Draft"}
          </Button>
          <Button type="button" size="sm" onClick={handlePublish} disabled={publishing || !draft}>
            <Send className="w-3.5 h-3.5 mr-1.5" />
            {publishing ? "Publishing..." : "Publish Live"}
          </Button>
        </div>
      </div>

      <div className="flex flex-col [@media(min-width:1320px)]:flex-row gap-6 flex-1">
        <aside className="[@media(min-width:1320px)]:w-72 shrink-0">
          <div className="bg-white dark:bg-(--card-color) border border-gray-100 dark:border-(--card-border-color) rounded-xl p-2 flex [@media(min-width:1320px)]:flex-col gap-1 overflow-x-auto">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-3 px-3.5 py-3 rounded-lg text-left transition shrink-0 ${
                    active
                      ? "bg-primary text-white shadow-sm"
                      : "text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-(--dark-body)"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{tab.label}</p>
                    <p className={`text-xs truncate ${active ? "text-white/75" : "text-gray-400"}`}>{tab.desc}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        <div className="flex-1 min-w-0 bg-white dark:bg-(--card-color) border border-gray-100 dark:border-(--card-border-color) rounded-xl p-6 shadow-sm">
          {isLoading || !draft ? (
            <p className="text-sm text-gray-500 py-12 text-center">Loading website configuration...</p>
          ) : (
            <>
              {activeTab === "seo" && (
                <div className="space-y-5">
                  <div>
                    <Label>Page Title ({draft.seo.title.length}/70)</Label>
                    <Input
                      maxLength={70}
                      value={draft.seo.title}
                      onChange={(e) => updateDraft({ ...draft, seo: { ...draft.seo, title: e.target.value } })}
                    />
                  </div>
                  <div>
                    <Label>Meta Description ({draft.seo.meta_description.length}/180)</Label>
                    <Textarea
                      rows={3}
                      maxLength={180}
                      value={draft.seo.meta_description}
                      onChange={(e) =>
                        updateDraft({ ...draft, seo: { ...draft.seo, meta_description: e.target.value } })
                      }
                    />
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <Label>Open Graph Title</Label>
                      <Input
                        maxLength={70}
                        value={draft.seo.og_title}
                        onChange={(e) => updateDraft({ ...draft, seo: { ...draft.seo, og_title: e.target.value } })}
                      />
                    </div>
                    <div>
                      <Label>Open Graph Image URL</Label>
                      <Input
                        value={draft.seo.og_image}
                        onChange={(e) => updateDraft({ ...draft, seo: { ...draft.seo, og_image: e.target.value } })}
                      />
                    </div>
                  </div>
                  <div>
                    <Label>Open Graph Description</Label>
                    <Textarea
                      rows={2}
                      maxLength={200}
                      value={draft.seo.og_description}
                      onChange={(e) =>
                        updateDraft({ ...draft, seo: { ...draft.seo, og_description: e.target.value } })
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color)">
                    <div>
                      <Label>Search Engine Indexing (robots index)</Label>
                      <p className="text-xs text-gray-500">Turn off to output noindex, nofollow on the homepage</p>
                    </div>
                    <Switch
                      checked={draft.seo.robots_index}
                      onCheckedChange={(v) => updateDraft({ ...draft, seo: { ...draft.seo, robots_index: v } })}
                    />
                  </div>
                  <div className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-2">
                    <Label>Page Served at /</Label>
                    <div className="flex flex-wrap gap-6 pt-1">
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="radio"
                          checked={draft.seo.active_homepage !== "legacy"}
                          onChange={() => updateDraft({ ...draft, seo: { ...draft.seo, active_homepage: "product" } })}
                        />
                        Product homepage (SaaS)
                      </label>
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="radio"
                          checked={draft.seo.active_homepage === "legacy"}
                          onChange={() => updateDraft({ ...draft, seo: { ...draft.seo, active_homepage: "legacy" } })}
                        />
                        Legacy AI services page
                      </label>
                    </div>
                  </div>

                  {revisions.length > 0 && (
                    <div className="pt-2">
                      <h3 className="text-sm font-semibold mb-2">Recent Publish History</h3>
                      <ul className="space-y-1 text-xs text-gray-500">
                        {revisions.map((rev) => (
                          <li key={rev.id}>
                            {new Date(rev.created_at).toLocaleString()} · {rev.admin_name || "Admin"}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {activeTab === "hero" && (
                <div className="space-y-6">
                  <div className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold">Announcement Bar</h3>
                      <Switch
                        checked={draft.announcement.enabled}
                        onCheckedChange={(v) =>
                          updateDraft({ ...draft, announcement: { ...draft.announcement, enabled: v } })
                        }
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <Label>Announcement Text</Label>
                        <Input
                          value={draft.announcement.text}
                          onChange={(e) =>
                            updateDraft({ ...draft, announcement: { ...draft.announcement, text: e.target.value } })
                          }
                        />
                      </div>
                      <div>
                        <Label>Announcement Link</Label>
                        <Input
                          value={draft.announcement.url}
                          onChange={(e) =>
                            updateDraft({ ...draft, announcement: { ...draft.announcement, url: e.target.value } })
                          }
                        />
                      </div>
                      <div>
                        <Label>Start (optional)</Label>
                        <Input
                          placeholder="2026-12-12 09:00"
                          value={draft.announcement.starts_at}
                          onChange={(e) =>
                            updateDraft({ ...draft, announcement: { ...draft.announcement, starts_at: e.target.value } })
                          }
                        />
                      </div>
                      <div>
                        <Label>End (optional)</Label>
                        <Input
                          placeholder="2026-12-31 23:59"
                          value={draft.announcement.ends_at}
                          onChange={(e) =>
                            updateDraft({ ...draft, announcement: { ...draft.announcement, ends_at: e.target.value } })
                          }
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <h3 className="text-sm font-semibold">Hero Content</h3>
                    <div>
                      <Label>Eyebrow</Label>
                      <Input
                        value={heroSection?.eyebrow || ""}
                        onChange={(e) => updateHeroSection({ eyebrow: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label>H1 Headline</Label>
                      <Input
                        value={heroSection?.heading || ""}
                        onChange={(e) => updateHeroSection({ heading: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label>Subheading</Label>
                      <Textarea
                        rows={2}
                        value={heroSection?.subheading || ""}
                        onChange={(e) => updateHeroSection({ subheading: e.target.value })}
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <Label>Primary CTA Label</Label>
                        <Input
                          value={draft.hero.primary_label}
                          onChange={(e) =>
                            updateDraft({ ...draft, hero: { ...draft.hero, primary_label: e.target.value } })
                          }
                        />
                      </div>
                      <div>
                        <Label>Primary CTA URL</Label>
                        <Input
                          value={draft.hero.primary_url}
                          onChange={(e) =>
                            updateDraft({ ...draft, hero: { ...draft.hero, primary_url: e.target.value } })
                          }
                        />
                      </div>
                      <div>
                        <Label>Secondary CTA Label</Label>
                        <Input
                          value={draft.hero.secondary_label}
                          onChange={(e) =>
                            updateDraft({ ...draft, hero: { ...draft.hero, secondary_label: e.target.value } })
                          }
                        />
                      </div>
                      <div>
                        <Label>Secondary CTA URL (empty opens demo modal)</Label>
                        <Input
                          value={draft.hero.secondary_url}
                          onChange={(e) =>
                            updateDraft({ ...draft, hero: { ...draft.hero, secondary_url: e.target.value } })
                          }
                        />
                      </div>
                    </div>
                    <div>
                      <Label>Microcopy</Label>
                      <Input
                        value={draft.hero.microcopy}
                        onChange={(e) => updateDraft({ ...draft, hero: { ...draft.hero, microcopy: e.target.value } })}
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <Label>Hero Image URL</Label>
                        <div className="flex gap-2">
                          <Input
                            value={draft.hero.image}
                            onChange={(e) => updateDraft({ ...draft, hero: { ...draft.hero, image: e.target.value } })}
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
                                const url = await handleUpload(file);
                                if (url) updateDraft({ ...draft, hero: { ...draft.hero, image: url } });
                              }}
                            />
                          </label>
                        </div>
                      </div>
                      <div>
                        <Label>Hero Image Alt Text</Label>
                        <Input
                          value={draft.hero.image_alt}
                          onChange={(e) =>
                            updateDraft({ ...draft, hero: { ...draft.hero, image_alt: e.target.value } })
                          }
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "sections" && (
                <div className="space-y-3">
                  {draft.sections.map((section, idx) => (
                    <div
                      key={section.id}
                      className="p-4 rounded-xl border border-gray-200 dark:border-(--card-border-color) space-y-3"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={section.enabled}
                            onCheckedChange={(v) =>
                              updateDraft({
                                ...draft,
                                sections: draft.sections.map((s, i) => (i === idx ? { ...s, enabled: v } : s)),
                              })
                            }
                          />
                          <span className="font-semibold text-sm capitalize">{section.id}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button type="button" size="sm" variant="ghost" disabled={idx === 0} onClick={() => moveSection(idx, -1)}>
                            <ArrowUp className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={idx === draft.sections.length - 1}
                            onClick={() => moveSection(idx, 1)}
                          >
                            <ArrowDown className="w-4 h-4" />
                          </Button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <Input
                          placeholder="Eyebrow"
                          value={section.eyebrow}
                          onChange={(e) =>
                            updateDraft({
                              ...draft,
                              sections: draft.sections.map((s, i) => (i === idx ? { ...s, eyebrow: e.target.value } : s)),
                            })
                          }
                        />
                        <Input
                          placeholder="Heading"
                          value={section.heading}
                          onChange={(e) =>
                            updateDraft({
                              ...draft,
                              sections: draft.sections.map((s, i) => (i === idx ? { ...s, heading: e.target.value } : s)),
                            })
                          }
                        />
                      </div>
                      <Textarea
                        rows={2}
                        placeholder="Subheading"
                        value={section.subheading}
                        onChange={(e) =>
                          updateDraft({
                            ...draft,
                            sections: draft.sections.map((s, i) =>
                              i === idx ? { ...s, subheading: e.target.value } : s
                            ),
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
              )}

              {activeTab === "blocks" && (
                <WebsiteContentBlocks doc={draft} onChange={updateDraft} onUploadImage={handleUpload} />
              )}

              {activeTab === "pricing" && (
                <div className="space-y-5">
                  <div className="p-4 rounded-xl bg-primary/5 border border-primary/20 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold">Live Pricing Cards Sync</p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        Plans turned on below appear automatically on whatypie.in. Give monthly &amp; yearly variants the same Website Group.
                      </p>
                    </div>
                    <Link
                      href={ROUTES.ManagePlans}
                      className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold"
                    >
                      Open Plan Manager
                    </Link>
                  </div>

                  {(() => {
                    const allPlans = plansData?.data?.plans || [];
                    const visibleCount = allPlans.filter((p) => p.show_on_website && p.is_active).length;
                    return (
                      <div className="space-y-3">
                        {!plansLoading && visibleCount === 0 && (
                          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
                            No active plans are turned on for the website yet — visitors currently see “Talk to us for pricing”. Toggle at least one plan below.
                          </div>
                        )}
                        <div className="divide-y divide-gray-100 dark:divide-(--card-border-color) border rounded-xl">
                          {plansLoading ? (
                            <p className="p-4 text-xs text-gray-500">Loading plans...</p>
                          ) : allPlans.length === 0 ? (
                            <p className="p-4 text-xs text-gray-500">No plans created in Plan Management yet.</p>
                          ) : (
                            allPlans.map((plan) => (
                              <div key={plan._id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-semibold text-sm">{plan.name}</span>
                                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-600 capitalize">
                                      {plan.billing_cycle}
                                    </span>
                                    {!plan.is_active && (
                                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-red-100 text-red-700">
                                        Inactive
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-gray-500 mt-0.5">
                                    {plan.currency?.symbol || "₹"}{plan.price} · Group: {plan.website_group || plan.slug}
                                  </p>
                                </div>
                                <div className="flex items-center gap-3">
                                  <Link
                                    href={`${ROUTES.ManagePlansEdit}/${plan._id}`}
                                    className="text-xs font-medium text-primary hover:underline"
                                  >
                                    Edit
                                  </Link>
                                  <Switch
                                    checked={Boolean(plan.show_on_website)}
                                    onCheckedChange={async (checked) => {
                                      try {
                                        await togglePlanWebsite({ id: plan._id, show_on_website: checked }).unwrap();
                                        toast.success(checked ? `${plan.name} shown on website` : `${plan.name} hidden from website`);
                                      } catch {
                                        toast.error("Failed to update plan visibility");
                                      }
                                    }}
                                  />
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  <div>
                    <Label>GST / Tax Note</Label>
                    <Input
                      value={draft.pricing.tax_note}
                      onChange={(e) =>
                        updateDraft({ ...draft, pricing: { ...draft.pricing, tax_note: e.target.value } })
                      }
                    />
                  </div>
                  <div>
                    <Label>Meta Conversation Charges Note</Label>
                    <Textarea
                      rows={3}
                      value={draft.pricing.meta_note}
                      onChange={(e) =>
                        updateDraft({ ...draft, pricing: { ...draft.pricing, meta_note: e.target.value } })
                      }
                    />
                  </div>
                </div>
              )}

              {activeTab === "blogs" && <WebsiteBlogsTab websiteUrl={websiteUrl} />}

              {activeTab === "leads" && <WebsiteLeadsTab />}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default WebsiteControlContainer;
