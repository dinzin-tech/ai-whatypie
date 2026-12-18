import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const DEFAULT_ABHAYA_API_BASE = 'https://abhaya-vastra-backend-16880379317.us-central1.run.app/api';
const DEFAULT_ABHAYA_STORE_URL = 'https://abhayavastra.store';
const CATALOG_CACHE_TTL_MS = 15 * 1000;
const STALE_CACHE_MAX_MS = 5 * 60 * 1000;
const API_FETCH_TIMEOUT_MS = 9000;
const CATALOG_MEDIA_DIR = path.join(process.cwd(), 'uploads', 'abhayavastra-catalog');
const FALLBACK_MEDIA_DIR = path.join(os.tmpdir(), 'whatypie-abhayavastra-catalog');

let cachedCatalog = null;
let cachedAt = 0;
let refreshInFlight = null;
let prewarmInFlight = false;
let sharpLoaderPromise = null;
const productDetailCache = new Map();

async function getSharp() {
  if (!sharpLoaderPromise) {
    sharpLoaderPromise = import('sharp')
      .then((m) => m.default || m)
      .catch(() => null);
  }
  return sharpLoaderPromise;
}

function truncateText(str, maxLen) {
  const s = String(str ?? '').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
}

export function formatInr(amount) {
  const num = Number(amount) || 0;
  const rounded = Math.round(num * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/\.00$/, '');
}

function formatPriceRowTitle(name, price, maxLen = 24) {
  const cleanName = String(name || 'Item').trim();
  const suffix = price !== undefined && price !== null && price !== '' ? ` ₹${formatInr(price)}` : '';
  if (cleanName.length + suffix.length <= maxLen) {
    return `${cleanName}${suffix}`;
  }
  const available = Math.max(4, maxLen - suffix.length - 1);
  return `${cleanName.slice(0, available).trimEnd()}…${suffix}`;
}

function hashImageKey(urlOrId) {
  return crypto.createHash('sha1').update(String(urlOrId)).digest('hex').slice(0, 16);
}

class AbhayaVastraCatalogService {
  constructor() {
    this.imageConverter = null;
  }

  getApiBase() {
    return String(process.env.ABHAYAVASTRA_API_BASE || DEFAULT_ABHAYA_API_BASE)
      .trim()
      .replace(/\/+$/, '');
  }

  getStoreUrl() {
    return String(process.env.ABHAYAVASTRA_STORE_URL || DEFAULT_ABHAYA_STORE_URL)
      .trim()
      .replace(/\/+$/, '');
  }

  getBridgeSecret() {
    return String(process.env.ABHAYAVASTRA_BRIDGE_SECRET || process.env.WHATSAPP_BRIDGE_SECRET || '').trim();
  }

  getBridgeHeaders(extra = {}) {
    const secret = this.getBridgeSecret();
    return {
      Accept: 'application/json',
      ...(secret ? { 'X-WhatsApp-Secret': secret } : {}),
      ...extra
    };
  }

  clearCache() {
    cachedCatalog = null;
    cachedAt = 0;
    refreshInFlight = null;
    productDetailCache.clear();
  }

  async resolveItemImageUrl(itemOrUrl) {
    const rawImage =
      typeof itemOrUrl === 'string'
        ? itemOrUrl
        : itemOrUrl?.image || itemOrUrl?.hoverImage || itemOrUrl?.multipleImages?.[0] || '';
    if (!rawImage || typeof rawImage !== 'string') {
      return '';
    }

    const trimmed = rawImage.trim();
    if (!trimmed) return '';

    // Already a WhatsApp-friendly HTTPS JPEG/PNG URL
    if (/^https?:\/\//i.test(trimmed) && !/\.webp(?:\?|$)/i.test(trimmed)) {
      return trimmed;
    }

    const fileStem =
      typeof itemOrUrl === 'object' && itemOrUrl?.id
        ? `p${String(itemOrUrl.id).replace(/[^a-zA-Z0-9_-]/g, '_')}_${hashImageKey(trimmed)}`
        : `img_${hashImageKey(trimmed)}`;

    let ext = 'jpg';
    let dataUriMatch = null;
    if (trimmed.startsWith('data:image/')) {
      dataUriMatch = trimmed.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,([\s\S]+)$/);
      if (!dataUriMatch) return '';
      if (dataUriMatch[1].toLowerCase() === 'png') ext = 'png';
    }

