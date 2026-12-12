export interface WebsiteSeo {
  title: string;
  meta_description: string;
  og_title: string;
  og_description: string;
  og_image: string;
  robots_index: boolean;
  active_homepage: "product" | "legacy";
}

export interface WebsiteAnnouncement {
  enabled: boolean;
  text: string;
  url: string;
  starts_at: string;
  ends_at: string;
}

export interface WebsiteSectionConfig {
  id: string;
  enabled: boolean;
  eyebrow: string;
  heading: string;
  subheading: string;
}

export interface WebsiteHeroCard {
  title: string;
  text: string;
}

export interface WebsiteHero {
  primary_label: string;
  primary_url: string;
  secondary_label: string;
  secondary_url: string;
  microcopy: string;
  image: string;
  image_alt: string;
  image_width: number;
  image_height: number;
  cards: WebsiteHeroCard[];
}

export interface WebsiteLogoItem {
  name: string;
  image: string;
  url: string;
  visible: boolean;
}

export interface WebsiteStatItem {
  value: string;
  label: string;
  visible: boolean;
}

export interface WebsiteCardItem {
  title: string;
  body: string;
  visible: boolean;
}

export interface WebsiteFeatureItem {
  title: string;
  h3: string;
  body: string;
  bullets: string[];
  image: string;
  alt: string;
  link: string;
  visible: boolean;
}

export interface WebsiteIndustryItem {
  title: string;
  body: string;
  url: string;
  visible: boolean;
}

export interface WebsiteIntegrationItem {
  name: string;
  detail: string;
  visible: boolean;
}

export interface WebsiteTestimonialItem {
  quote: string;
  name: string;
  role: string;
  company: string;
  metric: string;
  url: string;
  visible: boolean;
}

export interface WebsiteFaqItem {
  question: string;
  answer: string;
  visible: boolean;
}

export interface WebsiteDocument {
  seo: WebsiteSeo;
  announcement: WebsiteAnnouncement;
  sections: WebsiteSectionConfig[];
  hero: WebsiteHero;
  logos: WebsiteLogoItem[];
  stats: WebsiteStatItem[];
  problems: WebsiteCardItem[];
  features: WebsiteFeatureItem[];
  steps: WebsiteCardItem[];
  industries: WebsiteIndustryItem[];
  integrations: WebsiteIntegrationItem[];
  pricing: {
    tax_note: string;
    meta_note: string;
  };
  testimonials: WebsiteTestimonialItem[];
  trust: WebsiteCardItem[];
  faqs: WebsiteFaqItem[];
  bridge: {
    label: string;
    url: string;
  };
  final: {
    primary_label: string;
    primary_url: string;
    secondary_label: string;
    secondary_url: string;
  };
}

export interface WebsiteRevision {
  id: string;
  admin_id?: string;
  admin_name?: string;
  created_at: string;
}

export interface GetAdminWebsiteResponse {
  success: boolean;
  data: {
    draft: WebsiteDocument;
    published: WebsiteDocument;
    dirty: boolean;
    revisions: WebsiteRevision[];
    website_url: string;
    preview_url: string;
    updated_at?: string;
  };
}

export interface MarketingBlogItem {
  _id: string;
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  featured_image?: string | null;
  status: "draft" | "published";
  author_name?: string;
  created_at: string;
  updated_at: string;
}

export interface MarketingLeadItem {
  _id: string;
  type: "booking" | "contact";
  name: string;
  email: string;
  phone?: string;
  company?: string;
  website?: string;
  subject?: string;
  message?: string;
  selected_plan?: string;
  status: "pending" | "contacted" | "scheduled" | "replied" | "archived";
  admin_notes?: string;
  source?: string;
  created_at: string;
}
