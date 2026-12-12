import mongoose from 'mongoose';
import { MarketingWebsite, MarketingBlog, MarketingLead } from '../models/index.js';
import {
  cleanHtml,
  cleanMultiline,
  cleanText,
  cleanUrl,
  cleanWebsiteDocument,
  createPreviewToken,
  defaultWebsiteDocument,
  verifyPreviewToken,
} from '../utils/marketing-website-defaults.js';
import { normalizeUploadPath, toWebUploadPath } from '../utils/upload-path.js';

const SITE_KEY = 'whatypie-in';
const MAX_REVISIONS = 20;

const WINDOW_MS = 60_000;
const MAX_PUBLIC_HITS = 120;
const publicHits = new Map();

const rateLimited = (ip) => {
  const now = Date.now();
  const recent = (publicHits.get(ip) || []).filter((stamp) => now - stamp < WINDOW_MS);
  if (recent.length >= MAX_PUBLIC_HITS) {
    publicHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  publicHits.set(ip, recent);
  return false;
};

const getWebsiteUrl = () =>
  (process.env.MARKETING_WEBSITE_URL || 'https://whatypie.in').replace(/\/$/, '');

const resolveWebsitePurgeUrl = () => {
  if (process.env.MARKETING_WEBSITE_PURGE_URL) {
    return process.env.MARKETING_WEBSITE_PURGE_URL;
  }
  if (process.env.MARKETING_CACHE_PURGE_URL) {
    return process.env.MARKETING_CACHE_PURGE_URL.replace(
      /\/internal\/purge-plans-cache\/?$/i,
      '/internal/purge-website-cache'
    );
  }
  return `${getWebsiteUrl()}/internal/purge-website-cache`;
};

export const notifyMarketingWebsitePurge = async () => {
  const url = resolveWebsitePurgeUrl();
  const secret = process.env.MARKETING_CACHE_PURGE_SECRET;
  if (!url || !secret) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'X-Purge-Secret': secret },
      signal: AbortSignal.timeout(3000),
    });
  } catch (error) {
    console.error('Marketing website cache purge failed:', error.message);
  }
};

const ensureWebsiteDoc = async () => {
  let doc = await MarketingWebsite.findOne({ key: SITE_KEY });
  if (!doc) {
    const initial = defaultWebsiteDocument();
    doc = await MarketingWebsite.create({
      key: SITE_KEY,
      draft: initial,
      published: initial,
      revisions: [],
    });
  }
  return doc;
};

const makeSlug = async (title, excludeId = null) => {
  const base =
    cleanText(title, 160)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || `post-${Date.now()}`;
  const query = { slug: base, deleted_at: null };
  if (excludeId) query._id = { $ne: excludeId };
  const exists = await MarketingBlog.exists(query);
  return exists ? `${base}-${Date.now().toString().slice(-5)}` : base;
};

// ─── Public Endpoints (consumed by whatypie-marketing PHP site) ─────────────

export const getPublicWebsite = async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ success: false, message: 'Too many requests' });
  }

  try {
    const doc = await ensureWebsiteDoc();
    const wantsPreview = req.query.preview === '1';
    if (wantsPreview) {
      if (!verifyPreviewToken(req.query.token)) {
        return res.status(403).json({ success: false, message: 'Invalid or expired preview token' });
      }
      res.set('Cache-Control', 'no-store');
      return res.status(200).json({
        success: true,
        preview: true,
        document: doc.draft,
        updated_at: doc.updated_at,
      });
    }

    res.set('Cache-Control', 'public, max-age=120');
    return res.status(200).json({
      success: true,
      preview: false,
      document: doc.published,
      updated_at: doc.updated_at,
    });
  } catch (error) {
    console.error('Error fetching public marketing website:', error);
    return res.status(500).json({ success: false, message: 'Website config temporarily unavailable' });
  }
};

export const getPublicWebsiteBlogs = async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ success: false, message: 'Too many requests' });
  }

  try {
    const posts = await MarketingBlog.find({ status: 'published', deleted_at: null })
      .sort({ created_at: -1 })
      .limit(100)
      .lean();

    res.set('Cache-Control', 'public, max-age=120');
    return res.status(200).json({
      success: true,
      posts: posts.map((p) => ({
        id: String(p._id),
        title: p.title,
        slug: p.slug,
        excerpt: p.excerpt,
        content: p.content,
        featured_image: p.featured_image,
        media: p.media || [],
        status: p.status,
        author_name: p.author_name || 'WhatyPie Team',
        created_at: p.created_at,
        updated_at: p.updated_at,
      })),
    });
  } catch (error) {
    console.error('Error fetching public blogs:', error);
    return res.status(500).json({ success: false, message: 'Failed to load blog posts' });
  }
};