    const fileName = `${fileStem}.${ext}`;
    const primaryRelPath = `/uploads/abhayavastra-catalog/${fileName}`;
    const primaryAbsPath = path.join(CATALOG_MEDIA_DIR, fileName);
    const fallbackRelPath = `/tmp-abhayavastra-catalog/${fileName}`;
    const fallbackAbsPath = path.join(FALLBACK_MEDIA_DIR, fileName);

    try {
      for (const [absPath, relPath] of [
        [primaryAbsPath, primaryRelPath],
        [fallbackAbsPath, fallbackRelPath]
      ]) {
        if (fs.existsSync(absPath)) {
          const stats = fs.statSync(absPath);
          if (stats.size > 0) {
            return relPath;
          }
        }
      }

      let inputBuffer = null;
      let isWebp = false;
      let isJpgOrPng = false;

      if (dataUriMatch) {
        const subtype = dataUriMatch[1].toLowerCase();
        inputBuffer = Buffer.from(dataUriMatch[2].replace(/\s+/g, ''), 'base64');
        isWebp = subtype === 'webp';
        isJpgOrPng = subtype === 'jpeg' || subtype === 'jpg' || subtype === 'png';
      } else {
        const imgRes = await fetch(trimmed, {
          method: 'GET',
          signal: AbortSignal.timeout(API_FETCH_TIMEOUT_MS)
        });
        if (!imgRes.ok) {
          return '';
        }
        const arrayBuf = await imgRes.arrayBuffer();
        inputBuffer = Buffer.from(arrayBuf);
        const ct = String(imgRes.headers.get('content-type') || '').toLowerCase();
        isWebp = ct.includes('webp') || /\.webp(?:\?|$)/i.test(trimmed);
        isJpgOrPng = ct.includes('jpeg') || ct.includes('jpg') || ct.includes('png');
      }

      if (!inputBuffer || !inputBuffer.length) return '';

      let outputBuffer = null;
      if (isWebp) {
        if (typeof this.imageConverter === 'function') {
          outputBuffer = await this.imageConverter(inputBuffer);
        } else {
          const sharpFn = await getSharp();
          if (sharpFn) {
            outputBuffer = await sharpFn(inputBuffer).jpeg({ quality: 85 }).toBuffer();
          }
        }
      } else if (isJpgOrPng) {
        outputBuffer = inputBuffer;
      }

      if (!outputBuffer || !outputBuffer.length) {
        return '';
      }

      try {
        fs.mkdirSync(CATALOG_MEDIA_DIR, { recursive: true });
        fs.writeFileSync(primaryAbsPath, outputBuffer);
        return primaryRelPath;
      } catch {
        fs.mkdirSync(FALLBACK_MEDIA_DIR, { recursive: true });
        fs.writeFileSync(fallbackAbsPath, outputBuffer);
        return fallbackRelPath;
      }
    } catch (err) {
      console.warn(`[AbhayaCatalog] Failed to convert/cache image (${trimmed}):`, err.message);
      return '';
    }
  }

  async _fetchJson(url, headers = {}) {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache', ...headers },
      signal: AbortSignal.timeout(API_FETCH_TIMEOUT_MS)
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return res.json();
  }

  async _fetchAndCacheCatalogSnapshot() {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      const apiBase = this.getApiBase();
      const hasSecret = Boolean(this.getBridgeSecret());

      const [catsSettled, prodsSettled, bestSettled, newSettled, cfgSettled, bannerSettled, bridgeInfoSettled] =
        await Promise.allSettled([
          this._fetchJson(`${apiBase}/categories`),
          this._fetchJson(`${apiBase}/products`),
          this._fetchJson(`${apiBase}/best-sellers`),
          this._fetchJson(`${apiBase}/new-arrivals`),
          this._fetchJson(`${apiBase}/config`),
          this._fetchJson(`${apiBase}/banner`),
          hasSecret
            ? this._fetchJson(`${apiBase}/whatsapp/store-info`, this.getBridgeHeaders())
            : Promise.resolve(null)
        ]);

      if (prodsSettled.status !== 'fulfilled') {
        throw prodsSettled.reason || new Error('Failed to fetch Abhaya Vastra products');
      }

      const rawCategories =
        catsSettled.status === 'fulfilled' && Array.isArray(catsSettled.value?.data)
          ? catsSettled.value.data
          : [];
      const rawProducts = Array.isArray(prodsSettled.value?.data) ? prodsSettled.value.data : [];

      const bestIds = new Set(
        (bestSettled.status === 'fulfilled' && Array.isArray(bestSettled.value?.data)
          ? bestSettled.value.data
          : []
        ).map((p) => String(p.id))
      );
      const newIds = new Set(
        (newSettled.status === 'fulfilled' && Array.isArray(newSettled.value?.data)
          ? newSettled.value.data
          : []
        ).map((p) => String(p.id))
      );

      const cfgVal = cfgSettled.status === 'fulfilled' ? cfgSettled.value : {};
      const rawBanners =
        bannerSettled.status === 'fulfilled' && Array.isArray(bannerSettled.value)
          ? bannerSettled.value
          : Array.isArray(bannerSettled.value?.data)
            ? bannerSettled.value.data
            : [];
      const banners = rawBanners
        .filter((b) => b && b.is_active !== false && (b.mobile_image_url || b.image_url))
        .map((b) => ({
          id: String(b.id || '1'),
          title: String(b.title || '').replace(/\s+/g, ' ').trim(),
          subtitle: String(b.subtitle || '').replace(/\s+/g, ' ').trim(),
          button_text: String(b.button_text || '').trim(),
          image_url: String(b.image_url || '').trim(),
          mobile_image_url: String(b.mobile_image_url || '').trim()
        }));
      const bridgeVal = bridgeInfoSettled.status === 'fulfilled' ? bridgeInfoSettled.value : null;

      const catIdByName = new Map();
      for (const c of rawCategories) {
        if (c?.name) {
          catIdByName.set(String(c.name).trim().toLowerCase(), String(c.id));
        }
      }

      const items = rawProducts
        .filter((p) => {
          if (!p || p.customizable) return false;
          const price = Number(p.total_price ?? p.price);
          const stock = Number(p.total_stock ?? 0);
          return Number.isFinite(price) && price > 0 && stock > 0;
        })
        .map((p) => {
          const catName = String(p.category || 'Collection').trim();
          const catId = catIdByName.get(catName.toLowerCase()) || catName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const price = Math.round((Number(p.total_price ?? p.price) || 0) * 100) / 100;
          const variants = Array.isArray(p.variants) ? p.variants : [];
          const firstVar = variants[0] || {};
          const mrp = Number(firstVar.price) || price;
          const discountPct = Number(firstVar.discount) || 0;
          const colors = Array.isArray(p.colors) ? p.colors.filter(Boolean).map(String) : [];
          const sizes = Array.isArray(p.sizes) ? p.sizes.filter(Boolean).map(String) : [];
          const multiImgs = Array.isArray(p.multipleImages) ? p.multipleImages.filter(Boolean) : [];
          const primaryImg = p.image || multiImgs[0] || p.hoverImage || '';

          return {
            id: String(p.id),
            name: String(p.name || 'Product').trim(),
            description: String(p.description || '').trim(),
            price,
            mrp,
            discount_pct: discountPct,
            category_id: catId,
            category_name: catName,
            gender: String(p.gender || 'unisex'),
            default_color: String(p.color || colors[0] || ''),
            colors: colors.length ? colors : p.color ? [String(p.color)] : [],
            sizes: sizes.length ? sizes : p.is_combo ? [] : ['Free'],
            variants,
            is_combo: Boolean(p.is_combo),
            combo_type: p.combo_type || '',
            male_sizes: Array.isArray(p.male_sizes) ? p.male_sizes : [],
            female_sizes: Array.isArray(p.female_sizes) ? p.female_sizes : [],
            isBestseller: bestIds.has(String(p.id)),
            isNewArrival: newIds.has(String(p.id)),
            image: primaryImg,
            hoverImage: p.hoverImage || '',
            multipleImages: multiImgs,
            slug: String(p.slug || ''),
            total_stock: Number(p.total_stock ?? 0)
          };
        });

      const countByCatId = {};
      for (const item of items) {
        countByCatId[item.category_id] = (countByCatId[item.category_id] || 0) + 1;
      }

      const categories = rawCategories
        .map((c) => ({
          id: String(c.id),
          name: String(c.name || 'Category').trim(),
          slug: String(c.slug || ''),
          item_count: countByCatId[String(c.id)] || 0
        }))
        .filter((c) => c.item_count > 0);

      if (categories.length === 0 && items.length > 0) {
        const seen = new Map();
        for (const item of items) {
          if (!seen.has(item.category_id)) {
            seen.set(item.category_id, {
              id: item.category_id,
              name: item.category_name,
              slug: item.category_id,
              item_count: countByCatId[item.category_id] || 0
            });
          }
        }
        categories.push(...seen.values());
      }

      const shippingCharge = Number(bridgeVal?.shipping_charge ?? cfgVal?.shipping_charge ?? 0) || 0;
      const freeThresholdRaw = bridgeVal?.free_shipping_threshold ?? cfgVal?.free_shipping_threshold ?? null;
      const freeShippingThreshold =
        freeThresholdRaw !== null && freeThresholdRaw !== '' ? Number(freeThresholdRaw) : null;

      const snapshot = {
        ok: true,
        store_open: true,
        store_name: 'Abhaya Vastra',
        store_url: this.getStoreUrl(),
        shipping_charge: Math.max(0, shippingCharge),
        free_shipping_threshold: freeShippingThreshold,
        min_order_value: Number(bridgeVal?.min_order_value ?? cfgVal?.min_order_value ?? 0) || 0,
        payment_config: bridgeVal?.payment_config || null,
        banners,
        categories,
        items
      };

      cachedCatalog = snapshot;
      cachedAt = Date.now();
      this.prewarmCatalogImages(snapshot).catch(() => {});
      return snapshot;
    })().finally(() => {
      refreshInFlight = null;
    });

    return refreshInFlight;
  }

  async prewarmCatalogImages(snapshot) {
    if (prewarmInFlight) return;
    prewarmInFlight = true;
    try {
      const firstBanner = snapshot?.banners?.[0];
      if (firstBanner) {
        await this.resolveItemImageUrl({
          id: `banner_${firstBanner.id}`,
          image: firstBanner.mobile_image_url || firstBanner.image_url
        }).catch(() => '');
      }
      if (!snapshot?.items?.length) return;
      const top = [
        ...snapshot.items.filter((i) => i.isBestseller || i.isNewArrival),
        ...snapshot.items
      ];
      const unique = [];
      const seen = new Set();
      for (const it of top) {
        if (!seen.has(it.id) && it.image) {
          seen.add(it.id);
          unique.push(it);
        }
        if (unique.length >= 16) break;
      }
      for (let i = 0; i < unique.length; i += 4) {
        await Promise.all(unique.slice(i, i + 4).map((it) => this.resolveItemImageUrl(it).catch(() => '')));
      }
    } finally {
      prewarmInFlight = false;
    }
  }

  async getCatalogSnapshot(forceRefresh = false) {
    const ageMs = cachedCatalog ? Date.now() - cachedAt : Infinity;

    if (!forceRefresh && cachedCatalog && ageMs < CATALOG_CACHE_TTL_MS) {
      return cachedCatalog;
    }

    try {
      return await this._fetchAndCacheCatalogSnapshot();
    } catch (err) {
      if (cachedCatalog && ageMs < STALE_CACHE_MAX_MS) {
        console.warn('[AbhayaCatalog] Fetch failed, using recent fallback cache:', err.message);
        return cachedCatalog;
      }
      throw err;
    }
  }

  async getProductDetails(productId, snapshot = null) {
    const cleanId = String(productId || '').replace(/^av:item:/, '').trim();
    const cached = productDetailCache.get(cleanId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    try {
      const json = await this._fetchJson(`${this.getApiBase()}/products/${encodeURIComponent(cleanId)}`);
      if (json?.success && json?.data) {
        productDetailCache.set(cleanId, {
          data: json.data,
          expiresAt: Date.now() + CATALOG_CACHE_TTL_MS
        });
        return json.data;
      }
    } catch (err) {
      console.warn(`[AbhayaCatalog] Detail fetch failed for ${cleanId}:`, err.message);
    }

    const fallback = (snapshot?.items || []).find((it) => it.id === cleanId);
    return fallback || null;
  }

  getRecommendedItems(snapshot, limit = 8) {
    const items = snapshot?.items || [];
    const best = items.filter((it) => it.isBestseller);
    const arrivals = items.filter((it) => it.isNewArrival && !it.isBestseller);
    const picked = [];
    const seen = new Set();
    for (const group of [best, arrivals, items]) {
      for (const it of group) {
        if (!seen.has(it.id)) {
          seen.add(it.id);
          picked.push(it);
        }
        if (picked.length >= limit) break;
      }
      if (picked.length >= limit) break;
    }
    return picked;
  }

  buildCategoryListPage(snapshot, page = 0) {
    const categories = snapshot?.categories || [];
    const pageSize = 6; // Leave room for Bestsellers, New Arrivals, Under ₹599 + pagination within 10 rows
    const totalPages = Math.max(1, Math.ceil(categories.length / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const start = safePage * pageSize;
    const slice = categories.slice(start, start + pageSize);

    const rows = [
      {
        id: 'av:recs',
        title: truncateText('⭐ Bestsellers', 24),
        description: truncateText('Most loved styles & top rated picks', 72)
      },
      {
        id: 'av:new',
        title: truncateText('✨ New Arrivals', 24),
        description: truncateText('Latest sarees, graphic tees & vests', 72)
      },
      {
        id: 'av:deals',
        title: truncateText('🔥 Under ₹599', 24),
        description: truncateText('Budget-friendly tees, vests & accessories', 72)
      },
      ...slice.map((c) => ({
        id: `av:cat:${c.id}:0`,
        title: truncateText(c.name, 24),
        description: truncateText(`${c.item_count} style${c.item_count === 1 ? '' : 's'} in stock`, 72)
      }))
    ];

    if (safePage < totalPages - 1 && rows.length < 10) {
      rows.push({
        id: `av:cpage:${safePage + 1}`,
        title: 'More Categories ➡️',
        description: truncateText(`View categories ${start + slice.length + 1}–${categories.length}`, 72)
      });
    } else if (safePage > 0 && rows.length < 10) {
      rows.push({
        id: `av:cpage:${safePage - 1}`,
        title: '⬅️ Prev Categories',
        description: 'Return to previous categories'
      });
    }

    return {
      cat_page: safePage,
      cat_total_pages: totalPages,
      dynamic_list_items: rows.slice(0, 10)
    };
  }

  async buildSpecialListPayload(snapshot, mode = 'recs') {
    const allItems = snapshot?.items || [];
    let selected = [];
    let header = '⭐ Bestsellers';
    let previewCaptionPrefix = "⭐ *Abhaya Vastra Bestseller:*";

    if (mode === 'new') {
      selected = allItems.filter((it) => it.isNewArrival).slice(0, 9);
      if (!selected.length) selected = allItems.slice(0, 9);
      header = '✨ New Arrivals';
      previewCaptionPrefix = '✨ *New Arrival:*';
    } else if (mode === 'deals') {
      selected = allItems.filter((it) => it.price > 0 && it.price <= 599).slice(0, 9);
      if (!selected.length) selected = allItems.slice().sort((a, b) => a.price - b.price).slice(0, 9);
      header = '🔥 Value Picks Under ₹599';
      previewCaptionPrefix = '🔥 *Value Pick:*';
    } else {
      selected = this.getRecommendedItems(snapshot, 9);
    }

    let previewImage = '';
    let previewCaption = `${previewCaptionPrefix} Curated picks from Abhaya Vastra`;
    for (const item of selected) {
      const img = await this.resolveItemImageUrl(item);
      if (img) {
        previewImage = img;
        previewCaption = `${previewCaptionPrefix} *${item.name}* (₹${formatInr(item.price)})\n_${item.category_name}_`;
        break;
      }
    }

    const rows = selected.map((item) => ({
      id: `av:item:${item.id}`,
      title: formatPriceRowTitle(item.name, item.price, 24),
      description: truncateText(
        `₹${formatInr(item.price)} • ${item.category_name}${item.colors?.length ? ` • ${item.colors.slice(0, 3).join(', ')}` : ''}`,
        72
      )
    }));

    if (rows.length < 10) {
      rows.push({
        id: 'av:menu:0',
        title: '📂 All Categories',
        description: truncateText(`Browse all ${snapshot.categories.length} collections (${allItems.length} styles)`, 72)
      });
    }

    return {
      header,
      preview_image: previewImage,
      preview_caption: previewCaption,
      dynamic_list_items: rows.slice(0, 10)
    };
  }

  async buildWelcomeHeroPayload(snapshot) {
    const banners = Array.isArray(snapshot?.banners) ? snapshot.banners : [];
    for (const banner of banners) {
      const rawUrl = banner.mobile_image_url || banner.image_url;
      if (!rawUrl) continue;
      const img = await this.resolveItemImageUrl({
        id: `banner_${banner.id}`,
        image: rawUrl
      });
      if (img) {
        const captionParts = [];
        if (banner.title) captionParts.push(`✨ *${banner.title}*`);
        const rawSubtitle = String(banner.subtitle || '').trim();
        const cleanSubtitle =
          rawSubtitle && !/gender[\s-]*neutral/i.test(rawSubtitle)
            ? rawSubtitle
            : 'Festive & Everyday Styles for Men & Women — Up to 30% OFF';
        captionParts.push(`_${cleanSubtitle}_`);
        return {
          hero_image: img,
          hero_caption: captionParts.join('\n'),
          is_banner: true
        };
      }
    }

    const picks = this.getRecommendedItems(snapshot, 8);
    let heroImage = '';
    let heroCaption = '';
    for (const item of picks) {
      const img = await this.resolveItemImageUrl(item);
      if (img) {
        heroImage = img;
        heroCaption = `⭐ *Featured:* ${item.name} (₹${formatInr(item.price)})`;
        break;
      }
    }
    return { hero_image: heroImage, hero_caption: heroCaption, is_banner: false };
  }

  async buildCategoryItemsPage(snapshot, categoryId, page = 0) {
    const cleanCatId = String(categoryId || '').replace(/^av:cat:/, '').replace(/:\d+$/, '').trim();
    const category = (snapshot?.categories || []).find((c) => c.id === cleanCatId);
    const items = (snapshot?.items || []).filter((it) => it.category_id === cleanCatId);

    const pageSize = 7;
    const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const start = safePage * pageSize;
    const slice = items.slice(start, start + pageSize);

    let previewImage = '';
    for (const item of slice) {
      const img = await this.resolveItemImageUrl(item);
      if (img) {
        previewImage = img;
        break;
      }
    }

    const rows = slice.map((item) => ({
      id: `av:item:${item.id}`,
      title: formatPriceRowTitle(item.name, item.price, 24),
      description: truncateText(
        `₹${formatInr(item.price)}${item.colors?.length ? ` • ${item.colors.slice(0, 3).join('/')}` : ''}${item.sizes?.length ? ` • ${item.sizes.join('/')}` : ''}`,
        72
      )
    }));

    if (safePage < totalPages - 1) {
      rows.push({
        id: `av:ipage:${cleanCatId}:${safePage + 1}`,
        title: 'Next Styles ➡️',
        description: truncateText(`Show items ${start + slice.length + 1}–${items.length}`, 72)
      });
    }
    if (safePage > 0) {
      rows.push({
        id: `av:ipage:${cleanCatId}:${safePage - 1}`,
        title: '⬅️ Prev Styles',
        description: `Go back to page ${safePage}`
      });
    }
    rows.push({
      id: 'av:menu:0',
      title: '⬅️ All Categories',
      description: 'Browse another collection'
    });

    const catName = category?.name || items[0]?.category_name || 'Collection';
    const captionLines = slice.map(
      (it, idx) => `${start + idx + 1}. *${it.name}* — ₹${formatInr(it.price)}`
    );
    const categoryItemsCaption =
      `✨ *${catName}* (Page ${safePage + 1}/${totalPages})\n\n` +
      captionLines.join('\n') +
      `\n\nTap *Choose Style* below to view photo, pick color/size & add to cart.`;

    return {
      category_is_valid: Boolean(category || items.length > 0),
      selected_category_id: cleanCatId,
      selected_category_name: catName,
      item_page: safePage,
      item_total_pages: totalPages,
      category_preview_image: previewImage,
      category_items_caption: categoryItemsCaption,
      dynamic_list_items: rows.slice(0, 10)
    };
  }

  async resolveSelectedItem(snapshot, itemId) {
    const cleanId = String(itemId || '').replace(/^av:item:/, '').trim();
    const baseItem = (snapshot?.items || []).find((it) => it.id === cleanId);
    if (!baseItem) {
      return { item_is_valid: false };
    }

    const detail = await this.getProductDetails(cleanId, snapshot);
    const colorsRaw = Array.isArray(detail?.colors) ? detail.colors : [];
    const colorChoices = [];
    for (const c of colorsRaw) {
      if (typeof c === 'string') {
        colorChoices.push({ id: null, color: c, images: [] });
      } else if (c && c.color) {
        colorChoices.push({
          id: c.id ?? null,
          color: String(c.color),
          images: Array.isArray(c.images) ? c.images.filter(Boolean) : []
        });
      }
    }
    if (!colorChoices.length && baseItem.colors?.length) {
      for (const c of baseItem.colors) {
        colorChoices.push({ id: null, color: c, images: [] });
      }
    }

    const variants = Array.isArray(detail?.variants) && detail.variants.length ? detail.variants : baseItem.variants || [];
    const sizes = Array.isArray(detail?.sizes) && detail.sizes.length ? detail.sizes : baseItem.sizes || [];
    const imageUrl = await this.resolveItemImageUrl(baseItem);

    return {
      item_is_valid: true,
      selected_item_id: baseItem.id,
      selected_item: baseItem.name,
      item_price: baseItem.price,
      item_mrp: baseItem.mrp,
      item_discount_pct: baseItem.discount_pct,
      item_description: baseItem.description || `${baseItem.category_name} • Premium Abhaya Vastra`,
      item_category_name: baseItem.category_name,
      item_image_url: imageUrl,
      colors: colorChoices,
      sizes,
      variants,
      is_combo: Boolean(detail?.is_combo ?? baseItem.is_combo),
      combo_type: detail?.combo_type || baseItem.combo_type || '',
      male_sizes: Array.isArray(detail?.male_sizes) && detail.male_sizes.length ? detail.male_sizes : baseItem.male_sizes || [],
      female_sizes: Array.isArray(detail?.female_sizes) && detail.female_sizes.length ? detail.female_sizes : baseItem.female_sizes || []
    };
  }

  async pickAddonSuggestion(snapshot, selectedItemId) {
    const items = snapshot?.items || [];
    const current = items.find((i) => i.id === String(selectedItemId));
    const currentIsAccessory = current && /accessor/i.test(current.category_name || '');

    const pool = currentIsAccessory
      ? items.filter((it) => it.id !== String(selectedItemId) && it.price <= 599)
      : items.filter((it) => it.id !== String(selectedItemId) && /accessor/i.test(it.category_name || ''));

    const preferred =
      pool.find((it) => it.price <= 199 && /wallet|headband/i.test(it.name)) ||
      pool[0] ||
      null;

    if (!preferred) {
      return {
        has_addon_suggestion: false,
        addon_id: '',
        addon_name: '',
        addon_price: '0',
        addon_image_url: '',
        addon_color: '',
        addon_size: ''
      };
    }

    const addonImageUrl = await this.resolveItemImageUrl(preferred);
    return {
      has_addon_suggestion: true,
      addon_id: preferred.id,
      addon_name: preferred.name,
      addon_price: formatInr(preferred.price),
      addon_image_url: addonImageUrl,
      addon_color: preferred.default_color || preferred.colors?.[0] || '',
      addon_size: preferred.sizes?.[0] || 'Free'
    };
  }

  makeCartLineId(productId, color = '', size = '', maleSize = '', femaleSize = '') {
    const sizeKey = maleSize || femaleSize ? `${maleSize || ''}/${femaleSize || ''}` : String(size || '').trim();
    return `${String(productId)}::${String(color || '').trim()}::${sizeKey}`;
  }

  normalizeCartItems(rawCart = []) {
    if (!Array.isArray(rawCart)) return [];
    const byKey = new Map();
    for (const raw of rawCart) {
      const productId = String(raw?.product_id || raw?.id || '').split('::')[0].trim();
      const name = String(raw?.name || '').trim();
      const price = Math.max(0, Number(raw?.price) || 0);
      const quantity = Math.max(1, parseInt(raw?.quantity, 10) || 1);
      const color = String(raw?.color || raw?.selectedColor || '').trim();
      const size = String(raw?.size || raw?.selectedSize || '').trim();
      const maleSize = String(raw?.male_size || '').trim();
      const femaleSize = String(raw?.female_size || '').trim();
      if (!productId || !name) continue;

      const lineId = this.makeCartLineId(productId, color, size, maleSize, femaleSize);
      if (byKey.has(lineId)) {
        const prev = byKey.get(lineId);
        prev.quantity += quantity;
        if (!prev.image_url && raw?.image_url) {
          prev.image_url = String(raw.image_url);
        }
      } else {
        byKey.set(lineId, {
          id: lineId,
          product_id: productId,
          name,
          price,
          quantity,
          color,
          size,
          is_combo: Boolean(raw?.is_combo),
          combo_type: String(raw?.combo_type || ''),
          male_size: maleSize,
          female_size: femaleSize,
          image_url: String(raw?.image_url || '')
        });
      }
    }
    return Array.from(byKey.values());
  }

  calculateOrderTotals(cartItems = [], storeConfig = {}, discount = 0) {
    const normalized = this.normalizeCartItems(cartItems);
    let subtotal = 0;
    let totalCount = 0;
    for (const it of normalized) {
      subtotal += it.price * it.quantity;
      totalCount += it.quantity;
    }
    subtotal = Math.round(subtotal * 100) / 100;
    const cleanDiscount = Math.min(subtotal, Math.max(0, Math.round((Number(discount) || 0) * 100) / 100));
    const baseShipping = Math.max(0, Number(storeConfig?.shipping_charge ?? 0) || 0);
    const threshold = storeConfig?.free_shipping_threshold;
    const qualifiesFree =
      threshold !== null && threshold !== undefined && threshold !== '' && subtotal >= Number(threshold);
    const shippingCharge = normalized.length === 0 || qualifiesFree ? 0 : baseShipping;
    const total = Math.max(0, Math.round((subtotal - cleanDiscount + shippingCharge) * 100) / 100);

    return {
      subtotal,
      discount: cleanDiscount,
      shipping_charge: shippingCharge,
      total,
      totalCount
    };
  }

  formatCartSummary(cartItems = [], storeConfig = {}, discount = 0) {
    const normalized = this.normalizeCartItems(cartItems);
    const totals = this.calculateOrderTotals(normalized, storeConfig, discount);
    const lines = [];

    normalized.forEach((item, idx) => {
      const lineTotal = item.price * item.quantity;
      const attrs = [
        item.color || '',
        item.is_combo && (item.male_size || item.female_size)
          ? `M:${item.male_size || '-'} / F:${item.female_size || '-'}`
          : item.size || ''
      ]
        .filter(Boolean)
        .join(', ');
      const attrSuffix = attrs ? ` (${attrs})` : '';
      lines.push(`${idx + 1}. *${item.name}*${attrSuffix} × ${item.quantity} — ₹${formatInr(lineTotal)}`);
    });

    let summary = '';
    for (let i = 0; i < lines.length; i++) {
      const candidate = summary ? `${summary}\n${lines[i]}` : lines[i];
      if (candidate.length > 560) {
        const remaining = lines.length - i;
        summary += `\n_...and ${remaining} more item${remaining > 1 ? 's' : ''} (shown at checkout)_`;
        break;
      }
      summary = candidate;
    }

    return {
      cart_items: normalized,
      cart_item_count: String(totals.totalCount),
      cart_summary: summary || '_No items in cart_',
      subtotal: totals.subtotal,
      discount: totals.discount,
      shipping_charge: totals.shipping_charge,
      order_total: formatInr(totals.total),
      total_number: totals.total
    };
  }

  mergeCartItems(existingCart = [], primaryItem = null, addonItem = null, storeConfig = {}) {
    const merged = this.normalizeCartItems(existingCart);
    const additions = [];
    if (primaryItem && (primaryItem.product_id || primaryItem.id) && primaryItem.name) {
      additions.push(primaryItem);
    }
    if (addonItem && (addonItem.product_id || addonItem.id) && addonItem.name) {
      additions.push(addonItem);
    }
    return this.formatCartSummary([...merged, ...additions], storeConfig);
  }

  getPublicBaseUrl() {
    const rawBase = String(
      process.env.APP_URL || process.env.BACKEND_URL || process.env.API_URL || process.env.SERVER_ADDR || ''
    )
      .trim()
      .replace(/\/+$/, '');
    const baseRoot = rawBase.endsWith('/api') ? rawBase.slice(0, -4) : rawBase;
    return /^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(baseRoot) ? baseRoot : '';
  }

  getPublicOrderBaseUrl() {
    const rawCustom = String(process.env.ABHAYAVASTRA_PUBLIC_BASE_URL || '')
      .trim()
      .replace(/\/+$/, '');
    const customRoot = rawCustom.endsWith('/api') ? rawCustom.slice(0, -4) : rawCustom;
    if (/^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(customRoot)) {
      return customRoot;
    }
    return this.getPublicBaseUrl();
  }

  toProxyMediaUrl(imgUrl) {
    const val = String(imgUrl || '').trim();
    if (!val) return '';
    if (val.startsWith('/uploads/abhayavastra-catalog/') || val.startsWith('/tmp-abhayavastra-catalog/')) {
      return `/api/abhayavastra/media/${path.basename(val)}`;
    }
    if (/^https?:\/\//i.test(val)) return val;
    return '';
  }

  getLocalCachedImagePath(fileName) {
    const safeName = path.basename(String(fileName || '').trim());
    if (!/^[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(safeName)) {
      return null;
    }
    const contentType = safeName.toLowerCase().endsWith('.png')
      ? 'image/png'
      : safeName.toLowerCase().endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    for (const dir of [CATALOG_MEDIA_DIR, FALLBACK_MEDIA_DIR]) {
      const absPath = path.join(dir, safeName);
      if (fs.existsSync(absPath)) {
        try {
          if (fs.statSync(absPath).size > 0) {
            return { absPath, contentType };
          }
        } catch {
          // try next dir
        }
      }
    }
    return null;
  }

  getIstGreetingBanner() {
    const istHour = new Date(Date.now() + 330 * 60 * 1000).getUTCHours();
    if (istHour < 12) return '☀️ *Good Morning from Abhaya Vastra!*';
    if (istHour < 16) return '✨ *Curated Styles Waiting For You*';
    if (istHour < 20) return '🌆 *Evening Wardrobe Refresh*';
    return '🌙 *Late-Night Shopping Made Effortless*';
  }
}

export default new AbhayaVastraCatalogService();
