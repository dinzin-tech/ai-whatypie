import crypto from 'crypto';
import {
  AbhayaVastraBotSession,
  AbhayaVastraCheckoutSession,
  WhatsappPhoneNumber
} from '../models/index.js';
import abhayaCatalogService, { formatInr } from './abhayavastra-catalog.service.js';
import unifiedWhatsAppService from './whatsapp/unified-whatsapp.service.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';

const PHONE_CACHE = new Map();
const PHONE_CACHE_TTL_MS = 60 * 1000;
const SESSION_CACHE = new Map();

function sanitizeInput(text, maxLen = 160) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function truncateText(str, maxLen) {
  const s = String(str ?? '').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
}

function parseCityStateZip(rawText) {
  const clean = sanitizeInput(rawText, 160);
  const zipMatch = clean.match(/\b(\d{6})\b/);
  if (!zipMatch) return null;
  const zip = zipMatch[1];
  const withoutZip = clean.replace(zip, '').replace(/[-,]+$/g, '').trim();
  const parts = withoutZip.split(',').map((s) => s.trim()).filter(Boolean);
  const city = parts[0] || '';
  const state = parts.slice(1).join(', ') || '';
  if (!city) return null;
  return { city, state, zip };
}

class AbhayaVastraBotService {
  getSessionKey(userId, phoneMongoId, customerPhone) {
    const digits = normalizeStoredPhone(customerPhone) || String(customerPhone || '').trim();
    return `${String(userId)}:${String(phoneMongoId)}:${digits}`;
  }

  async getSession(userId, phoneMongoId, customerPhone) {
    const key = this.getSessionKey(userId, phoneMongoId, customerPhone);
    if (SESSION_CACHE.has(key)) {
      const existing = SESSION_CACHE.get(key);
      if (!existing.short_code) {
        existing.short_code = crypto.randomBytes(4).toString('hex');
      }
      return existing;
    }

    let doc = await AbhayaVastraBotSession.findOne({ session_key: key }).lean();
    if (!doc) {
      doc = {
        session_key: key,
        user_id: userId,
        whatsapp_phone_id: phoneMongoId,
        customer_phone: normalizeStoredPhone(customerPhone) || String(customerPhone || ''),
        step: 'idle',
        selected_category_id: '',
        cat_page: 0,
        item_page: 0,
        pending_item: null,
        pending_addon: null,
        pending_qty: 1,
        cart_items: [],
        customer_name: '',
        customer_email: '',
        customer_address: '',
        customer_city: '',
        customer_state: '',
        customer_zip: '',
        short_code: crypto.randomBytes(4).toString('hex'),
        last_checkout_token: ''
      };
    } else if (!doc.short_code) {
      doc.short_code = crypto.randomBytes(4).toString('hex');
    }
    SESSION_CACHE.set(key, doc);
    return doc;
  }

  async saveSession(session) {
    if (!session.short_code) {
      session.short_code = crypto.randomBytes(4).toString('hex');
    }
    SESSION_CACHE.set(session.session_key, session);
    const { _id, __v, created_at, updated_at, ...persistFields } = session;
    await AbhayaVastraBotSession.findOneAndUpdate(
      { session_key: session.session_key },
      { $set: persistFields },
      { upsert: true, new: true }
    );
    return session;
  }

  async hasPendingInputStep(userId, phoneMongoId, customerPhone) {
    const session = await this.getSession(userId, phoneMongoId, customerPhone);
    return Boolean(session && session.step && session.step !== 'idle');
  }

  clearCaches() {
    PHONE_CACHE.clear();
    SESSION_CACHE.clear();
  }

  async resolvePhoneDoc(whatsappPhoneNumberId) {
    if (!whatsappPhoneNumberId) return null;
    const key = String(whatsappPhoneNumberId);
    const cached = PHONE_CACHE.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.doc;
    }

