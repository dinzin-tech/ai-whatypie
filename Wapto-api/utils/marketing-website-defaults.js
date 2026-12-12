import crypto from 'crypto';

export function defaultWebsiteDocument() {
  return {
    seo: {
      title: 'WhatyPie: WhatsApp CRM & Marketing Automation Platform',
      meta_description:
        'WhatsApp CRM on the official Business API. Shared team inbox, broadcast campaigns, no-code chatbot and AI replies for Indian businesses. Start your free trial.',
      og_title: 'WhatyPie: WhatsApp CRM & Marketing Automation Platform',
      og_description:
        'WhatsApp CRM on the official Business API. Shared team inbox, broadcast campaigns, no-code chatbot and AI replies for Indian businesses.',
      og_image: 'https://whatypie.in/public/assets/whatypie-og-image.png',
      robots_index: true,
      active_homepage: 'product',
    },
    announcement: {
      enabled: false,
      text: '',
      url: '',
      starts_at: '',
      ends_at: '',
    },
    sections: [
      {
        id: 'hero',
        enabled: true,
        eyebrow: 'Official WhatsApp Business API Platform',
        heading: 'WhatsApp CRM & Marketing Automation for Growing Businesses',
        subheading:
          'Reply to every lead in seconds, run broadcast campaigns, automate follow-ups, and manage your team from one WhatsApp inbox.',
      },
      {
        id: 'logos',
        enabled: true,
        eyebrow: '',
        heading: 'Trusted by businesses across India',
        subheading: '',
      },
      { id: 'stats', enabled: false, eyebrow: '', heading: '', subheading: '' },
      {
        id: 'problem',
        enabled: true,
        eyebrow: '',
        heading: 'Stop losing leads to slow WhatsApp replies',
        subheading:
          'The same number your customers already message can answer faster, stay in one place, and follow up without a spreadsheet.',
      },
      {
        id: 'features',
        enabled: true,
        eyebrow: 'Product',
        heading: 'Everything you need to sell and support on WhatsApp',
        subheading:
          'One workspace for the inbox, campaigns, chatbot, and pipeline your team already runs on WhatsApp.',
      },
      {
        id: 'steps',
        enabled: true,
        eyebrow: 'How it works',
        heading: 'Go live in days, not months',
        subheading:
          'Connect the official WhatsApp Business API, set up your flows, and start from the same number your customers know.',
      },
      {
        id: 'industries',
        enabled: true,
        eyebrow: 'Use cases',
        heading: 'Built for your industry',
        subheading:
          'The same WhatsApp workspace, set up around how your team already sells and supports customers.',
      },
      {
        id: 'integrations',
        enabled: true,
        eyebrow: 'Integrations',
        heading: 'Works with the tools you already use',
        subheading:
          'Connect the calendar, sheets, store, and webhooks your team already relies on.',
      },
      {
        id: 'pricing',
        enabled: true,
        eyebrow: 'Pricing',
        heading: 'Simple, transparent pricing',
        subheading:
          'Software plans for the WhatyPie workspace. WhatsApp message charges from Meta are separate.',
      },
      {
        id: 'testimonials',
        enabled: true,
        eyebrow: 'Customers',
        heading: 'What teams say after they switch',
        subheading: '',
      },
      {
        id: 'trust',
        enabled: true,
        eyebrow: 'Trust',
        heading: 'Built on the official WhatsApp Business API',
        subheading:
          'Opt-in messaging, a shared inbox, and a clear path to Meta’s green tick.',
      },
      {
        id: 'faq',
        enabled: true,
        eyebrow: '',
        heading: 'Frequently asked questions',
        subheading:
          'Pricing, the WhatsApp API, and how a team shares one number.',
      },
      {
        id: 'bridge',
        enabled: true,
        eyebrow: 'Done for you',
        heading: 'Prefer it done for you?',
        subheading:
          'Our team at Dinzin sets up WhatsApp automation end to end, then hands you a workspace your staff can run.',
      },
      {
        id: 'final',
        enabled: true,
        eyebrow: '',
        heading: 'Start turning WhatsApp chats into customers',
        subheading:
          'Open a workspace, connect your number, and reply to the next lead from one shared inbox.',
      },
    ],
    hero: {
      primary_label: 'Start free trial',
      primary_url: 'https://app.whatypie.in/auth/register',
      secondary_label: 'Book a demo',
      secondary_url: '',
      microcopy: 'Free trial on eligible plans · Official WhatsApp Business API',
      image: '/public/assets/homepage/hero-dashboard.png',
      image_alt: 'WhatyPie analytics dashboard',
      image_width: 1280,
      image_height: 680,
      cards: [
        { title: 'Lead qualified', text: 'Moved to the next pipeline stage' },
        { title: 'Campaign delivered', text: 'Sent with an approved template' },
        { title: 'Visit booked', text: 'Added to Google Calendar' },
      ],
    },
    logos: [
      { name: 'Abhaya', image: 'abhaya-logo.png', url: '', visible: true },
      { name: 'Skybound', image: 'skybound-logo.png', url: '', visible: true },
      { name: 'Trilok', image: 'trilok-logo.jpg', url: '', visible: true },
      { name: 'Vishvam', image: 'vishvam-logo.png', url: '', visible: true },
      { name: 'Yadav', image: 'yadav-logo.png', url: '', visible: true },
    ],
    stats: [],
    problems: [
      {
        title: 'Slow replies',
        body: 'Leads message and wait. WhatyPie can answer common questions straight away and hand the chat to a person when it should.',
        visible: true,
      },
      {
        title: 'Chats on personal phones',
        body: 'One shared team inbox keeps the same WhatsApp number with your whole team, with assignment, notes, and labels.',
        visible: true,
      },
      {
        title: 'Manual follow-ups',
        body: 'Sequences and approved templates send the next message on time, instead of living in someone’s memory.',
        visible: true,
      },
    ],
    features: [
      {
        title: 'Shared team inbox',
        h3: 'WhatsApp shared team inbox',
        body: 'Assign chats, leave internal notes, and let several agents work the same WhatsApp number.',
        bullets: [
          'Assign a chat to an agent or team',
          'Internal notes the customer never sees',
          'Labels so the queue stays organised',
        ],
        image: '',
        alt: '',
        link: '',
        visible: true,
      },
      {
        title: 'Broadcast campaigns',
        h3: 'WhatsApp broadcast and bulk messaging',
        body: 'Send approved templates to people who opted in, on the official WhatsApp Business API.',
        bullets: [
          'Templates approved in WhatsApp Manager',
          'Segments and scheduled sends',
          'Delivery and read reports',
        ],
        image: '',
        alt: '',
        link: '',
        visible: true,
      },
      {
        title: 'Chatbot and flows',
        h3: 'No-code WhatsApp chatbot',
        body: 'Build button, list, and catalog flows without writing code, then hand the chat to a person.',
        bullets: [
          'Drag-and-drop flow builder',
          'Buttons, lists, and catalog messages',
          'Keyword replies and working hours',
        ],
        image: '',
        alt: '',
        link: '',
        visible: true,
      },
      {
        title: 'AI replies',
        h3: 'AI replies trained on your business',
        body: 'Train a chatbot on your own questions and answers. It can reply, qualify, and pass the chat to your team.',
        bullets: [
          'Train on your business text',
          'Suggested replies for agents',
          'Human handoff when the chat needs it',
        ],
        image: '',
        alt: '',
        link: '',
        visible: true,
      },
      {
        title: 'CRM and pipeline',
        h3: 'WhatsApp CRM and lead management',
        body: 'Keep contacts, tags, and a pipeline next to the conversation, not in a separate sheet.',
        bullets: [
          'Contacts, tags, and segments',
          'Pipeline stages for every lead',
          'Reminders and follow-up tasks',
        ],
        image: '',
        alt: '',
        link: '',
        visible: true,
      },
      {
        title: 'Capture and booking',
        h3: 'Click-to-WhatsApp ads and bookings',
        body: 'Catch leads from ads, a website widget, and short links, then book the visit on Google Calendar.',
        bullets: [
          'Click-to-WhatsApp ads',
          'Website chat widget and short links',
          'Appointment booking with Google Calendar',
        ],
        image: '',
        alt: '',
        link: '',
        visible: true,
      },
    ],
    steps: [
      {
        title: 'Connect your WhatsApp number',
        body: 'Use the official WhatsApp Business API. Your customers keep messaging the number they already have.',
        visible: true,
      },
      {
        title: 'Import contacts and build flows',
        body: 'Bring in your contacts, write the replies, and set the sequences your team repeats every day.',
        visible: true,
      },
      {
        title: 'Launch, automate, and track',
        body: 'Go live with the shared inbox, campaigns, and bookings, then watch delivery from the dashboard.',
        visible: true,
      },
    ],
    industries: [
      {
        title: 'Real estate',
        body: 'Qualify site-visit leads on WhatsApp and book the visit without a missed call.',
        url: '/industries/real-estate',
        visible: true,
      },
      {
        title: 'Healthcare',
        body: 'Answer appointment questions and send reminders from the clinic’s own WhatsApp number.',
        url: '/industries/healthcare',
        visible: true,
      },
      {
        title: 'Education',
        body: 'Reply to admission enquiries and nudge fee or demo follow-ups from one inbox.',
        url: '/industries/education',
        visible: true,
      },
      {
        title: 'E-commerce and D2C',
        body: 'Confirm orders, recover abandoned chats, and support buyers on WhatsApp.',
        url: '/industries/ecommerce',
        visible: true,
      },
      {
        title: 'Travel',
        body: 'Share itineraries, collect traveller details, and confirm bookings in the same thread.',
        url: '/industries/travel',
        visible: true,
      },
      {
        title: 'Finance',
        body: 'Capture loan or policy enquiries and route them to the right advisor.',
        url: '/industries/finance',
        visible: true,
      },
      {
        title: 'Restaurants',
        body: 'Take table bookings, answer menu questions, and confirm orders on the restaurant’s WhatsApp number.',
        url: '/industries/restaurants',
        visible: true,
      },
    ],
    integrations: [
      { name: 'Google Sheets', detail: 'Save replies and leads from a flow into a sheet.', visible: true },
      { name: 'Google Calendar', detail: 'Book appointments onto a calendar your team already uses.', visible: true },
      { name: 'Shopify', detail: 'Receive store webhooks and message customers about orders.', visible: true },
      { name: 'WooCommerce', detail: 'The same order webhooks for WooCommerce stores.', visible: true },
      { name: 'Webhooks', detail: 'Send and receive events from the tools you already run.', visible: true },
      { name: 'REST API', detail: 'Connect your own system with the WhatyPie API.', visible: true },
    ],
    pricing: {
      tax_note: 'Prices exclude 18% GST.',
      meta_note:
        'WhatsApp conversation and message charges from Meta are billed separately at Meta’s rates.',
    },
    testimonials: [],
    trust: [
      {
        title: 'Official WhatsApp Business API',
        body: 'WhatyPie sends through the official API, not an unofficial sender.',
        visible: true,
      },
      {
        title: 'Opt-in messaging',
        body: 'Broadcasts use approved templates and people who have agreed to hear from you.',
        visible: true,
      },
      {
        title: 'Your business data',
        body: 'WhatyPie is a product of Dinzin Technology Solutions Pvt Ltd, Nelamangala, Bengaluru.',
        visible: true,
      },
      {
        title: 'Green tick',
        body: 'Meta decides the verified badge. We help you prepare the business profile. We do not grant the tick ourselves.',
        visible: true,
      },
    ],
    faqs: [
      {
        question: 'How much does the WhatsApp Business API cost in India?',
        answer:
          'WhatyPie’s software price is the plan on this page. Meta charges separately for WhatsApp conversations and messages, at Meta’s own rates. Plan prices exclude 18% GST.',
        visible: true,
      },
      {
        question: 'Is there a free trial?',
        answer:
          'Eligible plans include a free trial. The number of days is shown on the plan card. If a plan has no trial, the card will not mention one.',
        visible: true,
      },
      {
        question: 'Will my WhatsApp number get banned?',
        answer:
          'WhatyPie uses the official WhatsApp Business API and opt-in messaging. That follows Meta’s rules. No tool can promise that Meta will never restrict a number. Avoid unofficial bulk senders.',
        visible: true,
      },
      {
        question: 'Can multiple agents use one WhatsApp number?',
        answer:
          'Yes. The shared team inbox lets several agents reply from one WhatsApp Business number, with assignment, notes, and labels.',
        visible: true,
      },
      {
        question: 'Do you integrate with my CRM?',
        answer:
          'WhatyPie connects to Google Sheets, Google Calendar, Shopify, WooCommerce, webhooks, and a REST API. Zoho, HubSpot, and Salesforce are not built-in connectors today.',
        visible: true,
      },
      {
        question: 'Can you set it up for us?',
        answer:
          'Yes. The done-for-you team at Dinzin implements WhatsApp and AI automation end to end. Book a strategy call if you want that instead of self-serve.',
        visible: true,
      },
    ],
    bridge: {
      label: 'Book a free strategy call',
      url: '',
    },
    final: {
      primary_label: 'Start free trial',
      primary_url: 'https://app.whatypie.in/auth/register',
      secondary_label: 'Book a demo',
      secondary_url: '',
    },
  };
}