export const getPublicWebsiteBlogBySlug = async (req, res) => {
  try {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const post = await MarketingBlog.findOne({ slug, status: 'published', deleted_at: null }).lean();
    if (!post) {
      return res.status(404).json({ success: false, message: 'Post not found' });
    }

    const related = await MarketingBlog.find({
      _id: { $ne: post._id },
      status: 'published',
      deleted_at: null,
    })
      .sort({ created_at: -1 })
      .limit(3)
      .lean();

    return res.status(200).json({
      success: true,
      post: {
        id: String(post._id),
        title: post.title,
        slug: post.slug,
        excerpt: post.excerpt,
        content: post.content,
        featured_image: post.featured_image,
        media: post.media || [],
        status: post.status,
        author_name: post.author_name || 'WhatyPie Team',
        created_at: post.created_at,
        updated_at: post.updated_at,
      },
      related: related.map((r) => ({
        id: String(r._id),
        title: r.title,
        slug: r.slug,
        excerpt: r.excerpt,
        featured_image: r.featured_image,
        created_at: r.created_at,
      })),
    });
  } catch (error) {
    console.error('Error fetching public blog post:', error);
    return res.status(500).json({ success: false, message: 'Failed to load blog post' });
  }
};

export const submitPublicWebsiteLead = async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ success: false, message: 'Too many requests' });
  }

  const secret = process.env.MARKETING_CACHE_PURGE_SECRET;
  const given = req.get('X-Marketing-Secret') || '';
  if (secret && given !== secret) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  try {
    const type = req.body.type === 'contact' ? 'contact' : 'booking';
    const name = cleanText(req.body.name || req.body.full_name, 120);
    const email = cleanText(req.body.email || req.body.work_email, 160).toLowerCase();
    const phone = cleanText(req.body.phone || req.body.phone_number, 40);
    const company = cleanText(req.body.company || req.body.company_name, 120);
    const website = cleanUrl(req.body.website);
    const subject = cleanText(req.body.subject, 200);
    const message = cleanMultiline(req.body.message || req.body.what_you_need, 2000);
    const selected_plan = cleanText(req.body.selected_plan, 120);

    if (!name || !email) {
      return res.status(400).json({ success: false, message: 'Name and email are required' });
    }

    const lead = await MarketingLead.create({
      type,
      name,
      email,
      phone,
      company,
      website,
      subject,
      message,
      selected_plan,
      status: 'pending',
      source: cleanText(req.body.source || 'whatypie.in', 80),
    });

    return res.status(201).json({ success: true, data: { id: lead._id } });
  } catch (error) {
    console.error('Error saving website lead:', error);
    return res.status(500).json({ success: false, message: 'Failed to save lead' });
  }
};

// ─── Admin Endpoints (consumed by Wapto-admin) ─────────────────────────────

export const getAdminWebsite = async (req, res) => {
  try {
    const doc = await ensureWebsiteDoc();
    const dirty = JSON.stringify(doc.draft) !== JSON.stringify(doc.published);
    const previewToken = createPreviewToken(3600);
    const websiteUrl = getWebsiteUrl();

    return res.status(200).json({
      success: true,
      data: {
        draft: doc.draft,
        published: doc.published,
        dirty,
        revisions: (doc.revisions || []).slice().reverse().slice(0, 10).map((r) => ({
          id: r._id,
          admin_id: r.admin_id,
          admin_name: r.admin_name || 'Admin',
          created_at: r.created_at,
        })),
        website_url: websiteUrl,
        preview_url: `${websiteUrl}/product?preview=1&token=${encodeURIComponent(previewToken)}`,
        updated_at: doc.updated_at,
      },
    });
  } catch (error) {
    console.error('Error getting admin website:', error);
    return res.status(500).json({ success: false, message: 'Failed to load website settings' });
  }
};

export const updateAdminWebsiteDraft = async (req, res) => {
  try {
    const doc = await ensureWebsiteDoc();
    const cleaned = cleanWebsiteDocument(req.body, doc.draft);

    doc.draft = cleaned;
    doc.updated_by = req.user?._id || null;
    doc.markModified('draft');
    await doc.save();

    const dirty = JSON.stringify(doc.draft) !== JSON.stringify(doc.published);
    return res.status(200).json({
      success: true,
      message: 'Draft saved',
      data: {
        draft: doc.draft,
        dirty,
        updated_at: doc.updated_at,
      },
    });
  } catch (error) {
    console.error('Error updating website draft:', error);
    return res.status(500).json({ success: false, message: 'Failed to save draft' });
  }
};

