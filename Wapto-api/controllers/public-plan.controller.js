import { Plan } from '../models/index.js';

const REGISTER_URL = process.env.APP_REGISTER_URL || 'https://app.whatypie.in/auth/register';
const WINDOW_MS = 60_000;
const MAX_HITS = 60;
const hits = new Map();

const limited = (ip) => {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((stamp) => now - stamp < WINDOW_MS);
    if (recent.length >= MAX_HITS) {
        hits.set(ip, recent);
        return true;
    }
    recent.push(now);
    hits.set(ip, recent);
    return false;
};

const cleanText = (value, max) => String(value || '').trim().slice(0, max);

const groupKey = (plan) => {
    const explicit = cleanText(plan.website_group, 80).toLowerCase();
    if (explicit) return explicit;
    return cleanText(plan.slug, 80).toLowerCase().replace(/-(monthly|yearly|lifetime|trial)$/i, '');
};

const limitsFrom = (features = {}) => {
    const limits = {};
    if (features.staff) limits.agents = features.staff;
    if (features.contacts) limits.contacts = features.contacts;
    if (features.campaigns) limits.campaigns = features.campaigns;
    if (features.bot_flow) limits.bot_flows = features.bot_flow;
    return limits;
};

const formatCount = (value, label) => {
    if (value === undefined || value === null) return null;
    if (value === 0) return `Unlimited ${label}`;
    return `${Number(value).toLocaleString('en-IN')} ${label}`;
};

const fallbackFeaturesFromPlan = (features = {}) => {
    const out = [];
    const numericMap = [
        ['conversations', 'conversations / month'],
        ['campaigns', 'broadcast campaigns'],
        ['bot_flow', 'chatbot flows'],
        ['ai_prompts', 'AI prompt credits'],
        ['template_bots', 'template bots'],
        ['appointment_bookings', 'appointment bookings'],
        ['kanban_funnels', 'pipeline funnels'],
    ];
    for (const [key, label] of numericMap) {
        const text = formatCount(features[key], label);
        if (text) out.push({ text, included: true });
    }
    const boolMap = [
        ['auto_replies', 'Automated keyword & AI replies'],
        ['rest_api', 'REST API access'],
        ['whatsapp_webhook', 'Webhooks & real-time events'],
        ['analytics', 'Delivery & conversion analytics'],
        ['priority_support', 'Priority support'],
    ];
    for (const [key, label] of boolMap) {
        if (features[key] === true) {
            out.push({ text: label, included: true });
        }
    }
    return out;
};

const publicFeatures = (plan) => {
    if (Array.isArray(plan?.website_features) && plan.website_features.length) {
        return plan.website_features
            .filter((feature) => feature && feature.text)
            .map((feature) => ({
                text: cleanText(feature.text, 160),
                included: feature.included !== false,
                ...(feature.tooltip ? { tooltip: cleanText(feature.tooltip, 200) } : {}),
            }));
    }
    return fallbackFeaturesFromPlan(plan?.features || {});
};

export const notifyMarketingCachePurge = async () => {
    const url = process.env.MARKETING_CACHE_PURGE_URL;
    const secret = process.env.MARKETING_CACHE_PURGE_SECRET;
    if (!url || !secret) return;
    try {
        await fetch(url, {
            method: 'POST',
            headers: { 'X-Purge-Secret': secret },
            signal: AbortSignal.timeout(2500),
        });
    } catch (error) {
        console.error('Marketing plans cache purge failed:', error.message);
    }
};

export const assignWebsiteFields = (plan, data) => {
    if (data.show_on_website !== undefined) plan.show_on_website = Boolean(data.show_on_website);
    if (data.website_group !== undefined) plan.website_group = cleanText(data.website_group, 80).toLowerCase();
    if (data.website_sort_order !== undefined) plan.website_sort_order = Number.parseInt(data.website_sort_order, 10) || 0;
    if (data.is_popular !== undefined) plan.is_popular = Boolean(data.is_popular);
    if (data.tagline !== undefined) plan.tagline = cleanText(data.tagline, 160);
    if (data.cta_label !== undefined) plan.cta_label = cleanText(data.cta_label, 60);
    if (data.cta_url !== undefined) plan.cta_url = cleanText(data.cta_url, 300);
    if (data.is_custom_price !== undefined) plan.is_custom_price = Boolean(data.is_custom_price);
    if (data.website_features !== undefined) {
        const list = Array.isArray(data.website_features) ? data.website_features : [];
        plan.website_features = list
            .slice(0, 30)
            .map((feature) => ({
                text: cleanText(feature?.text, 160),
                included: feature?.included !== false,
                tooltip: cleanText(feature?.tooltip, 200),
            }))
            .filter((feature) => feature.text);
    }
};

export const enforceSinglePopular = async (planId) => {
    await Plan.updateMany(
        { _id: { $ne: planId }, is_popular: true, deleted_at: null },
        { $set: { is_popular: false } }
    );
};