const stripHtml = (value) => String(value ?? '').replace(/<[^>]*>/g, '');

export const cleanText = (value, max = 300) =>
  stripHtml(value).replace(/\s+/g, ' ').trim().slice(0, max);

export const cleanMultiline = (value, max = 600) =>
  stripHtml(value).trim().slice(0, max);

export const cleanUrl = (value) => {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '#') return '';
  if (/^(https?:\/\/|\/)/i.test(raw) && !/^\s*javascript:/i.test(raw)) {
    return raw.slice(0, 400);
  }
  return '';
};

export const cleanHtml = (value, max = 2000) => {
  const truncated = String(value ?? '').slice(0, max);
  return truncated
    .replace(/<(?!\/?(strong|em|a)\b)[^>]*>/gi, '')
    .replace(/<a\b([^>]*)>/gi, (_, attrs) => {
      const match = attrs.match(/href\s*=\s*("|\')(.*?)\1/i);
      const href = match ? cleanUrl(match[2]) : '';
      return href ? `<a href="${href.replace(/"/g, '&quot;')}" rel="noopener">` : '<a>';
    });
};

export const cleanWebsiteDocument = (incoming, baseDoc) => {
  const base = JSON.parse(JSON.stringify(baseDoc || defaultWebsiteDocument()));
  if (!incoming || typeof incoming !== 'object') return base;

  if (incoming.seo && typeof incoming.seo === 'object') {
    base.seo = {
      title: cleanText(incoming.seo.title ?? base.seo.title, 70),
      meta_description: cleanText(incoming.seo.meta_description ?? base.seo.meta_description, 180),
      og_title: cleanText(incoming.seo.og_title ?? base.seo.og_title, 70),
      og_description: cleanText(incoming.seo.og_description ?? base.seo.og_description, 200),
      og_image:
        cleanUrl(incoming.seo.og_image) ||
        base.seo.og_image ||
        'https://whatypie.in/public/assets/whatypie-og-image.png',
      robots_index: Boolean(incoming.seo.robots_index ?? base.seo.robots_index),
      active_homepage: incoming.seo.active_homepage === 'legacy' ? 'legacy' : 'product',
    };
  }

  if (incoming.announcement && typeof incoming.announcement === 'object') {
    base.announcement = {
      enabled: Boolean(incoming.announcement.enabled),
      text: cleanText(incoming.announcement.text, 180),
      url: cleanUrl(incoming.announcement.url),
      starts_at: cleanText(incoming.announcement.starts_at, 40),
      ends_at: cleanText(incoming.announcement.ends_at, 40),
    };
  }

  if (Array.isArray(incoming.sections)) {
    const known = new Map(base.sections.map((s) => [s.id, s]));
    const next = [];
    for (const row of incoming.sections) {
      if (!row || typeof row !== 'object' || !known.has(row.id)) continue;
      next.push({
        id: row.id,
        enabled: Boolean(row.enabled),
        eyebrow: cleanText(row.eyebrow, 120),
        heading: cleanText(row.heading, 160),
        subheading: cleanMultiline(row.subheading, 400),
      });
      known.delete(row.id);
    }
    for (const remaining of known.values()) next.push(remaining);
    base.sections = next;
  }

  if (incoming.hero && typeof incoming.hero === 'object') {
    const cards = Array.isArray(incoming.hero.cards)
      ? incoming.hero.cards
          .filter((c) => c && cleanText(c.title, 80))
          .slice(0, 3)
          .map((c) => ({
            title: cleanText(c.title, 80),
            text: cleanText(c.text, 120),
          }))
      : base.hero.cards;
    base.hero = {
      primary_label: cleanText(incoming.hero.primary_label ?? base.hero.primary_label, 40),
      primary_url: cleanUrl(incoming.hero.primary_url),
      secondary_label: cleanText(incoming.hero.secondary_label ?? base.hero.secondary_label, 40),
      secondary_url: cleanUrl(incoming.hero.secondary_url),
      microcopy: cleanText(incoming.hero.microcopy ?? base.hero.microcopy, 180),
      image: cleanUrl(incoming.hero.image),
      image_alt: cleanText(incoming.hero.image_alt ?? base.hero.image_alt, 180),
      image_width: Number(incoming.hero.image_width) || base.hero.image_width || 1280,
      image_height: Number(incoming.hero.image_height) || base.hero.image_height || 680,
      cards,
    };
  }

  if (incoming.pricing && typeof incoming.pricing === 'object') {
    base.pricing = {
      tax_note: cleanText(incoming.pricing.tax_note ?? base.pricing.tax_note, 240),
      meta_note: cleanText(incoming.pricing.meta_note ?? base.pricing.meta_note, 300),
    };
  }

  if (incoming.bridge && typeof incoming.bridge === 'object') {
    base.bridge = {
      label: cleanText(incoming.bridge.label ?? base.bridge.label, 60),
      url: cleanUrl(incoming.bridge.url),
    };
  }

  if (incoming.final && typeof incoming.final === 'object') {
    base.final = {
      primary_label: cleanText(incoming.final.primary_label ?? base.final.primary_label, 40),
      primary_url: cleanUrl(incoming.final.primary_url),
      secondary_label: cleanText(incoming.final.secondary_label ?? base.final.secondary_label, 40),
      secondary_url: cleanUrl(incoming.final.secondary_url),
    };
  }

  if (Array.isArray(incoming.logos)) {
    base.logos = incoming.logos
      .filter((i) => i && (cleanText(i.name, 80) || cleanText(i.image, 200)))
      .map((i) => ({
        name: cleanText(i.name, 80),
        image: cleanText(i.image, 250),
        url: cleanUrl(i.url),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.stats)) {
    base.stats = incoming.stats
      .filter((i) => i && cleanText(i.value, 40))
      .map((i) => ({
        value: cleanText(i.value, 40),
        label: cleanText(i.label, 80),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.problems)) {
    base.problems = incoming.problems
      .filter((i) => i && cleanText(i.title, 80))
      .map((i) => ({
        title: cleanText(i.title, 80),
        body: cleanMultiline(i.body, 400),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.features)) {
    base.features = incoming.features
      .filter((i) => i && (cleanText(i.title, 80) || cleanText(i.h3, 120)))
      .map((i) => ({
        title: cleanText(i.title, 80),
        h3: cleanText(i.h3, 120),
        body: cleanMultiline(i.body, 400),
        bullets: Array.isArray(i.bullets)
          ? i.bullets.map((b) => cleanText(b, 160)).filter(Boolean)
          : [],
        image: cleanText(i.image, 250),
        alt: cleanText(i.alt, 180),
        link: cleanUrl(i.link),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.steps)) {
    base.steps = incoming.steps
      .filter((i) => i && cleanText(i.title, 80))
      .map((i) => ({
        title: cleanText(i.title, 80),
        body: cleanMultiline(i.body, 400),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.industries)) {
    base.industries = incoming.industries
      .filter((i) => i && cleanText(i.title, 80))
      .map((i) => ({
        title: cleanText(i.title, 80),
        body: cleanMultiline(i.body, 300),
        url: cleanUrl(i.url),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.integrations)) {
    base.integrations = incoming.integrations
      .filter((i) => i && cleanText(i.name, 80))
      .map((i) => ({
        name: cleanText(i.name, 80),
        detail: cleanMultiline(i.detail, 240),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.testimonials)) {
    base.testimonials = incoming.testimonials
      .filter((i) => i && cleanMultiline(i.quote, 500) && cleanText(i.name, 80))
      .map((i) => ({
        quote: cleanMultiline(i.quote, 500),
        name: cleanText(i.name, 80),
        role: cleanText(i.role, 80),
        company: cleanText(i.company, 80),
        metric: cleanText(i.metric, 80),
        url: cleanUrl(i.url),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.trust)) {
    base.trust = incoming.trust
      .filter((i) => i && cleanText(i.title, 80))
      .map((i) => ({
        title: cleanText(i.title, 80),
        body: cleanMultiline(i.body, 400),
        visible: i.visible !== false,
      }));
  }

  if (Array.isArray(incoming.faqs)) {
    base.faqs = incoming.faqs
      .filter((i) => i && cleanText(i.question, 180))
      .map((i) => ({
        question: cleanText(i.question, 180),
        answer: cleanHtml(i.answer, 1200),
        visible: i.visible !== false,
      }));
  }

  return base;
};

const previewSecret = () =>
  process.env.MARKETING_CACHE_PURGE_SECRET ||
  process.env.JWT_SECRET ||
  'whatypie-marketing-preview';

export const createPreviewToken = (ttlSeconds = 3600) => {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = crypto
    .createHmac('sha256', previewSecret())
    .update(String(exp))
    .digest('hex');
  return `${exp}.${sig}`;
};

export const verifyPreviewToken = (token) => {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [expStr, sig] = token.split('.');
  const exp = Number.parseInt(expStr, 10);
  if (!exp || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto
    .createHmac('sha256', previewSecret())
    .update(String(exp))
    .digest('hex');
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