export const publishAdminWebsite = async (req, res) => {
  try {
    const doc = await ensureWebsiteDoc();

    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
      doc.draft = cleanWebsiteDocument(req.body, doc.draft);
      doc.markModified('draft');
    }

    const revisions = Array.isArray(doc.revisions) ? [...doc.revisions] : [];
    revisions.push({
      payload: doc.published,
      admin_id: req.user?._id || null,
      admin_name: req.user?.name || req.user?.email || 'Admin',
      created_at: new Date(),
    });
    doc.revisions = revisions.slice(-MAX_REVISIONS);
    doc.published = JSON.parse(JSON.stringify(doc.draft));
    doc.updated_by = req.user?._id || null;
    doc.markModified('published');
    doc.markModified('revisions');
    await doc.save();

    await notifyMarketingWebsitePurge();

    return res.status(200).json({
      success: true,
      message: 'Published to live website',
      data: {
        draft: doc.draft,
        published: doc.published,
        dirty: false,
        revisions: doc.revisions.slice().reverse().slice(0, 10).map((r) => ({
          id: r._id,
          admin_id: r.admin_id,
          admin_name: r.admin_name || 'Admin',
          created_at: r.created_at,
        })),
      },
    });
  } catch (error) {
    console.error('Error publishing website:', error);
    return res.status(500).json({ success: false, message: 'Failed to publish website' });
  }
};

export const revertAdminWebsite = async (req, res) => {
  try {
    const doc = await ensureWebsiteDoc();
    if (!Array.isArray(doc.revisions) || doc.revisions.length === 0) {
      return res.status(400).json({ success: false, message: 'No previous publish revision to revert to' });
    }

    const revisions = [...doc.revisions];
    const latest = revisions.pop();
    const restored = cleanWebsiteDocument(latest.payload, defaultWebsiteDocument());

    doc.revisions = revisions;
    doc.published = restored;
    doc.draft = JSON.parse(JSON.stringify(restored));
    doc.updated_by = req.user?._id || null;
    doc.markModified('published');
    doc.markModified('draft');
    doc.markModified('revisions');
    await doc.save();

    await notifyMarketingWebsitePurge();

    return res.status(200).json({
      success: true,
      message: 'Reverted to previous published version',
      data: {
        draft: doc.draft,
        published: doc.published,
        dirty: false,
        revisions: doc.revisions.slice().reverse().slice(0, 10).map((r) => ({
          id: r._id,
          admin_id: r.admin_id,
          admin_name: r.admin_name || 'Admin',
          created_at: r.created_at,
        })),
      },
    });
  } catch (error) {
    console.error('Error reverting website:', error);
    return res.status(500).json({ success: false, message: 'Failed to revert website' });
  }
};

export const uploadWebsiteImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No image file provided' });
    }
    const raw = normalizeUploadPath(req.file.path) || toWebUploadPath(req.file.path);
    let imageUrl = raw;
    if (raw && raw.startsWith('/uploads/')) {
      const origin = (
        process.env.API_PUBLIC_URL ||
        process.env.APP_URL ||
        `${req.protocol}://${req.get('host')}`
      ).replace(/\/$/, '');
      imageUrl = `${origin}${raw}`;
    }

    return res.status(200).json({
      success: true,
      message: 'Image uploaded successfully',
      imageUrl,
    });
  } catch (error) {
    console.error('Error uploading marketing image:', error);
    return res.status(500).json({ success: false, message: 'Failed to upload image' });
  }
};

// ─── Admin Blog CRUD ────────────────────────────────────────────────────────

export const listAdminBlogs = async (req, res) => {
  try {
    const filter = { deleted_at: null };
    if (req.query.status && ['draft', 'published'].includes(req.query.status)) {
      filter.status = req.query.status;
    }
    if (req.query.search) {
      const q = String(req.query.search).trim();
      filter.$or = [
        { title: { $regex: q, $options: 'i' } },
        { excerpt: { $regex: q, $options: 'i' } },
      ];
    }
    const posts = await MarketingBlog.find(filter).sort({ created_at: -1 }).lean();
    return res.status(200).json({ success: true, data: posts });
  } catch (error) {
    console.error('Error listing marketing blogs:', error);
    return res.status(500).json({ success: false, message: 'Failed to list blog posts' });
  }
};

