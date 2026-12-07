import fs from 'fs';
import os from 'os';
import path from 'path';

const FIVESTAR_API_BASE = 'https://fivestarnelamangala.in/dashboard/api.php';
const MENU_CACHE_TTL_MS = 5 * 60 * 1000;
const STALE_CACHE_MAX_MS = 30 * 60 * 1000;
const POS_FETCH_TIMEOUT_MS = 6500;
const MENU_MEDIA_DIR = path.join(process.cwd(), 'uploads', 'fivestar-menu');
const FALLBACK_MEDIA_DIR = path.join(os.tmpdir(), 'whatypie-fivestar-menu');

let cachedMenu = null;
let cachedAt = 0;
let refreshInFlight = null;
let prewarmInFlight = false;
let sharpLoaderPromise = null;

async function getSharp() {
  if (!sharpLoaderPromise) {
    sharpLoaderPromise = import('sharp')
      .then((m) => m.default || m)
      .catch(() => null);
  }
  return sharpLoaderPromise;
}

function sanitizeFileId(id) {
  return String(id || 'item').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function truncateText(str, maxLen) {
  const s = String(str ?? '').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
}

function formatPriceRowTitle(name, price, maxLen = 24) {
  const cleanName = String(name || 'Item').trim();
  const suffix = price !== undefined && price !== null && price !== '' ? ` ₹${price}` : '';
  if (cleanName.length + suffix.length <= maxLen) {
    return `${cleanName}${suffix}`;
  }
  const available = Math.max(4, maxLen - suffix.length - 1);
  return `${cleanName.slice(0, available).trimEnd()}…${suffix}`;
}

class FiveStarMenuService {
  constructor() {
    this.imageConverter = null;
  }

  clearCache() {
    cachedMenu = null;
    cachedAt = 0;
    refreshInFlight = null;
  }

  async resolveItemImageUrl(item) {
    const rawImage = item?.image || item?.image_url || '';
    if (!rawImage || typeof rawImage !== 'string') {
      return '';
    }

    if (rawImage.startsWith('http://') || rawImage.startsWith('https://')) {
      return rawImage;
    }

    const match = rawImage.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,([\s\S]+)$/);
    if (!match) {
      return '';
    }

    const mimeSubtype = match[1].toLowerCase();
    const base64Data = match[2].replace(/\s+/g, '');
    if (!base64Data) return '';

    const safeId = sanitizeFileId(item.id || item.name);
    const ext = mimeSubtype === 'png' ? 'png' : 'jpg';
    const fileName = `${safeId}.${ext}`;
    const primaryRelPath = `/uploads/fivestar-menu/${fileName}`;
    const primaryAbsPath = path.join(MENU_MEDIA_DIR, fileName);
    const fallbackRelPath = `/tmp-fivestar-menu/${fileName}`;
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

      const inputBuffer = Buffer.from(base64Data, 'base64');
      if (!inputBuffer.length) return '';

      let outputBuffer = null;
      if (mimeSubtype === 'jpeg' || mimeSubtype === 'jpg' || mimeSubtype === 'png') {
        outputBuffer = inputBuffer;
      } else if (mimeSubtype === 'webp') {
        if (typeof this.imageConverter === 'function') {
          outputBuffer = await this.imageConverter(inputBuffer);
        } else {
          const sharpFn = await getSharp();
          if (sharpFn) {
            outputBuffer = await sharpFn(inputBuffer).jpeg({ quality: 85 }).toBuffer();
          }
        }
      }

      if (!outputBuffer || !outputBuffer.length) {
        return '';
      }

      try {
        fs.mkdirSync(MENU_MEDIA_DIR, { recursive: true });
        fs.writeFileSync(primaryAbsPath, outputBuffer);
        return primaryRelPath;
      } catch {
        fs.mkdirSync(FALLBACK_MEDIA_DIR, { recursive: true });
        fs.writeFileSync(fallbackAbsPath, outputBuffer);
        return fallbackRelPath;
      }
    } catch (err) {
      console.warn(`[FiveStarMenu] Failed to convert/cache image for ${item?.id}:`, err.message);
      return '';
    }
  }

  async _fetchAndCacheMenuSnapshot() {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      const response = await fetch(`${FIVESTAR_API_BASE}?action=menu`, {
        method: 'GET',
        signal: AbortSignal.timeout(POS_FETCH_TIMEOUT_MS)
      });

      if (!response.ok) {
        throw new Error(`POS menu API returned HTTP ${response.status}`);
      }

      const raw = await response.json();

      const rawItems = Array.isArray(raw?.items) ? raw.items : [];
      const inStockItems = rawItems
        .filter((it) => it && it.is_active !== false && it.stock_status !== 'out_of_stock')
        .map((it) => ({
          id: String(it.id),
          name: String(it.name || 'Item').trim(),
          description: String(it.description || '').trim(),
          price: Number(it.price) || 0,
          category_id: String(it.category_id || it.category || 'other'),
          category_slug: String(it.category || ''),
          category_name: String(it.category_name || it.category || 'Menu').trim(),
          isBestseller: Boolean(it.isBestseller),
          isVeg: Boolean(it.isVeg),
          spiceLevel: it.spiceLevel || null,
          image: it.image || it.image_url || ''
        }));

      const categoriesRaw = Array.isArray(raw?.categories) ? raw.categories : [];
      const countByCatId = {};
      for (const item of inStockItems) {
        countByCatId[item.category_id] = (countByCatId[item.category_id] || 0) + 1;
      }

      const categories = categoriesRaw
        .map((c) => ({
          id: String(c.id),
          name: String(c.name || 'Category').trim(),
          slug: String(c.slug || ''),
          description: String(c.description || '').trim(),
          sort_order: Number(c.sort_order) || 0,
          item_count: countByCatId[String(c.id)] || 0
        }))
        .filter((c) => c.item_count > 0)
        .sort((a, b) => a.sort_order - b.sort_order);

      // Fallback if categories array was omitted in API response
      if (categories.length === 0 && inStockItems.length > 0) {
        const seen = new Map();
        for (const item of inStockItems) {
          if (!seen.has(item.category_id)) {
            seen.set(item.category_id, {
              id: item.category_id,
              name: item.category_name,
              slug: item.category_slug,
              description: '',
              sort_order: seen.size,
              item_count: countByCatId[item.category_id] || 0
            });
          }
        }
        categories.push(...seen.values());
      }

      const snapshot = {
        ok: Boolean(raw?.ok ?? true),
        store_open: Boolean(raw?.store_open),
        pos_online: Boolean(raw?.pos_online),
        status_text: raw?.status_text || (raw?.store_open ? 'Open Now' : 'Closed'),
        message: raw?.message || '',
        store_name: raw?.store_name || 'Five Star Chicken Restaurant',
        payment_config: raw?.payment_config || null,
        categories,
        items: inStockItems
      };

      cachedMenu = snapshot;
      cachedAt = Date.now();
      this.prewarmMenuImages(snapshot).catch(() => {});
      return snapshot;
    })().finally(() => {
      refreshInFlight = null;
    });

    return refreshInFlight;
  }

  async prewarmMenuImages(snapshot) {
    if (prewarmInFlight || !snapshot?.items?.length) return;
    prewarmInFlight = true;
    try {
      const itemsWithImages = snapshot.items.filter((it) => it.image).slice(0, 24);
      for (let i = 0; i < itemsWithImages.length; i += 4) {
        const chunk = itemsWithImages.slice(i, i + 4);
        await Promise.all(chunk.map((it) => this.resolveItemImageUrl(it).catch(() => '')));
      }
    } finally {
      prewarmInFlight = false;
    }
  }

  async getMenuSnapshot(forceRefresh = false) {
    const ageMs = cachedMenu ? Date.now() - cachedAt : Infinity;

    if (!forceRefresh && cachedMenu && ageMs < MENU_CACHE_TTL_MS) {
      return cachedMenu;
    }

    if (!forceRefresh && cachedMenu && ageMs < STALE_CACHE_MAX_MS) {
      this._fetchAndCacheMenuSnapshot().catch((err) => {
        console.warn('[FiveStarMenu] Background refresh failed (serving stale cache):', err.message);
      });
      return cachedMenu;
    }

    try {
      return await this._fetchAndCacheMenuSnapshot();
    } catch (err) {
      if (cachedMenu && ageMs < STALE_CACHE_MAX_MS) {
        console.warn('[FiveStarMenu] POS fetch failed, using recent cache:', err.message);
        return cachedMenu;
      }
      throw err;
    }
  }

  getRecommendedItems(snapshot, limit = 8) {
    const items = snapshot?.items || [];
    const bestsellers = items.filter((it) => it.isBestseller);
    if (bestsellers.length > 0) {
      return bestsellers.slice(0, limit);
    }

    // Fallback curated recommendations across signature & combo categories when POS has no isBestseller flags
    const preferredCats = [
      'cat-combos',
      'cat-signature',
      'cat-burgers',
      'nlrv16',
      'h8xbda',
      'cat-bowls'
    ];
    const picked = [];
    const seenIds = new Set();

    for (const catId of preferredCats) {
      const catItems = items.filter((it) => it.category_id === catId);
      for (const item of catItems.slice(0, 2)) {
        if (!seenIds.has(item.id)) {
          picked.push(item);
          seenIds.add(item.id);
        }
        if (picked.length >= limit) break;
      }
      if (picked.length >= limit) break;
    }

    if (picked.length < limit) {
      for (const item of items) {
        if (!seenIds.has(item.id)) {
          picked.push(item);
          seenIds.add(item.id);
        }
        if (picked.length >= limit) break;
      }
    }

    return picked;
  }

  buildCategoryListPage(snapshot, page = 0, { prefixed = false } = {}) {
    const categories = snapshot?.categories || [];
    const pageSize = 8; // Leaves room for Specials + Next/Prev inside Meta's 10-row limit
    const totalPages = Math.max(1, Math.ceil(categories.length / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const start = safePage * pageSize;
    const slice = categories.slice(start, start + pageSize);

    const rows = [
      {
        id: prefixed ? 'fs:recs' : 'cat_recs',
        title: truncateText("⭐ Chef's Specials", 24),
        description: truncateText('Recommended combos & customer favorites', 72)
      },
      ...slice.map((c) => ({
        id: prefixed ? `fs:cat:${c.id}:0` : `cat_${c.id}`,
        title: truncateText(c.name, 24),
        description: truncateText(
          `${c.item_count} item${c.item_count === 1 ? '' : 's'}${c.description ? ` • ${c.description}` : ''}`,
          72
        )
      }))
    ];

    if (safePage < totalPages - 1 && rows.length < 10) {
      rows.push({
        id: prefixed ? `fs:cpage:${safePage + 1}` : 'cat_page_next',
        title: 'More Categories ➡️',
        description: truncateText(`View categories ${start + slice.length + 1}–${categories.length}`, 72)
      });
    } else if (safePage > 0 && rows.length < 10) {
      rows.push({
        id: prefixed ? `fs:cpage:${safePage - 1}` : 'cat_page_prev',
        title: '⬅️ Prev Categories',
        description: 'Return to previous page of categories'
      });
    }

    return {
      cat_page: safePage,
      cat_total_pages: totalPages,
      dynamic_list_items: rows.slice(0, 10)
    };
  }

  async buildRecommendationsPayload(snapshot, { prefixed = false } = {}) {
    const recs = this.getRecommendedItems(snapshot, 8);
    let previewImage = '';
    let previewCaption = '⭐ *Chef\'s Recommendations — Five Star Chicken*';

    for (const item of recs) {
      const img = await this.resolveItemImageUrl(item);
      if (img) {
        previewImage = img;
        previewCaption = `⭐ *Chef's Pick: ${item.name}* (₹${item.price})\n${item.description || 'Freshly prepared customer favorite!'}`;
        break;
      }
    }

    const rows = recs.map((item) => ({
      id: prefixed ? `fs:item:${item.id}` : item.id,
      title: formatPriceRowTitle(item.name, item.price, 24),
      description: truncateText(
        `₹${item.price} • ${item.category_name}${item.description ? ` — ${item.description}` : ''}`,
        72
      )
    }));

    if (rows.length < 10) {
      rows.push({
        id: prefixed ? 'fs:menu:0' : 'back_to_categories',
        title: '📂 Browse All Menu',
        description: truncateText(`Explore all ${snapshot.categories.length} categories (${snapshot.items.length} items)`, 72)
      });
    }

    return {
      selected_category_id: 'recs',
      selected_category_name: "Chef's Specials",
      recs_preview_image: previewImage,
      recs_preview_caption: previewCaption,
      dynamic_list_items: rows.slice(0, 10)
    };
  }

  getIstGreetingBanner() {
    const istHour = new Date(Date.now() + 330 * 60 * 1000).getUTCHours();
    if (istHour < 12) return '☀️ *Good Morning! Fresh Batch Firing Up*';
    if (istHour < 16) return '🔥 *Lunch Hour? Crispy Combos Ready Fast*';
    if (istHour < 20) return '🌆 *Evening Crunch Time!*';
    return '🌙 *Late-Night Crispy Cravings?*';
  }

  async buildCravingDealsPayload(snapshot, { prefixed = true } = {}) {
    const items = snapshot?.items || [];
    const under99 = items.filter((it) => it.price > 0 && it.price <= 99 && it.category_id !== 'ge5rhg').slice(0, 3);
    const combos199 = items.filter((it) => it.price > 99 && it.price <= 220).slice(0, 3);
    const signatures = this.getRecommendedItems(snapshot, 4);

    const curated = [];
    const seen = new Set();
    for (const group of [signatures, combos199, under99]) {
      for (const it of group) {
        if (!seen.has(it.id) && curated.length < 9) {
          seen.add(it.id);
          curated.push(it);
        }
      }
    }

    let heroImage = '';
    let heroCaption = '';
    for (const item of curated) {
      const img = await this.resolveItemImageUrl(item);
      if (img) {
        heroImage = img;
        heroCaption = `🔥 *Today's Star:* ${item.name} (₹${item.price})`;
        break;
      }
    }

    const rows = curated.map((item) => {
      const badge = item.price <= 99 ? 'Under ₹99' : item.price <= 220 ? 'Value Pick' : "Chef's Pick";
      return {
        id: prefixed ? `fs:item:${item.id}` : item.id,
        title: formatPriceRowTitle(item.name, item.price, 24),
        description: truncateText(`${badge} • ₹${item.price} • ${item.category_name}`, 72)
      };
    });

    rows.push({
      id: prefixed ? 'fs:menu:0' : 'back_to_categories',
      title: '📂 All 11 Categories',
      description: truncateText(`Browse all ${snapshot?.items?.length || 74} dishes`, 72)
    });

    return {
      hero_image: heroImage,
      hero_caption: heroCaption,
      dynamic_list_items: rows.slice(0, 10)
    };
  }

  async buildCategoryItemsPage(snapshot, categoryId, page = 0, { prefixed = false } = {}) {
    const cleanCatId = String(categoryId || '').replace(/^fs:cat:/, '').replace(/:\d+$/, '').replace(/^cat_/, '');
    const category = (snapshot?.categories || []).find((c) => c.id === cleanCatId);
    const items = (snapshot?.items || []).filter((it) => it.category_id === cleanCatId);

    const pageSize = 7; // Leaves room for Prev, Next, and All Categories within 10 rows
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
      id: prefixed ? `fs:item:${item.id}` : item.id,
      title: formatPriceRowTitle(item.name, item.price, 24),
      description: truncateText(
        `₹${item.price}${item.description ? ` • ${item.description}` : ''}`,
        72
      )
    }));

    if (safePage < totalPages - 1) {
      rows.push({
        id: prefixed ? `fs:ipage:${cleanCatId}:${safePage + 1}` : 'item_page_next',
        title: 'Next Items ➡️',
        description: truncateText(`Show items ${start + slice.length + 1}–${items.length}`, 72)
      });
    }
    if (safePage > 0) {
      rows.push({
        id: prefixed ? `fs:ipage:${cleanCatId}:${safePage - 1}` : 'item_page_prev',
        title: '⬅️ Prev Items',
        description: `Go back to page ${safePage}`
      });
    }
    rows.push({
      id: prefixed ? 'fs:menu:0' : 'back_to_categories',
      title: '⬅️ All Categories',
      description: 'Browse another menu category'
    });

    const catName = category?.name || items[0]?.category_name || 'Menu';
    const captionLines = slice.map((it, idx) => `${start + idx + 1}. *${it.name}* — ₹${it.price}`);
    const categoryItemsCaption =
      `🍽️ *${catName}* (Page ${safePage + 1}/${totalPages})\n\n` +
      captionLines.join('\n') +
      `\n\nTap *Choose Item* below to select.`;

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
    const cleanId = String(itemId || '').replace(/^fs:item:/, '').trim();
    const item = (snapshot?.items || []).find((it) => it.id === cleanId);
    if (!item) {
      return {
        item_is_valid: false
      };
    }

    const imageUrl = await this.resolveItemImageUrl(item);
    return {
      item_is_valid: true,
      selected_item_id: item.id,
      selected_item: item.name,
      item_price: String(item.price),
      item_description: item.description || `${item.category_name} • Freshly prepared`,
      item_category_name: item.category_name,
      item_image_url: imageUrl
    };
  }

  async pickAddonSuggestion(snapshot, selectedItemId) {
    const items = snapshot?.items || [];
    const addons = items.filter(
      (it) => (it.category_id === 'ge5rhg' || it.category_id === 'cat-beverages') && it.id !== selectedItemId
    );
    const preferred =
      addons.find((it) => /fries\s*&\s*pepsi/i.test(it.name)) ||
      addons[0] ||
      null;

    if (!preferred) {
      return {
        has_addon_suggestion: false,
        addon_id: '',
        addon_name: '',
        addon_price: '0',
        addon_image_url: '',
        addon_prompt_text: ''
      };
    }

    const addonImageUrl = await this.resolveItemImageUrl(preferred);
    return {
      has_addon_suggestion: true,
      addon_id: preferred.id,
      addon_name: preferred.name,
      addon_price: String(preferred.price),
      addon_image_url: addonImageUrl,
      addon_prompt_text:
        `🍟 *Recommended Add-On!*\n\nPair your order with *${preferred.name}* for just *₹${preferred.price}*` +
        (preferred.description ? `\n_${preferred.description}_` : '')
    };
  }

  normalizeCartItems(rawCart = []) {
    if (!Array.isArray(rawCart)) return [];
    const byId = new Map();
    for (const raw of rawCart) {
      const id = String(raw?.id || '').trim();
      const name = String(raw?.name || '').trim();
      const price = Math.max(0, Number(raw?.price) || 0);
      const quantity = Math.max(1, parseInt(raw?.quantity, 10) || 1);
      if (!id || !name) continue;
      if (byId.has(id)) {
        const prev = byId.get(id);
        prev.quantity += quantity;
        if (!prev.image_url && raw?.image_url) {
          prev.image_url = String(raw.image_url);
        }
      } else {
        byId.set(id, {
          id,
          name,
          price,
          quantity,
          image_url: String(raw?.image_url || '')
        });
      }
    }
    return Array.from(byId.values());
  }

  formatCartSummary(cartItems = []) {
    const normalized = this.normalizeCartItems(cartItems);
    let total = 0;
    let totalCount = 0;
    const lines = [];

    normalized.forEach((item, idx) => {
      const lineTotal = item.price * item.quantity;
      total += lineTotal;
      totalCount += item.quantity;
      lines.push(`${idx + 1}. *${item.name}* × ${item.quantity} — ₹${lineTotal}`);
    });

    // Keep within WhatsApp interactive body limits if someone adds many dishes
    let summary = '';
    for (let i = 0; i < lines.length; i++) {
      const candidate = summary ? `${summary}\n${lines[i]}` : lines[i];
      if (candidate.length > 560) {
        const remaining = lines.length - i;
        summary += `\n_...and ${remaining} more item${remaining > 1 ? 's' : ''} (shown on checkout page)_`;
        break;
      }
      summary = candidate;
    }

    return {
      cart_items: normalized,
      cart_item_count: String(totalCount),
      cart_summary: summary || '_No items in cart_',
      order_total: String(total)
    };
  }

  getPublicBaseUrl() {
    const rawBase = String(process.env.APP_URL || process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');
    const baseRoot = rawBase.endsWith('/api') ? rawBase.slice(0, -4) : rawBase;
    return /^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(baseRoot) ? baseRoot : '';
  }

  getPublicOrderBaseUrl() {
    const rawCustom = String(
      process.env.FIVESTAR_ORDER_BASE_URL ||
        process.env.FIVESTAR_PUBLIC_BASE_URL ||
        ''
    ).trim().replace(/\/+$/, '');
    const customRoot = rawCustom.endsWith('/api') ? rawCustom.slice(0, -4) : rawCustom;
    if (/^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(customRoot)) {
      return customRoot;
    }
    return this.getPublicBaseUrl();
  }

  toProxyMediaUrl(imgUrl) {
    const val = String(imgUrl || '').trim();
    if (!val) return '';
    if (/^https?:\/\//i.test(val)) return val;
    if (val.startsWith('/uploads/fivestar-menu/') || val.startsWith('/tmp-fivestar-menu/')) {
      return `/api/fivestar/media/${path.basename(val)}`;
    }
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
    for (const dir of [MENU_MEDIA_DIR, FALLBACK_MEDIA_DIR]) {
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

  mergeCartItems(existingCart = [], primaryItem = null, addonItem = null) {
    const merged = this.normalizeCartItems(existingCart);
    const additions = [];
    if (primaryItem && primaryItem.id && primaryItem.name) {
      additions.push(primaryItem);
    }
    if (addonItem && addonItem.id && addonItem.name) {
      additions.push(addonItem);
    }
    return this.formatCartSummary([...merged, ...additions]);
  }
}

export default new FiveStarMenuService();