    const doc = await WhatsappPhoneNumber.findById(whatsappPhoneNumberId).populate('waba_id').lean();
    if (doc && doc.waba_id) {
      PHONE_CACHE.set(key, { doc, expiresAt: Date.now() + PHONE_CACHE_TTL_MS });
      return doc;
    }
    return null;
  }

  async sendMessage(ctx, payload) {
    const messageParams = {
      recipientNumber: ctx.customerPhone,
      whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
      contactId: ctx.contactId || undefined,
      providerType: 'business_api',
      ...(ctx.phoneDoc ? { whatsappPhoneNumber: ctx.phoneDoc } : {}),
      ...payload
    };
    return unifiedWhatsAppService.sendMessage(ctx.userId, messageParams);
  }

  async sendButtonCard(ctx, { imageUrl = '', messageText, buttonParams, footerText = '' }) {
    const hasImg = Boolean(imageUrl && !String(imageUrl).includes('{{'));
    const basePayload = {
      messageType: 'interactive',
      interactiveType: 'button',
      messageText,
      buttonParams,
      ...(footerText ? { footerText } : {})
    };

    if (!hasImg) {
      return this.sendMessage(ctx, basePayload);
    }

    try {
      return await this.sendMessage(ctx, {
        ...basePayload,
        mediaUrl: imageUrl,
        file: {
          originalname: 'product.jpg',
          mimetype: imageUrl.endsWith('.png') ? 'image/png' : 'image/jpeg',
          buffer: null,
          url: imageUrl
        }
      });
    } catch (err) {
      console.warn(`[AbhayaBot] Card image header skipped (${imageUrl}):`, err.message);
      return this.sendMessage(ctx, basePayload);
    }
  }

  async sendOptionalPhoto(ctx, imageUrl, caption) {
    if (!imageUrl || String(imageUrl).includes('{{')) return;
    try {
      await this.sendMessage(ctx, {
        messageType: 'image',
        mediaUrl: imageUrl,
        messageText: caption,
        file: {
          originalname: 'catalog.jpg',
          mimetype: imageUrl.endsWith('.png') ? 'image/png' : 'image/jpeg',
          buffer: null,
          url: imageUrl
        }
      });
    } catch (err) {
      console.warn(`[AbhayaBot] Optional photo send skipped (${imageUrl}):`, err.message);
    }
  }

  async sendWelcome(ctx, session, snapshot) {
    session.step = 'idle';
    await this.saveSession(session);

    const hero = await abhayaCatalogService.buildWelcomeHeroPayload(snapshot);
    const baseUrl = abhayaCatalogService.getPublicOrderBaseUrl();
    const shortVisualUrl =
      baseUrl && session.short_code
        ? `${baseUrl}/api/abhayavastra/m/${session.short_code}`
        : baseUrl
          ? `${baseUrl}/api/abhayavastra/shop`
          : abhayaCatalogService.getStoreUrl();

    const banner = abhayaCatalogService.getIstGreetingBanner();
    const totalItems = snapshot.items?.length || 0;
    const totalCats = snapshot.categories?.length || 0;
    const shippingNote =
      snapshot.shipping_charge === 0
        ? '🚚 Free Pan-India Shipping'
        : snapshot.free_shipping_threshold
          ? `🚚 Free Shipping over ₹${formatInr(snapshot.free_shipping_threshold)}`
          : `🚚 Flat ₹${formatInr(snapshot.shipping_charge)} Shipping`;

    const text =
      `${banner}\n` +
      `🛍️ *Abhaya Vastra — Official Store*\n` +
      (hero.hero_caption ? `${hero.hero_caption}\n\n` : '\n') +
      `${shippingNote} • ${totalItems} Styles across ${totalCats} Collections\n\n` +
      `Tap *Shop Online* below to explore our lookbook, pick your size & color, and pay securely.\n\n` +
      `*Quick Replies:*\n` +
      `• *browse* — Shop collections right in chat\n` +
      `• *bestsellers* / *deals* — Curated & under ₹599 picks\n` +
      `• *track* — Live order & shipment status`;

    const heroImg = hero.hero_image || '';
    const ctaUrlPayload = {
      messageType: 'interactive',
      interactiveType: 'cta_url',
      messageText: text,
      footerText: 'Abhaya Vastra • Secure Razorpay Checkout',
      ...(heroImg && !String(heroImg).includes('{{')
        ? {
            mediaUrl: heroImg,
            file: {
              originalname: 'abhaya-welcome.jpg',
              mimetype: heroImg.endsWith('.png') ? 'image/png' : 'image/jpeg',
              buffer: null,
              url: heroImg
            }
          }
        : {}),
      buttonParams: {
        display_text: 'Shop Online 🛍️',
        url: shortVisualUrl
      }
    };

    try {
      await this.sendMessage(ctx, ctaUrlPayload);
    } catch (ctaErr) {
      console.warn('[AbhayaBot] welcome cta_url failed, falling back to text link:', ctaErr.message);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: `${text}\n\n🔗 ${shortVisualUrl}`
      });
    }
  }

  async sendCategoriesPage(ctx, session, snapshot, page = 0, prefixNote = '') {
    const pagePayload = abhayaCatalogService.buildCategoryListPage(snapshot, page);
    session.cat_page = pagePayload.cat_page;
    session.item_page = 0;
    await this.saveSession(session);

    const bodyText =
      (prefixNote ? `${prefixNote}\n\n` : '') +
      `Browse our ${snapshot.categories.length} collections (${snapshot.items.length} styles in stock). Tap *Browse Store* below:`;

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: 'Abhaya Vastra Collections',
        body: bodyText,
        footer: 'Handpicked Sarees, Tees, Vests & More',
        buttonTitle: 'Browse Store',
        sectionTitle: 'Collections & Highlights',
        items: pagePayload.dynamic_list_items
      }
    });
  }

  async sendSpecialList(ctx, session, snapshot, mode = 'recs') {
    const payload = await abhayaCatalogService.buildSpecialListPayload(snapshot, mode);
    session.selected_category_id = mode;
    await this.saveSession(session);

    if (payload.preview_image) {
      await this.sendOptionalPhoto(ctx, payload.preview_image, payload.preview_caption);
    }

    const bodyText = `Tap *Pick Style* below to view photos, choose size/color & order:`;
    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: payload.header,
        body: bodyText,
        footer: 'Abhaya Vastra • Pan-India Delivery',
        buttonTitle: 'Pick Style',
        sectionTitle: payload.header,
        items: payload.dynamic_list_items
      }
    });
  }

  async sendCategoryItems(ctx, session, snapshot, catId, page = 0) {
    const itemsPayload = await abhayaCatalogService.buildCategoryItemsPage(snapshot, catId, page);
    if (!itemsPayload.category_is_valid) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick a valid collection below:');
    }

    session.selected_category_id = itemsPayload.selected_category_id;
    session.item_page = itemsPayload.item_page;
    await this.saveSession(session);

    if (itemsPayload.category_preview_image) {
      await this.sendOptionalPhoto(
        ctx,
        itemsPayload.category_preview_image,
        `📸 *${itemsPayload.selected_category_name}* — Preview`
      );
    }

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: itemsPayload.category_items_caption,
      listParams: {
        header: truncateText(itemsPayload.selected_category_name, 60),
        body: itemsPayload.category_items_caption,
        footer: 'Tap a style to view photo & pick size',
        buttonTitle: 'Choose Style',
        sectionTitle: 'Available Styles',
        items: itemsPayload.dynamic_list_items
      }
    });
  }

  async startProductSelection(ctx, session, snapshot, itemId) {
    const resolved = await abhayaCatalogService.resolveSelectedItem(snapshot, itemId);
    if (!resolved.item_is_valid) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Style not found. Please pick an item below:');
    }

    const colors = resolved.colors || [];
    const pendingItem = {
      id: resolved.selected_item_id,
      product_id: resolved.selected_item_id,
      name: resolved.selected_item,
      price: Number(resolved.item_price) || 0,
      mrp: Number(resolved.item_mrp) || Number(resolved.item_price) || 0,
      image_url: resolved.item_image_url || '',
      category_name: resolved.item_category_name,
      description: resolved.item_description,
      colors,
      sizes: resolved.sizes || ['Free'],
      variants: resolved.variants || [],
      is_combo: resolved.is_combo,
      combo_type: resolved.combo_type,
      male_sizes: resolved.male_sizes || [],
      female_sizes: resolved.female_sizes || [],
      selected_color: colors.length === 1 ? colors[0].color : '',
      selected_size: '',
      male_size: '',
      female_size: ''
    };

    session.pending_item = pendingItem;
    session.pending_addon = null;

    if (colors.length > 1) {
      session.step = 'awaiting_color';
      await this.saveSession(session);
      return this.promptColorSelection(ctx, pendingItem);
    }

    return this.advanceAfterColor(ctx, session, snapshot, pendingItem);
  }

  async promptColorSelection(ctx, pendingItem) {
    const colors = pendingItem.colors || [];
    const priceText = `₹${formatInr(pendingItem.price)}`;

    if (colors.length <= 3) {
      return this.sendButtonCard(ctx, {
        imageUrl: pendingItem.image_url || '',
        messageText:
          `✨ *${pendingItem.name}* — ${priceText}\n` +
          `_${truncateText(pendingItem.description, 120)}_\n\n` +
          `Choose your *Color*:`,
        footerText: `${pendingItem.category_name} • Select color`,
        buttonParams: colors.map((c, idx) => ({
          id: `av:col:${idx}`,
          title: truncateText(c.color, 20)
        }))
      });
    }

    if (pendingItem.image_url) {
      await this.sendOptionalPhoto(
        ctx,
        pendingItem.image_url,
        `✨ *${pendingItem.name}* — ${priceText}\n_${truncateText(pendingItem.description, 140)}_`
      );
    }

    const bodyText = `🎨 *${pendingItem.name}* (${priceText})\nTap *Choose Color* below (${colors.length} shades available):`;
    return this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: truncateText(pendingItem.name, 60),
        body: bodyText,
        footer: 'Pick a shade to continue',
        buttonTitle: 'Choose Color',
        sectionTitle: 'Available Colors',
        items: colors.slice(0, 10).map((c, idx) => ({
          id: `av:col:${idx}`,
          title: truncateText(c.color, 24),
          description: truncateText(`${pendingItem.name} in ${c.color}`, 72)
        }))
      }
    });
  }

  async advanceAfterColor(ctx, session, snapshot, pendingItem) {
    if (pendingItem.is_combo) {
      const mSizes = pendingItem.male_sizes?.length ? pendingItem.male_sizes : ['S', 'M', 'L', 'XL', 'XXL'];
      session.step = 'awaiting_male_size';
      await this.saveSession(session);
      return this.sendSizeListOrButtons(ctx, pendingItem, mSizes, 'av:msize:', "Choose *Men's / First Size*:");
    }

    const sizes = this.getAvailableSizesForColor(pendingItem, pendingItem.selected_color);
    if (sizes.length <= 1) {
      pendingItem.selected_size = sizes[0] || 'Free';
      this.syncVariantPrice(pendingItem);
      return this.promptQuantity(ctx, session, pendingItem);
    }

    session.step = 'awaiting_size';
    await this.saveSession(session);
    return this.sendSizeListOrButtons(ctx, pendingItem, sizes, 'av:size:', 'Select your *Size*:');
  }

  getAvailableSizesForColor(pendingItem, colorName) {
    const variants = Array.isArray(pendingItem?.variants) ? pendingItem.variants : [];
    const colorObj = (pendingItem?.colors || []).find(
      (c) => String(c.color || '').toLowerCase() === String(colorName || '').toLowerCase()
    );
    if (colorObj?.id && variants.length) {
      const inStockSizes = variants
        .filter((v) => String(v.color_id) === String(colorObj.id) && Number(v.stock ?? 0) > 0 && v.size)
        .map((v) => String(v.size));
      const unique = [...new Set(inStockSizes)];
      if (unique.length) return unique;
    }
    const baseSizes = Array.isArray(pendingItem?.sizes) ? pendingItem.sizes.filter(Boolean) : [];
    return baseSizes.length ? baseSizes : ['Free'];
  }

  syncVariantPrice(pendingItem) {
    const variants = Array.isArray(pendingItem?.variants) ? pendingItem.variants : [];
    const colorObj = (pendingItem?.colors || []).find(
      (c) => String(c.color || '').toLowerCase() === String(pendingItem.selected_color || '').toLowerCase()
    );
    const matched = variants.find((v) => {
      const sizeMatch = !pendingItem.selected_size || String(v.size) === String(pendingItem.selected_size);
      const colorMatch = !colorObj?.id || String(v.color_id) === String(colorObj.id);
      return sizeMatch && colorMatch;
    });
    if (matched && Number(matched.total_price ?? matched.price) > 0) {
      pendingItem.price = Math.round((Number(matched.total_price ?? matched.price) || 0) * 100) / 100;
    }
  }

  async sendSizeListOrButtons(ctx, pendingItem, sizes, idPrefix, promptLine) {
    const colorNote = pendingItem.selected_color ? ` • Color: *${pendingItem.selected_color}*` : '';
    if (sizes.length <= 3) {
      return this.sendButtonCard(ctx, {
        imageUrl: pendingItem.image_url || '',
        messageText:
          `👕 *${pendingItem.name}* — ₹${formatInr(pendingItem.price)}${colorNote}\n\n` +
          `${promptLine}`,
        footerText: pendingItem.category_name,
        buttonParams: sizes.map((sz) => ({
          id: `${idPrefix}${sz}`,
          title: truncateText(`Size ${sz}`, 20)
        }))
      });
    }

    const bodyText = `👕 *${pendingItem.name}* — ₹${formatInr(pendingItem.price)}${colorNote}\n\n${promptLine}`;
    return this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: truncateText(`${pendingItem.name} — Sizes`, 60),
        body: bodyText,
        footer: 'Tap Pick Size below',
        buttonTitle: 'Pick Size',
        sectionTitle: 'Available Sizes',
        items: sizes.slice(0, 10).map((sz) => ({
          id: `${idPrefix}${sz}`,
          title: truncateText(`Size ${sz}`, 24),
          description: truncateText(`${pendingItem.name}${colorNote} • ₹${formatInr(pendingItem.price)}`, 72)
        }))
      }
    });
  }

  async promptQuantity(ctx, session, pendingItem) {
    session.pending_item = pendingItem;
    session.step = 'awaiting_qty';
    await this.saveSession(session);

    const attrs = [
      pendingItem.selected_color ? `Color: *${pendingItem.selected_color}*` : '',
      pendingItem.is_combo
        ? `Sizes: *M:${pendingItem.male_size || '-'} / F:${pendingItem.female_size || '-'}*`
        : pendingItem.selected_size
          ? `Size: *${pendingItem.selected_size}*`
          : ''
    ]
      .filter(Boolean)
      .join(' • ');

    await this.sendButtonCard(ctx, {
      imageUrl: pendingItem.image_url || '',
      messageText:
        `🛍️ *${pendingItem.name}* — ₹${formatInr(pendingItem.price)}\n` +
        (attrs ? `${attrs}\n\n` : '\n') +
        `Select quantity below (or type any number):`,
      footerText: `${pendingItem.category_name} • In Stock`,
      buttonParams: [
        { id: `av:qty:${pendingItem.id}:1`, title: '1' },
        { id: `av:qty:${pendingItem.id}:2`, title: '2' },
        { id: `av:qty:${pendingItem.id}:3`, title: '3' }
      ]
    });
  }

  async handleQtySelected(ctx, session, snapshot, itemId, qtyNum) {
    let targetItem = session.pending_item;
    if (itemId && (!targetItem || targetItem.id !== String(itemId))) {
      const resolved = await abhayaCatalogService.resolveSelectedItem(snapshot, itemId);
      if (resolved.item_is_valid) {
        targetItem = {
          id: resolved.selected_item_id,
          product_id: resolved.selected_item_id,
          name: resolved.selected_item,
          price: Number(resolved.item_price) || 0,
          image_url: resolved.item_image_url || '',
          selected_color: resolved.colors?.[0]?.color || '',
          selected_size: resolved.sizes?.[0] || 'Free'
        };
      }
    }

    if (!targetItem) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick an item first:');
    }

    const parsedQty = Math.max(1, Math.min(50, parseInt(String(qtyNum), 10) || 1));
    session.pending_item = targetItem;
    session.pending_qty = parsedQty;

    const addonPayload = await abhayaCatalogService.pickAddonSuggestion(snapshot, targetItem.id);
    if (!addonPayload.has_addon_suggestion) {
      return this.commitItemAndShowCart(ctx, session, snapshot, targetItem, parsedQty, null);
    }

    session.pending_addon = {
      id: addonPayload.addon_id,
      product_id: addonPayload.addon_id,
      name: addonPayload.addon_name,
      price: Number(addonPayload.addon_price) || 0,
      image_url: addonPayload.addon_image_url || '',
      color: addonPayload.addon_color || '',
      size: addonPayload.addon_size || 'Free'
    };
    session.step = 'awaiting_addon';
    await this.saveSession(session);

    const addTitle = `Add (+₹${addonPayload.addon_price})`.slice(0, 20);
    await this.sendButtonCard(ctx, {
      imageUrl: addonPayload.addon_image_url || '',
      messageText:
        `✨ *Complete Your Look!*\n` +
        `Add *${addonPayload.addon_name}* for just *₹${addonPayload.addon_price}*?`,
      footerText: 'Tap Add or No Thanks below',
      buttonParams: [
        { id: `av:addon:${targetItem.id}:${parsedQty}:${addonPayload.addon_id}`, title: addTitle },
        { id: `av:addon:${targetItem.id}:${parsedQty}:skip`, title: 'No Thanks' }
      ]
    });
  }

  async commitItemAndShowCart(ctx, session, snapshot, itemObj, qtyNum, addonObj = null) {
    const primaryEntry = itemObj
      ? {
          product_id: String(itemObj.product_id || itemObj.id),
          name: String(itemObj.name),
          price: Number(itemObj.price) || 0,
          quantity: Math.max(1, parseInt(String(qtyNum), 10) || 1),
          color: String(itemObj.selected_color || itemObj.color || ''),
          size: String(itemObj.selected_size || itemObj.size || ''),
          is_combo: Boolean(itemObj.is_combo),
          combo_type: String(itemObj.combo_type || ''),
          male_size: String(itemObj.male_size || ''),
          female_size: String(itemObj.female_size || ''),
          image_url: String(itemObj.image_url || '')
        }
      : null;

    const addonEntry = addonObj
      ? {
          product_id: String(addonObj.product_id || addonObj.id),
          name: String(addonObj.name),
          price: Number(addonObj.price) || 0,
          quantity: 1,
          color: String(addonObj.color || ''),
          size: String(addonObj.size || 'Free'),
          image_url: String(addonObj.image_url || '')
        }
      : null;

    const cartState = abhayaCatalogService.mergeCartItems(
      session.cart_items || [],
      primaryEntry,
      addonEntry,
      snapshot
    );

    session.cart_items = cartState.cart_items;
    session.pending_item = null;
    session.pending_addon = null;
    session.pending_qty = 1;
    session.step = 'awaiting_cart_action';
    await this.saveSession(session);

    const shippingLine =
      cartState.shipping_charge > 0 ? `• *Shipping:* ₹${formatInr(cartState.shipping_charge)}\n` : '• *Shipping:* FREE\n';

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'button',
      footerText: 'Order confirmed only after Razorpay payment succeeds',
      messageText:
        `🛒 *Your Bag — Abhaya Vastra*\n\n` +
        `${cartState.cart_summary}\n\n` +
        `• *Subtotal:* ₹${formatInr(cartState.subtotal)} (${cartState.cart_item_count} items)\n` +
        shippingLine +
        `*Total Payable:* ₹${cartState.order_total}\n\n` +
        `Ready to checkout or want to add more styles?`,
      buttonParams: [
        { id: 'av:cart:checkout', title: '💳 Checkout & Pay' },
        { id: 'av:menu:0', title: '➕ Add More' },
        { id: 'av:cart:clear', title: '🗑️ Clear Bag' }
      ]
    });
  }

  hasSavedShippingDetails(session) {
    return Boolean(
      session.customer_name &&
        session.customer_address &&
        session.customer_city &&
        session.customer_zip
    );
  }

  async startCheckoutDetailsFlow(ctx, session, snapshot) {
    const cartState = abhayaCatalogService.formatCartSummary(session.cart_items || [], snapshot);
    if (!cartState.cart_items.length) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Your bag is empty. Pick a style below:');
    }

    const minOrderVal = Number(snapshot?.min_order_value || 0);
    if (minOrderVal > 0 && cartState.subtotal < minOrderVal) {
      const remaining = formatInr(minOrderVal - cartState.subtotal);
      session.step = 'awaiting_cart_action';
      await this.saveSession(session);
      return this.sendMessage(ctx, {
        messageType: 'interactive',
        interactiveType: 'button',
        messageText:
          `ℹ️ Minimum order value is *₹${formatInr(minOrderVal)}*.\n` +
          `Your current subtotal is *₹${formatInr(cartState.subtotal)}* — add *₹${remaining}* more to checkout!`,
        buttonParams: [
          { id: 'av:menu:0', title: '➕ Add More' },
          { id: 'av:cart:clear', title: '🗑️ Clear Bag' }
        ]
      });
    }

    if (this.hasSavedShippingDetails(session)) {
      session.step = 'awaiting_confirm';
      await this.saveSession(session);
      return this.sendMessage(ctx, {
        messageType: 'interactive',
        interactiveType: 'button',
        messageText:
          `📦 *Confirm Delivery Address*\n\n` +
          `• *Name:* ${session.customer_name}\n` +
          (session.customer_email ? `• *Email:* ${session.customer_email}\n` : '') +
          `• *Address:* ${session.customer_address}\n` +
          `• *City/Pin:* ${session.customer_city}${session.customer_state ? `, ${session.customer_state}` : ''} - ${session.customer_zip}\n\n` +
          `Proceed to pay *₹${cartState.order_total}*?`,
        buttonParams: [
          { id: 'av:ship:use_saved', title: '✅ Use This Address' },
          { id: 'av:ship:edit', title: '✏️ Change Address' }
        ]
      });
    }

    return this.askNextMissingShippingField(ctx, session, snapshot);
  }

  async askNextMissingShippingField(ctx, session, snapshot) {
    if (!session.customer_name) {
      session.step = 'awaiting_name';
      await this.saveSession(session);
      return this.sendMessage(ctx, {
        messageType: 'text',
        messageText: '👤 Please enter your *full name* for delivery:'
      });
    }
    if (!session.customer_email) {
      session.step = 'awaiting_email';
      await this.saveSession(session);
      return this.sendMessage(ctx, {
        messageType: 'text',
        messageText: '📧 Enter your *email address* for order invoice & tracking (or reply *skip*):'
      });
    }
    if (!session.customer_address) {
      session.step = 'awaiting_address';
      await this.saveSession(session);
      return this.sendMessage(ctx, {
        messageType: 'text',
        messageText: '🏠 Please enter your *full street address* (House/Flat No, Street, Area):'
      });
    }
    if (!session.customer_city || !session.customer_zip) {
      session.step = 'awaiting_city_zip';
      await this.saveSession(session);
      return this.sendMessage(ctx, {
        messageType: 'text',
        messageText: '📍 Please enter your *City, State - 6-digit Pincode* (e.g. `Bangalore, Karnataka - 560064`):'
      });
    }

    return this.sendPaymentCheckoutCta(ctx, session, snapshot);
  }

  async sendPaymentCheckoutCta(ctx, session, snapshot) {
    const cartState = abhayaCatalogService.formatCartSummary(session.cart_items || [], snapshot);
    if (!cartState.cart_items.length) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Your bag is empty. Pick a style below:');
    }

    const token = crypto.randomBytes(16).toString('hex');
    await AbhayaVastraCheckoutSession.create({
      token,
      user_id: ctx.userId,
      whatsapp_phone_id: ctx.whatsappPhoneNumberId || undefined,
      customer_phone: String(ctx.customerPhone || ''),
      customer_name: String(session.customer_name || 'Customer'),
      customer_email: session.customer_email === '__skipped__' ? '' : String(session.customer_email || ''),
      address: String(session.customer_address || 'Address pending'),
      city: String(session.customer_city || 'India'),
      state: String(session.customer_state || ''),
      zip: String(session.customer_zip || '000000'),
      items: cartState.cart_items,
      subtotal: cartState.subtotal,
      discount: cartState.discount,
      shipping_charge: cartState.shipping_charge,
      total: cartState.total_number,
      status: 'pending_payment'
    });

    const baseRoot = abhayaCatalogService.getPublicOrderBaseUrl();
    const checkoutUrl = baseRoot
      ? `${baseRoot}/api/abhayavastra/checkout/${token}`
      : `${abhayaCatalogService.getStoreUrl()}/checkout`;

    session.step = 'idle';
    session.last_checkout_token = token;
    await this.saveSession(session);

    const paymentText =
      `💳 *Complete Online Payment — ₹${cartState.order_total}*\n\n` +
      `*Bag Items (${cartState.cart_item_count}):*\n${cartState.cart_summary}\n\n` +
      `• *Shipping:* ${cartState.shipping_charge > 0 ? `₹${formatInr(cartState.shipping_charge)}` : 'FREE'}\n` +
      `• *Total Payable:* ₹${cartState.order_total}\n` +
      `• *Deliver To:* ${session.customer_name}, ${session.customer_address}, ${session.customer_city} - ${session.customer_zip}\n\n` +
      `⚠️ *Pending payment:* Your order is confirmed & dispatched only after Razorpay payment succeeds.`;

    const buttonText = `Pay ₹${cartState.order_total} Now`.slice(0, 20);
    const heroImg = cartState.cart_items.find((it) => it.image_url)?.image_url || '';

    try {
      await this.sendMessage(ctx, {
        messageType: 'interactive',
        interactiveType: 'cta_url',
        messageText: paymentText,
        footerText: 'Abhaya Vastra • Secure Razorpay Checkout',
        ...(heroImg
          ? {
              mediaUrl: heroImg,
              file: {
                originalname: 'order.jpg',
                mimetype: heroImg.endsWith('.png') ? 'image/png' : 'image/jpeg',
                buffer: null,
                url: heroImg
              }
            }
          : {}),
        buttonParams: {
          display_text: buttonText,
          url: checkoutUrl
        }
      });
    } catch (ctaErr) {
      console.warn('[AbhayaBot] cta_url send failed, falling back to text link:', ctaErr.message);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: `${paymentText}\n\n🔗 ${checkoutUrl}`
      });
    }

    return {
      ...cartState,
      checkout_session_token: token,
      checkout_url: checkoutUrl
    };
  }

  formatOrderStatusBadge(status, paymentStatus) {
    const s = String(status || '').toLowerCase();
    const p = String(paymentStatus || '').toLowerCase();
    if (p && p !== 'completed' && p !== 'paid') {
      return `⏳ Payment ${p.charAt(0).toUpperCase() + p.slice(1)}`;
    }
    if (s === 'delivered') return '✅ Delivered';
    if (s === 'shipped') return '🚚 Shipped';
    if (s === 'processing') return '⚙️ Processing & Packing';
    if (s === 'cancelled') return '❌ Cancelled';
    return `📦 ${status ? status.charAt(0).toUpperCase() + status.slice(1) : 'Confirmed'}`;
  }

  async sendOrderTracking(ctx, explicitOrderNumber = '') {
    try {
      const apiBase = abhayaCatalogService.getApiBase();
      const hasSecret = Boolean(abhayaCatalogService.getBridgeSecret());
      const cleanOrderNo = String(explicitOrderNumber || '').trim().toUpperCase();
      let remoteOrder = null;

      if (hasSecret) {
        try {
          const queryParam = cleanOrderNo
            ? `order_number=${encodeURIComponent(cleanOrderNo)}`
            : `phone=${encodeURIComponent(ctx.customerPhone)}`;
          const response = await fetch(`${apiBase}/whatsapp/orders/status?${queryParam}`, {
            method: 'GET',
            headers: abhayaCatalogService.getBridgeHeaders(),
            signal: AbortSignal.timeout(6500)
          });
          const data = await response.json().catch(() => ({}));
          if (response.ok && data?.ok) {
            remoteOrder = data;
          }
        } catch (err) {
          console.warn('[AbhayaBot] Remote tracking check failed:', err.message);
        }
      }

      if (remoteOrder) {
        const badge = this.formatOrderStatusBadge(remoteOrder.status, remoteOrder.payment_status);
        const itemsList = Array.isArray(remoteOrder.items) ? remoteOrder.items : [];
        const itemsText = itemsList
          .slice(0, 5)
          .map((it, idx) => {
            const attrs = [it.color, it.size].filter(Boolean).join(', ');
            return `${idx + 1}. ${it.name}${attrs ? ` (${attrs})` : ''} × ${it.quantity || 1}`;
          })
          .join('\n');
        const awbLine = remoteOrder.shiprocket_awb_code
          ? `• *Courier:* ${remoteOrder.shiprocket_courier_name || 'Partner'} (AWB: \`${remoteOrder.shiprocket_awb_code}\`)\n`
          : '';
        const dateLine = remoteOrder.created_at
          ? `• *Placed:* ${new Date(remoteOrder.created_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })}\n`
          : '';
        const recentOthers = Array.isArray(remoteOrder.recent_orders)
          ? remoteOrder.recent_orders
              .slice(1, 3)
              .map((o) => `${o.order_number} (${o.status})`)
              .join(', ')
          : '';

        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText:
            `📦 *Order Status — Abhaya Vastra*\n\n` +
            `• *Order #:* ${remoteOrder.order_number || '-'}\n` +
            `• *Status:* ${badge}\n` +
            `• *Total:* ₹${formatInr(remoteOrder.total ?? 0)}\n` +
            dateLine +
            awbLine +
            (itemsText ? `\n*Items:*\n${itemsText}\n` : '\n') +
            `\n🔗 *Track Shipment:* ${remoteOrder.tracking_url || abhayaCatalogService.getStoreUrl() + '/orders'}` +
            (recentOthers ? `\n\n_Previous orders: ${recentOthers}_` : '')
        });
        return;
      }

      // Fallback to local WhatsApp checkout sessions for this phone or order number
      const digits = normalizeStoredPhone(ctx.customerPhone);
      const last10 = digits.length > 10 ? digits.slice(-10) : digits;
      const localQuery = cleanOrderNo
        ? { store_order_number: cleanOrderNo, status: 'paid' }
        : last10
          ? { status: 'paid', customer_phone: new RegExp(`${last10}$`) }
          : null;

      const localPaid = localQuery
        ? await AbhayaVastraCheckoutSession.findOne(localQuery)
            .sort({ paid_at: -1, created_at: -1 })
            .lean()
        : null;

      if (localPaid) {
        const itemsText = (localPaid.items || [])
          .slice(0, 5)
          .map((it, idx) => {
            const attrs = [it.color, it.size].filter(Boolean).join(', ');
            return `${idx + 1}. ${it.name}${attrs ? ` (${attrs})` : ''} × ${it.quantity || 1}`;
          })
          .join('\n');
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText:
            `📦 *Order Status — Abhaya Vastra*\n\n` +
            `• *Order #:* ${localPaid.store_order_number || localPaid.token.slice(0, 10).toUpperCase()}\n` +
            `• *Status:* ✅ Paid & Confirmed\n` +
            `• *Total:* ₹${formatInr(localPaid.total)}\n` +
            (itemsText ? `\n*Items:*\n${itemsText}\n` : '\n') +
            `\n🔗 *Track Order:* ${localPaid.store_tracking_url || abhayaCatalogService.getStoreUrl() + '/orders'}`
        });
        return;
      }

      const emptyMsg = cleanOrderNo
        ? `ℹ️ No order found matching *${cleanOrderNo}*.\n\nPlease verify your Order # (e.g. \`track AVW-XXXX\`), or reply *shop* to browse our collection.`
        : `ℹ️ No orders found for *+${digits || ctx.customerPhone}* yet.\n\nIf you ordered on abhayavastra.store with a different number, reply \`track ORD-XXXX\` with your Order #, or reply *shop* to start shopping!`;

      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: emptyMsg
      });
    } catch (err) {
      console.warn('[AbhayaBot] Order tracking failed:', err.message);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: 'ℹ️ Unable to check order status right now. Please try again in a moment or reply *shop*.'
      });
    }
  }

  async handleTurn(inputData) {
    const userId = inputData.userId || inputData.user_id;
    const whatsappPhoneNumberId = inputData.whatsappPhoneNumberId;
    const customerPhone = String(inputData.senderNumber || '');
    const interactiveId = String(inputData.interactive_id || '').trim();
    const rawText = typeof inputData.message === 'string' ? inputData.message.trim() : '';
    const lowerText = rawText.toLowerCase();

    const phoneDoc = await this.resolvePhoneDoc(whatsappPhoneNumberId);
    const ctx = {
      userId,
      whatsappPhoneNumberId,
      contactId: inputData.contactId || inputData.contact?._id?.toString?.() || null,
      customerPhone,
      phoneDoc
    };

    const session = await this.getSession(userId, whatsappPhoneNumberId, customerPhone);

    try {
      let snapshot;
      try {
        const forceRefresh =
          !interactiveId &&
          ['hi', 'hello', 'hlo', 'hii', 'hey', 'shop', 'menu', 'catalog', 'order', 'start', 'restart', 'browse'].includes(lowerText);
        snapshot = await abhayaCatalogService.getCatalogSnapshot(forceRefresh);
      } catch (catErr) {
        console.warn('[AbhayaBot] Catalog snapshot error:', catErr.message);
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: '🛍️ *Abhaya Vastra*\n\nCatalog service is temporarily busy. Please reply *shop* in a moment.'
        });
        return { success: true, output: inputData };
      }

      if (interactiveId === 'av:track') {
        await this.sendOrderTracking(ctx);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'av:menu:0') {
        await this.sendCategoriesPage(ctx, session, snapshot, 0);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:cpage:')) {
        const page = parseInt(interactiveId.split(':')[2], 10) || 0;
        await this.sendCategoriesPage(ctx, session, snapshot, page);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'av:recs') {
        await this.sendSpecialList(ctx, session, snapshot, 'recs');
        return { success: true, output: inputData };
      }
      if (interactiveId === 'av:new') {
        await this.sendSpecialList(ctx, session, snapshot, 'new');
        return { success: true, output: inputData };
      }
      if (interactiveId === 'av:deals') {
        await this.sendSpecialList(ctx, session, snapshot, 'deals');
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:cat:') || interactiveId.startsWith('av:ipage:')) {
        const parts = interactiveId.split(':');
        const catId = parts[2];
        const page = parseInt(parts[3], 10) || 0;
        await this.sendCategoryItems(ctx, session, snapshot, catId, page);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:item:')) {
        const itemId = interactiveId.slice('av:item:'.length);
        await this.startProductSelection(ctx, session, snapshot, itemId);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:col:')) {
        const idx = parseInt(interactiveId.slice('av:col:'.length), 10);
        const pendingItem = session.pending_item;
        if (!pendingItem || !Array.isArray(pendingItem.colors) || !pendingItem.colors[idx]) {
          await this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick a style first:');
          return { success: true, output: inputData };
        }
        const chosenColor = pendingItem.colors[idx];
        pendingItem.selected_color = chosenColor.color;
        if (Array.isArray(chosenColor.images) && chosenColor.images[0]) {
          const colorImg = await abhayaCatalogService.resolveItemImageUrl(chosenColor.images[0]);
          if (colorImg) pendingItem.image_url = colorImg;
        }
        await this.advanceAfterColor(ctx, session, snapshot, pendingItem);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:msize:')) {
        const mSize = interactiveId.slice('av:msize:'.length);
        const pendingItem = session.pending_item;
        if (!pendingItem) {
          await this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick a style first:');
          return { success: true, output: inputData };
        }
        pendingItem.male_size = mSize;
        const fSizes = pendingItem.female_sizes?.length ? pendingItem.female_sizes : ['XS', 'S', 'M', 'L', 'XL'];
        session.pending_item = pendingItem;
        session.step = 'awaiting_female_size';
        await this.saveSession(session);
        await this.sendSizeListOrButtons(ctx, pendingItem, fSizes, 'av:fsize:', "Choose *Women's / Second Size*:");
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:fsize:')) {
        const fSize = interactiveId.slice('av:fsize:'.length);
        const pendingItem = session.pending_item;
        if (!pendingItem) {
          await this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick a style first:');
          return { success: true, output: inputData };
        }
        pendingItem.female_size = fSize;
        pendingItem.selected_size = `${pendingItem.male_size || ''}/${fSize}`;
        await this.promptQuantity(ctx, session, pendingItem);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:size:')) {
        const sz = interactiveId.slice('av:size:'.length);
        const pendingItem = session.pending_item;
        if (!pendingItem) {
          await this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick a style first:');
          return { success: true, output: inputData };
        }
        pendingItem.selected_size = sz;
        this.syncVariantPrice(pendingItem);
        await this.promptQuantity(ctx, session, pendingItem);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:qty:')) {
        const parts = interactiveId.split(':');
        await this.handleQtySelected(ctx, session, snapshot, parts[2], parts[3]);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('av:addon:')) {
        const parts = interactiveId.split(':');
        const itemId = parts[2];
        const qtyNum = parseInt(parts[3], 10) || 1;
        const addonToken = parts[4];

        let itemObj = session.pending_item;
        if (!itemObj || itemObj.id !== itemId) {
          const resolved = await abhayaCatalogService.resolveSelectedItem(snapshot, itemId);
          if (resolved.item_is_valid) {
            itemObj = {
              id: resolved.selected_item_id,
              product_id: resolved.selected_item_id,
              name: resolved.selected_item,
              price: Number(resolved.item_price) || 0,
              image_url: resolved.item_image_url || '',
              selected_color: resolved.colors?.[0]?.color || '',
              selected_size: resolved.sizes?.[0] || 'Free'
            };
          }
        }

        let addonObj = null;
        if (addonToken && addonToken !== 'skip') {
          if (session.pending_addon && session.pending_addon.id === addonToken) {
            addonObj = session.pending_addon;
          } else {
            const resolvedAddon = await abhayaCatalogService.resolveSelectedItem(snapshot, addonToken);
            if (resolvedAddon.item_is_valid) {
              addonObj = {
                id: resolvedAddon.selected_item_id,
                product_id: resolvedAddon.selected_item_id,
                name: resolvedAddon.selected_item,
                price: Number(resolvedAddon.item_price) || 0,
                image_url: resolvedAddon.item_image_url || '',
                color: resolvedAddon.colors?.[0]?.color || '',
                size: resolvedAddon.sizes?.[0] || 'Free'
              };
            }
          }
        }

        await this.commitItemAndShowCart(ctx, session, snapshot, itemObj, qtyNum, addonObj);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'av:cart:clear') {
        session.cart_items = [];
        session.pending_item = null;
        session.pending_addon = null;
        session.step = 'idle';
        await this.sendCategoriesPage(ctx, session, snapshot, 0, '🗑️ *Bag cleared!* Pick a collection to start fresh:');
        return { success: true, output: inputData };
      }

      if (interactiveId === 'av:cart:checkout') {
        await this.startCheckoutDetailsFlow(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'av:ship:use_saved') {
        const checkoutMeta = await this.sendPaymentCheckoutCta(ctx, session, snapshot);
        return { success: true, output: { ...inputData, ...(checkoutMeta || {}) } };
      }

      if (interactiveId === 'av:ship:edit') {
        session.customer_name = '';
        session.customer_email = '';
        session.customer_address = '';
        session.customer_city = '';
        session.customer_state = '';
        session.customer_zip = '';
        await this.askNextMissingShippingField(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (lowerText === 'cancel') {
        session.cart_items = [];
        session.pending_item = null;
        session.pending_addon = null;
        session.step = 'idle';
        await this.saveSession(session);
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: '❌ Bag cleared (no order was placed). Reply *shop* or *browse* anytime!'
        });
        return { success: true, output: inputData };
      }

      const isTextCheckoutStep = ['awaiting_name', 'awaiting_email', 'awaiting_address', 'awaiting_city_zip'].includes(
        session.step
      );

      if (!isTextCheckoutStep) {
        if (['browse', 'categories', 'category', 'collection', 'collections'].includes(lowerText)) {
          await this.sendCategoriesPage(ctx, session, snapshot, 0);
          return { success: true, output: inputData };
        }
        if (['bestsellers', 'bestseller', 'best sellers', 'specials'].includes(lowerText)) {
          await this.sendSpecialList(ctx, session, snapshot, 'recs');
          return { success: true, output: inputData };
        }
        if (['new', 'new arrivals', 'latest'].includes(lowerText)) {
          await this.sendSpecialList(ctx, session, snapshot, 'new');
          return { success: true, output: inputData };
        }
        if (['deals', 'offers', 'under 599', 'budget'].includes(lowerText)) {
          await this.sendSpecialList(ctx, session, snapshot, 'deals');
          return { success: true, output: inputData };
        }
        if (['track', 'track order', 'my order', 'status', 'order status'].includes(lowerText)) {
          await this.sendOrderTracking(ctx);
          return { success: true, output: inputData };
        }
        const trackOrderMatch = rawText.match(/^track\s+([a-z0-9-]+)$/i) || rawText.match(/^((?:avw|ord)-[a-z0-9]{4,})$/i);
        if (trackOrderMatch) {
          await this.sendOrderTracking(ctx, trackOrderMatch[1]);
          return { success: true, output: inputData };
        }
      }

      const alwaysResetWords = new Set(['restart', 'start', 'reset', 'shop', 'catalog', 'menu']);
      const greetingWords = new Set(['hi', 'hello', 'hlo', 'hii', 'hey', 'order']);
      if (alwaysResetWords.has(lowerText) || (!isTextCheckoutStep && greetingWords.has(lowerText))) {
        session.cart_items = [];
        session.pending_item = null;
        session.pending_addon = null;
        await this.sendWelcome(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_name') {
        const cleanName = sanitizeInput(rawText, 80);
        if (!cleanName || cleanName.length < 2) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please enter a valid full name for delivery:'
          });
          return { success: true, output: inputData };
        }
        session.customer_name = cleanName;
        await this.askNextMissingShippingField(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_email') {
        if (/^(skip|no|none|-)$/i.test(lowerText)) {
          session.customer_email = '__skipped__';
          await this.askNextMissingShippingField(ctx, session, snapshot);
          return { success: true, output: inputData };
        }
        const emailClean = rawText.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClean)) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please enter a valid email address (e.g. name@example.com), or reply *skip*:'
          });
          return { success: true, output: inputData };
        }
        session.customer_email = emailClean;
        await this.askNextMissingShippingField(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_address') {
        const cleanAddr = sanitizeInput(rawText, 240);
        if (!cleanAddr || cleanAddr.length < 5) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please enter your complete street address (House/Flat No, Street, Area):'
          });
          return { success: true, output: inputData };
        }
        session.customer_address = cleanAddr;
        await this.askNextMissingShippingField(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_city_zip') {
        const parsed = parseCityStateZip(rawText);
        if (!parsed) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please include both your *City* and *6-digit Pincode* (example: `Bangalore, Karnataka - 560064`):'
          });
          return { success: true, output: inputData };
        }
        session.customer_city = parsed.city;
        session.customer_state = parsed.state;
        session.customer_zip = parsed.zip;
        const checkoutMeta = await this.sendPaymentCheckoutCta(ctx, session, snapshot);
        return { success: true, output: { ...inputData, ...(checkoutMeta || {}) } };
      }

      if (session.step === 'awaiting_qty') {
        const digits = rawText.replace(/[^\d]/g, '');
        if (!digits) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please tap *1*, *2*, or *3* (or type a number), or reply *browse*.'
          });
          return { success: true, output: inputData };
        }
        await this.handleQtySelected(ctx, session, snapshot, session.pending_item?.id, digits);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_addon') {
        if (/^(yes|add|ok|sure)/i.test(lowerText) && session.pending_item && session.pending_addon) {
          return this.handleTurn({
            ...inputData,
            interactive_id: `av:addon:${session.pending_item.id}:${session.pending_qty}:${session.pending_addon.id}`
          });
        }
        if (/^(no|skip)/i.test(lowerText) && session.pending_item) {
          return this.handleTurn({
            ...inputData,
            interactive_id: `av:addon:${session.pending_item.id}:${session.pending_qty}:skip`
          });
        }
      }

      if (session.step === 'awaiting_cart_action') {
        if (/checkout|pay|proceed/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'av:cart:checkout' });
        }
        if (/clear|empty/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'av:cart:clear' });
        }
        if (/add|more|browse|menu/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'av:menu:0' });
        }
      }

      await this.sendWelcome(ctx, session, snapshot);
      return { success: true, output: inputData };
    } catch (err) {
      console.error('[AbhayaBot] Turn error:', err);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: '⚠️ Sorry, something went wrong. Reply *shop* to continue shopping!'
      }).catch(() => {});
      return { success: true, output: inputData, error: err.message };
    }
  }
}

export default new AbhayaVastraBotService();