export const createAdminBlog = async (req, res) => {
  try {
    const title = cleanText(req.body.title, 200);
    const excerpt = cleanText(req.body.excerpt, 300);
    const content = String(req.body.content || '').trim();
    const status = req.body.status === 'published' ? 'published' : 'draft';
    const featured_image = cleanUrl(req.body.featured_image) || null;
    const author_name = cleanText(req.body.author_name || req.user?.name || 'WhatyPie Team', 80);

    if (!title || !excerpt || !content) {
      return res.status(400).json({ success: false, message: 'Title, excerpt, and content are required' });
    }

    const slug = req.body.slug ? await makeSlug(req.body.slug) : await makeSlug(title);
    const post = await MarketingBlog.create({
      title,
      slug,
      excerpt,
      content,
      featured_image,
      status,
      author_name,
      created_by: req.user?._id || null,
    });

    if (status === 'published') {
      await notifyMarketingWebsitePurge();
    }

    return res.status(201).json({ success: true, message: 'Blog post created', data: post });
  } catch (error) {
    console.error('Error creating marketing blog:', error);
    return res.status(500).json({ success: false, message: 'Failed to create blog post' });
  }
};

export const updateAdminBlog = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid blog ID' });
    }
    const post = await MarketingBlog.findOne({ _id: id, deleted_at: null });
    if (!post) {
      return res.status(404).json({ success: false, message: 'Blog post not found' });
    }

    if (req.body.title !== undefined) post.title = cleanText(req.body.title, 200);
    if (req.body.excerpt !== undefined) post.excerpt = cleanText(req.body.excerpt, 300);
    if (req.body.content !== undefined) post.content = String(req.body.content || '').trim();
    if (req.body.status !== undefined) {
      post.status = req.body.status === 'published' ? 'published' : 'draft';
    }
    if (req.body.featured_image !== undefined) {
      post.featured_image = cleanUrl(req.body.featured_image) || null;
    }
    if (req.body.slug !== undefined && String(req.body.slug).trim()) {
      post.slug = await makeSlug(req.body.slug, post._id);
    }

    await post.save();
    await notifyMarketingWebsitePurge();

    return res.status(200).json({ success: true, message: 'Blog post updated', data: post });
  } catch (error) {
    console.error('Error updating marketing blog:', error);
    return res.status(500).json({ success: false, message: 'Failed to update blog post' });
  }
};

export const deleteAdminBlog = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid blog ID' });
    }
    const post = await MarketingBlog.findOne({ _id: id, deleted_at: null });
    if (!post) {
      return res.status(404).json({ success: false, message: 'Blog post not found' });
    }
    post.deleted_at = new Date();
    await post.save();
    await notifyMarketingWebsitePurge();

    return res.status(200).json({ success: true, message: 'Blog post deleted' });
  } catch (error) {
    console.error('Error deleting marketing blog:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete blog post' });
  }
};

// ─── Admin Leads / Demo Bookings ────────────────────────────────────────────

export const listAdminLeads = async (req, res) => {
  try {
    const filter = { deleted_at: null };
    if (req.query.type && ['booking', 'contact'].includes(req.query.type)) {
      filter.type = req.query.type;
    }
    if (req.query.status && ['pending', 'contacted', 'scheduled', 'replied', 'archived'].includes(req.query.status)) {
      filter.status = req.query.status;
    }
    if (req.query.search) {
      const q = String(req.query.search).trim();
      filter.$or = [
        { name: { $regex: q, $options: 'i' } },
        { email: { $regex: q, $options: 'i' } },
        { phone: { $regex: q, $options: 'i' } },
        { company: { $regex: q, $options: 'i' } },
      ];
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const [leads, total] = await Promise.all([
      MarketingLead.find(filter)
        .sort({ created_at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      MarketingLead.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        leads,
        pagination: {
          currentPage: page,
          totalPages: Math.max(1, Math.ceil(total / limit)),
          totalItems: total,
          itemsPerPage: limit,
        },
      },
    });
  } catch (error) {
    console.error('Error listing website leads:', error);
    return res.status(500).json({ success: false, message: 'Failed to load website leads' });
  }
};

export const updateAdminLead = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID' });
    }
    const lead = await MarketingLead.findOne({ _id: id, deleted_at: null });
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found' });
    }
    if (
      req.body.status &&
      ['pending', 'contacted', 'scheduled', 'replied', 'archived'].includes(req.body.status)
    ) {
      lead.status = req.body.status;
    }
    if (req.body.admin_notes !== undefined) {
      lead.admin_notes = cleanMultiline(req.body.admin_notes, 2000);
    }
    await lead.save();
    return res.status(200).json({ success: true, message: 'Lead updated', data: lead });
  } catch (error) {
    console.error('Error updating website lead:', error);
    return res.status(500).json({ success: false, message: 'Failed to update lead' });
  }
};

export const deleteAdminLead = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID' });
    }
    const lead = await MarketingLead.findOne({ _id: id, deleted_at: null });
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found' });
    }
    lead.deleted_at = new Date();
    await lead.save();
    return res.status(200).json({ success: true, message: 'Lead deleted' });
  } catch (error) {
    console.error('Error deleting website lead:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete lead' });
  }
};