const currencySymbolFor = (code, explicit) => {
    if (explicit) return explicit;
    const map = { INR: '₹', USD: '$', EUR: '€', GBP: '£' };
    return map[String(code || 'INR').toUpperCase()] || `${code} `;
};

const shapeGroup = (key, docs) => {
    const monthly = docs.find((plan) => plan.billing_cycle === 'monthly');
    const yearly = docs.find((plan) => plan.billing_cycle === 'yearly');
    const lifetime = docs.find((plan) => plan.billing_cycle === 'lifetime');
    const trialPlan = docs.find((plan) => plan.billing_cycle === 'free Trial');
    const primary = monthly || yearly || lifetime || trialPlan || docs[0];
    const currency = primary.currency?.code || yearly?.currency?.code || 'INR';
    const currencySymbol = currencySymbolFor(currency, primary.currency?.symbol || yearly?.currency?.symbol);
    const slug = primary.slug || key;
    const custom = docs.some((plan) => plan.is_custom_price);
    const ctaUrl = custom
        ? (primary.cta_url || '')
        : (primary.cta_url || `${REGISTER_URL}?plan=${encodeURIComponent(slug)}`);
    const trial = Math.max(...docs.map((plan) => Number(plan.trial_days) || 0));
    const oneTimePrice = !monthly && !yearly && lifetime && !lifetime.is_custom_price ? lifetime.price : null;
    const freeTrialPrice = !monthly && !yearly && !lifetime && trialPlan ? Number(trialPlan.price || 0) : null;

    return {
        slug,
        name: primary.name,
        tagline: primary.tagline || primary.description || '',
        billing_cycle: primary.billing_cycle,
        price_monthly: monthly && !monthly.is_custom_price ? monthly.price : freeTrialPrice,
        price_yearly: yearly && !yearly.is_custom_price ? yearly.price : null,
        price_one_time: oneTimePrice,
        currency,
        currency_symbol: currencySymbol,
        is_custom_price: custom,
        is_popular: docs.some((plan) => plan.is_popular),
        trial_days: trial > 0 ? trial : null,
        limits: limitsFrom(primary.features || {}),
        features: publicFeatures(primary).length ? publicFeatures(primary) : publicFeatures(yearly || {}),
        cta: {
            label: primary.cta_label || (primary.is_custom_price ? 'Book a demo' : 'Start free trial'),
            url: primary.is_custom_price && primary.cta_url ? primary.cta_url : ctaUrl,
        },
        sort: Math.min(...docs.map((plan) => Number(plan.website_sort_order) || 0)),
        updated_at: docs.reduce((latest, plan) => {
            const stamp = new Date(plan.updated_at || 0).getTime();
            return stamp > latest ? stamp : latest;
        }, 0),
    };
};

export const getPublicPlans = async (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    if (limited(ip)) {
        return res.status(429).json({ success: false, message: 'Too many requests' });
    }

    try {
        const plans = await Plan.find({
            show_on_website: true,
            is_active: true,
            deleted_at: null,
        })
            .populate('currency', 'code symbol')
            .sort({ website_sort_order: 1, price: 1 })
            .lean();

        const groups = new Map();
        for (const plan of plans) {
            const key = groupKey(plan);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(plan);
        }

        const shaped = [...groups.entries()]
            .map(([key, docs]) => shapeGroup(key, docs))
            .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));

        let popularSeen = false;
        const publicPlans = shaped.map((plan) => {
            const isPopular = plan.is_popular && !popularSeen;
            if (isPopular) popularSeen = true;
            const { sort, updated_at, ...rest } = plan;
            return { ...rest, is_popular: isPopular, updated_at };
        });

        const updatedAt = publicPlans.reduce((latest, plan) => Math.max(latest, plan.updated_at || 0), 0);

        res.set('Cache-Control', 'public, max-age=300');
        res.set('Access-Control-Allow-Origin', allowedOrigin(req.get('origin')));
        return res.status(200).json({
            currency: publicPlans.find((plan) => plan.currency)?.currency || 'INR',
            tax_note: 'Prices exclude 18% GST',
            meta_charges_note: 'WhatsApp conversation and message charges from Meta are billed separately at Meta’s rates.',
            updated_at: updatedAt ? new Date(updatedAt).toISOString() : new Date().toISOString(),
            plans: publicPlans.map(({ updated_at, ...plan }) => plan),
        });
    } catch (error) {
        console.error('Error retrieving public plans:', error);
        return res.status(500).json({ success: false, message: 'Plans are temporarily unavailable' });
    }
};

const allowedOrigin = (origin) => {
    const allowed = ['https://whatypie.in', 'https://www.whatypie.in'];
    if (origin && allowed.includes(origin)) return origin;
    return 'https://whatypie.in';
};
