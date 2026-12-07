import crypto from 'crypto';
import {
  FiveStarBotSession,
  FiveStarCheckoutSession,
  WhatsappPhoneNumber
} from '../models/index.js';
import fivestarMenuService from './fivestar-menu.service.js';
import unifiedWhatsAppService from './whatsapp/unified-whatsapp.service.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';

const FIVESTAR_API_BASE = 'https://fivestarnelamangala.in/dashboard/api.php';
const PHONE_CACHE = new Map();
const PHONE_CACHE_TTL_MS = 60 * 1000;
const SESSION_CACHE = new Map();

function sanitizeName(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

class FiveStarBotService {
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

    let doc = await FiveStarBotSession.findOne({ session_key: key }).lean();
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
        order_type: 'takeaway',
        customer_name: '',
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
    await FiveStarBotSession.findOneAndUpdate(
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
          originalname: 'card.jpg',
          mimetype: imageUrl.endsWith('.png') ? 'image/png' : 'image/jpeg',
          buffer: null,
          url: imageUrl
        }
      });
    } catch (err) {
      console.warn(`[FiveStarBot] Card image header skipped (${imageUrl}):`, err.message);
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
          originalname: 'menu.jpg',
          mimetype: imageUrl.endsWith('.png') ? 'image/png' : 'image/jpeg',
          buffer: null,
          url: imageUrl
        }
      });
    } catch (err) {
      console.warn(`[FiveStarBot] Optional photo send skipped (${imageUrl}):`, err.message);
    }
  }

  async sendWelcome(ctx, session, snapshot) {
    session.step = 'idle';
    await this.saveSession(session);

    const deals = await fivestarMenuService.buildCravingDealsPayload(snapshot, { prefixed: true });
    const baseUrl = fivestarMenuService.getPublicOrderBaseUrl();
    const shortVisualUrl = baseUrl && session.short_code
      ? `${baseUrl}/api/fivestar/m/${session.short_code}`
      : (baseUrl ? `${baseUrl}/api/fivestar/order` : 'https://fivestarnelamangala.in/order');

    const banner = fivestarMenuService.getIstGreetingBanner();
    const totalItems = snapshot.items?.length || 74;
    const text =
      `${banner}\n` +
      `🍗 *Five Star Chicken — Nelamangala*\n` +
      `🟢 Kitchen Live • Ready in ~12–15 mins\n` +
      (deals.hero_caption ? `\n${deals.hero_caption}\n` : '\n') +
      `\nTap *Order Online* below to browse all ${totalItems} dishes with photos & pay securely.\n` +
      `💬 _Reply *track* anytime for live order status._`;

    const heroImg = deals.hero_image || '';
    const ctaUrlPayload = {
      messageType: 'interactive',
      interactiveType: 'cta_url',
      messageText: text,
      footerText: '100% Halal • Online Order & Razorpay',
      ...(heroImg && !String(heroImg).includes('{{')
        ? {
            mediaUrl: heroImg,
            file: {
              originalname: 'fivestar-menu.jpg',
              mimetype: heroImg.endsWith('.png') ? 'image/png' : 'image/jpeg',
              buffer: null,
              url: heroImg
            }
          }
        : {}),
      buttonParams: {
        display_text: 'Order Online 🍗',
        url: shortVisualUrl
      }
    };

    try {
      await this.sendMessage(ctx, ctaUrlPayload);
    } catch (ctaErr) {
      console.warn('[FiveStarBot] welcome cta_url failed, falling back to text link:', ctaErr.message);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: `${text}\n\n🔗 ${shortVisualUrl}`
      });
    }
  }

  async sendDealsList(ctx, session, snapshot) {
    const deals = await fivestarMenuService.buildCravingDealsPayload(snapshot, { prefixed: true });
    session.selected_category_id = 'deals';
    await this.saveSession(session);

    const bodyText =
      '🔥 *Curated Cravings — Chef Picks, Under ₹99 & Combos*\n\n' +
      'Tap *Pick Dish* below for an instant 1-tap order card with photo:';

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: '🔥 Deals & Cravings',
        body: bodyText,
        footer: 'Ready in ~12–15 mins • Nelamangala',
        buttonTitle: 'Pick Dish',
        sectionTitle: 'Top Picks & Value Deals',
        items: deals.dynamic_list_items
      }
    });
  }

  async sendCategoriesPage(ctx, session, snapshot, page = 0, prefixNote = '') {
    const pagePayload = fivestarMenuService.buildCategoryListPage(snapshot, page, { prefixed: true });
    session.cat_page = pagePayload.cat_page;
    session.item_page = 0;
    await this.saveSession(session);

    const bodyText =
      (prefixNote ? `${prefixNote}\n\n` : '') +
      `Browse all ${snapshot.categories.length} categories (${snapshot.items.length} dishes in stock). Tap *Browse Menu* below:`;

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: 'Five Star Full Menu',
        body: bodyText,
        footer: 'Fresh & Crispy • Nelamangala',
        buttonTitle: 'Browse Menu',
        sectionTitle: 'Menu Categories',
        items: pagePayload.dynamic_list_items
      }
    });
  }

  async sendRecommendations(ctx, session, snapshot) {
    const recs = await fivestarMenuService.buildRecommendationsPayload(snapshot, { prefixed: true });
    session.selected_category_id = 'recs';
    await this.saveSession(session);

    if (recs.recs_preview_image) {
      await this.sendOptionalPhoto(ctx, recs.recs_preview_image, recs.recs_preview_caption);
    }

    const bodyText = '⭐ Tap *Choose Special* below to view & order our top recommendations:';
    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      messageText: bodyText,
      listParams: {
        header: "Chef's Specials",
        body: bodyText,
        footer: 'Fresh & Crispy • Nelamangala',
        buttonTitle: 'Choose Special',
        sectionTitle: 'Recommended For You',
        items: recs.dynamic_list_items
      }
    });
  }

  async sendCategoryItems(ctx, session, snapshot, catId, page = 0) {
    const itemsPayload = await fivestarMenuService.buildCategoryItemsPage(snapshot, catId, page, {
      prefixed: true
    });

    if (!itemsPayload.category_is_valid) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick a valid category below:');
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
        header: itemsPayload.selected_category_name,
        body: itemsPayload.category_items_caption,
        footer: 'Tap an item to view its photo & order',
        buttonTitle: 'Choose Item',
        sectionTitle: 'Available Items',
        items: itemsPayload.dynamic_list_items
      }
    });
  }

  async sendItemAndAskQty(ctx, session, snapshot, itemId) {
    const resolved = await fivestarMenuService.resolveSelectedItem(snapshot, itemId);
    if (!resolved.item_is_valid) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Item not found. Please pick a dish from the menu:');
    }

    session.pending_item = {
      id: resolved.selected_item_id,
      name: resolved.selected_item,
      price: Number(resolved.item_price) || 0,
      image_url: resolved.item_image_url || ''
    };
    session.pending_addon = null;
    session.step = 'awaiting_qty';
    await this.saveSession(session);

    // Rich 1-card dish preview: photo header + item details + quick Qty buttons together
    await this.sendButtonCard(ctx, {
      imageUrl: resolved.item_image_url || '',
      messageText:
        `🍗 *${resolved.selected_item}* — ₹${resolved.item_price}\n` +
        `_${resolved.item_description}_\n\n` +
        `Select quantity below (or type any number):`,
      footerText: `${resolved.item_category_name} • Ready in ~12 mins`,
      buttonParams: [
        { id: `fs:qty:${resolved.selected_item_id}:1`, title: '1' },
        { id: `fs:qty:${resolved.selected_item_id}:2`, title: '2' },
        { id: `fs:qty:${resolved.selected_item_id}:3`, title: '3' }
      ]
    });
  }

  async handleQtySelected(ctx, session, snapshot, itemId, qtyNum) {
    let targetItem = session.pending_item;
    if (itemId && (!targetItem || targetItem.id !== itemId)) {
      const resolved = await fivestarMenuService.resolveSelectedItem(snapshot, itemId);
      if (resolved.item_is_valid) {
        targetItem = {
          id: resolved.selected_item_id,
          name: resolved.selected_item,
          price: Number(resolved.item_price) || 0,
          image_url: resolved.item_image_url || ''
        };
      }
    }

    if (!targetItem) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Please pick an item first:');
    }

    const parsedQty = Math.max(1, Math.min(50, parseInt(String(qtyNum), 10) || 1));
    session.pending_item = targetItem;
    session.pending_qty = parsedQty;

    const addonPayload = await fivestarMenuService.pickAddonSuggestion(snapshot, targetItem.id);
    if (!addonPayload.has_addon_suggestion) {
      return this.commitItemAndShowCart(ctx, session, targetItem, parsedQty, null);
    }

    session.pending_addon = {
      id: addonPayload.addon_id,
      name: addonPayload.addon_name,
      price: Number(addonPayload.addon_price) || 0,
      image_url: addonPayload.addon_image_url || ''
    };
    session.step = 'awaiting_addon';
    await this.saveSession(session);

    const addTitle = `Add (+₹${addonPayload.addon_price})`.slice(0, 20);
    await this.sendButtonCard(ctx, {
      imageUrl: addonPayload.addon_image_url || '',
      messageText:
        `🍟 *Complete Your Meal!*\n` +
        `Pair *${targetItem.name}* with *${addonPayload.addon_name}* for just *₹${addonPayload.addon_price}*?`,
      footerText: 'Tap Add or Skip below',
      buttonParams: [
        { id: `fs:addon:${targetItem.id}:${parsedQty}:${addonPayload.addon_id}`, title: addTitle },
        { id: `fs:addon:${targetItem.id}:${parsedQty}:skip`, title: 'No Thanks' }
      ]
    });
  }

  async commitItemAndShowCart(ctx, session, itemObj, qtyNum, addonObj = null) {
    const primaryEntry = itemObj
      ? {
          id: String(itemObj.id),
          name: String(itemObj.name),
          price: Number(itemObj.price) || 0,
          quantity: Math.max(1, parseInt(String(qtyNum), 10) || 1),
          image_url: String(itemObj.image_url || '')
        }
      : null;

    const addonEntry = addonObj
      ? {
          id: String(addonObj.id),
          name: String(addonObj.name),
          price: Number(addonObj.price) || 0,
          quantity: 1,
          image_url: String(addonObj.image_url || '')
        }
      : null;

    const cartState = fivestarMenuService.mergeCartItems(
      session.cart_items || [],
      primaryEntry,
      addonEntry
    );

    session.cart_items = cartState.cart_items;
    session.pending_item = null;
    session.pending_addon = null;
    session.pending_qty = 1;
    session.step = 'awaiting_cart_action';
    await this.saveSession(session);

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'button',
      footerText: 'No booking placed until online payment succeeds',
      messageText:
        `🛒 *Your Cart — Five Star Chicken*\n\n` +
        `${cartState.cart_summary}\n\n` +
        `*Total:* ₹${cartState.order_total} (${cartState.cart_item_count} items) • ~12–15 mins\n\n` +
        `Ready to checkout or want to add more?`,
      buttonParams: [
        { id: 'fs:cart:checkout', title: '💳 Checkout & Pay' },
        { id: 'fs:menu:0', title: '➕ Add More' },
        { id: 'fs:cart:clear', title: '🗑️ Clear Cart' }
      ]
    });
  }

  async sendOrderTypePrompt(ctx, session, snapshot) {
    if (!Array.isArray(session.cart_items) || session.cart_items.length === 0) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Your cart is empty. Pick an item below:');
    }

    session.step = 'awaiting_order_type';
    await this.saveSession(session);

    await this.sendMessage(ctx, {
      messageType: 'interactive',
      interactiveType: 'button',
      messageText: 'How would you like to receive your order?',
      buttonParams: [
        { id: 'fs:type:takeaway', title: '🛍️ Takeaway' },
        { id: 'fs:type:dine-in', title: '🍽️ Dine-In' }
      ]
    });
  }

  async sendPaymentCheckoutCta(ctx, session, snapshot) {
    const cartState = fivestarMenuService.formatCartSummary(session.cart_items || []);
    if (!cartState.cart_items.length) {
      return this.sendCategoriesPage(ctx, session, snapshot, 0, 'Your cart is empty. Pick a dish below:');
    }

    const token = crypto.randomBytes(16).toString('hex');
    const totalNum = Number(cartState.order_total) || 0;
    const orderType = session.order_type === 'dine-in' ? 'dine-in' : 'takeaway';

    await FiveStarCheckoutSession.create({
      token,
      user_id: ctx.userId,
      whatsapp_phone_id: ctx.whatsappPhoneNumberId || undefined,
      customer_phone: String(ctx.customerPhone || ''),
      customer_name: String(session.customer_name || 'Customer'),
      order_type: orderType,
      items: cartState.cart_items,
      subtotal: totalNum,
      total: totalNum,
      status: 'pending_payment'
    });

    const baseRoot = fivestarMenuService.getPublicOrderBaseUrl();
    const checkoutUrl = baseRoot
      ? `${baseRoot}/api/fivestar/checkout/${token}`
      : `https://fivestarnelamangala.in/order?type=${encodeURIComponent(orderType)}`;

    session.step = 'idle';
    session.last_checkout_token = token;
    await this.saveSession(session);

    const paymentText =
      `💳 *Complete Online Payment — ₹${cartState.order_total}*\n\n` +
      `*Cart Items (${cartState.cart_item_count}):*\n${cartState.cart_summary}\n\n` +
      `• *Order Type:* ${orderType}\n` +
      `• *Name:* ${session.customer_name || 'Customer'} (${ctx.customerPhone})\n` +
      `• *Total Payable:* ₹${cartState.order_total}\n\n` +
      `⚠️ *Pending payment:* Kitchen receives your order only after payment succeeds.`;

    const buttonText = `Pay ₹${cartState.order_total} Now`.slice(0, 20);
    const heroImg = cartState.cart_items.find((it) => it.image_url)?.image_url || '';
    try {
      await this.sendMessage(ctx, {
        messageType: 'interactive',
        interactiveType: 'cta_url',
        messageText: paymentText,
        footerText: 'Secure Razorpay Checkout',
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
      console.warn('[FiveStarBot] cta_url send failed, falling back to text link:', ctaErr.message);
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

  async sendOrderTracking(ctx) {
    try {
      const response = await fetch(
        `${FIVESTAR_API_BASE}?action=order_status&phone=${encodeURIComponent(ctx.customerPhone)}`,
        { method: 'GET', signal: AbortSignal.timeout(6500) }
      );
      const data = await response.json().catch(() => ({}));
      if (response.ok && data?.ok) {
        const billHref = data.bill_url
          ? (String(data.bill_url).startsWith('http') ? data.bill_url : `https://fivestarnelamangala.in${data.bill_url}`)
          : 'https://fivestarnelamangala.in/order';
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText:
            `📦 *Order Status — Five Star Chicken*\n\n` +
            `*Order #:* ${data.order_number || '-'}\n` +
            `*Status:* ${data.status || 'Active'}\n` +
            `*Total:* ₹${data.total ?? '-'}\n` +
            `*Live Bill:* ${billHref}`
        });
      } else {
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: `ℹ️ ${data?.message || 'No active paid order found for this number.'}\n\nReply *menu* anytime to place a new order.`
        });
      }
    } catch (err) {
      console.warn('[FiveStarBot] Order tracking failed:', err.message);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: 'ℹ️ Unable to check order status right now. Please try again in a moment or reply *menu*.'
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
        const forceRefresh = !interactiveId && ['hi', 'hello', 'hlo', 'hii', 'hey', 'menu', 'order', 'start', 'restart'].includes(lowerText);
        snapshot = await fivestarMenuService.getMenuSnapshot(forceRefresh);
      } catch (menuErr) {
        console.warn('[FiveStarBot] Menu snapshot error:', menuErr.message);
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: '🍗 *Five Star Chicken — Nelamangala*\n\nMenu service is temporarily busy. Please reply *menu* in a moment.'
        });
        return { success: true, output: inputData };
      }

      if (snapshot.store_open === false && interactiveId !== 'fs:track') {
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: `🍗 *Five Star Chicken — Nelamangala*\n\n🔴 ${snapshot.status_text}\n${snapshot.message || 'Please message us again during store hours!'}`
        });
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:track') {
        await this.sendOrderTracking(ctx);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:deals') {
        await this.sendDealsList(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:menu:0') {
        await this.sendCategoriesPage(ctx, session, snapshot, 0);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('fs:cpage:')) {
        const page = parseInt(interactiveId.split(':')[2], 10) || 0;
        await this.sendCategoriesPage(ctx, session, snapshot, page);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:recs') {
        await this.sendRecommendations(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('fs:cat:') || interactiveId.startsWith('fs:ipage:')) {
        const parts = interactiveId.split(':');
        const catId = parts[2];
        const page = parseInt(parts[3], 10) || 0;
        await this.sendCategoryItems(ctx, session, snapshot, catId, page);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('fs:item:')) {
        const itemId = interactiveId.slice('fs:item:'.length);
        await this.sendItemAndAskQty(ctx, session, snapshot, itemId);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('fs:qty:')) {
        const parts = interactiveId.split(':');
        await this.handleQtySelected(ctx, session, snapshot, parts[2], parts[3]);
        return { success: true, output: inputData };
      }

      if (interactiveId.startsWith('fs:addon:')) {
        const parts = interactiveId.split(':');
        const itemId = parts[2];
        const qtyNum = parseInt(parts[3], 10) || 1;
        const addonToken = parts[4];

        let itemObj = session.pending_item;
        if (!itemObj || itemObj.id !== itemId) {
          const resolved = await fivestarMenuService.resolveSelectedItem(snapshot, itemId);
          if (resolved.item_is_valid) {
            itemObj = {
              id: resolved.selected_item_id,
              name: resolved.selected_item,
              price: Number(resolved.item_price) || 0,
              image_url: resolved.item_image_url || ''
            };
          }
        }

        let addonObj = null;
        if (addonToken && addonToken !== 'skip') {
          if (session.pending_addon && session.pending_addon.id === addonToken) {
            addonObj = session.pending_addon;
          } else {
            const resolvedAddon = await fivestarMenuService.resolveSelectedItem(snapshot, addonToken);
            if (resolvedAddon.item_is_valid) {
              addonObj = {
                id: resolvedAddon.selected_item_id,
                name: resolvedAddon.selected_item,
                price: Number(resolvedAddon.item_price) || 0,
                image_url: resolvedAddon.item_image_url || ''
              };
            }
          }
        }

        await this.commitItemAndShowCart(ctx, session, itemObj, qtyNum, addonObj);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:cart:clear') {
        session.cart_items = [];
        session.pending_item = null;
        session.pending_addon = null;
        session.step = 'idle';
        await this.sendCategoriesPage(ctx, session, snapshot, 0, '🗑️ *Cart cleared!* Pick a category to start fresh:');
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:cart:checkout') {
        await this.sendOrderTypePrompt(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:type:takeaway' || interactiveId === 'fs:type:dine-in') {
        if (!Array.isArray(session.cart_items) || session.cart_items.length === 0) {
          await this.sendCategoriesPage(ctx, session, snapshot, 0, 'Your cart is empty. Pick an item below:');
          return { success: true, output: inputData };
        }
        session.order_type = interactiveId === 'fs:type:dine-in' ? 'dine-in' : 'takeaway';
        if (session.customer_name && session.customer_name.trim()) {
          const checkoutMeta = await this.sendPaymentCheckoutCta(ctx, session, snapshot);
          return { success: true, output: { ...inputData, ...(checkoutMeta || {}) } };
        }
        session.step = 'awaiting_name';
        await this.saveSession(session);
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: `Got it (*${session.order_type}*). Please enter your *full name* to get your payment link:`
        });
        return { success: true, output: inputData };
      }

      if (interactiveId === 'fs:pay:confirm') {
        const checkoutMeta = await this.sendPaymentCheckoutCta(ctx, session, snapshot);
        return { success: true, output: { ...inputData, ...(checkoutMeta || {}) } };
      }

      if (interactiveId === 'fs:pay:cancel' || lowerText === 'cancel') {
        session.cart_items = [];
        session.pending_item = null;
        session.pending_addon = null;
        session.step = 'idle';
        await this.saveSession(session);
        await this.sendMessage(ctx, {
          messageType: 'text',
          messageText: '❌ Order cancelled (nothing was booked). Reply *hi* or *menu* anytime!'
        });
        return { success: true, output: inputData };
      }

      const alwaysMenu = new Set(['menu', 'restart', 'start', 'reset']);
      const greetingWords = new Set(['hi', 'hello', 'hlo', 'hii', 'hey', 'order']);
      const trackWords = new Set(['track', 'track order', 'my order', 'status', 'order status']);
      if (alwaysMenu.has(lowerText) || (session.step !== 'awaiting_name' && greetingWords.has(lowerText))) {
        session.cart_items = [];
        session.pending_item = null;
        session.pending_addon = null;
        await this.sendWelcome(ctx, session, snapshot);
        return { success: true, output: inputData };
      }
      if (session.step !== 'awaiting_name' && trackWords.has(lowerText)) {
        await this.sendOrderTracking(ctx);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_name') {
        const cleanName = sanitizeName(rawText);
        if (!cleanName) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please enter a valid name for your order:'
          });
          return { success: true, output: inputData };
        }
        session.customer_name = cleanName;
        const checkoutMeta = await this.sendPaymentCheckoutCta(ctx, session, snapshot);
        return { success: true, output: { ...inputData, ...(checkoutMeta || {}) } };
      }

      if (session.step === 'awaiting_qty') {
        const digits = rawText.replace(/[^\d]/g, '');
        if (!digits) {
          await this.sendMessage(ctx, {
            messageType: 'text',
            messageText: 'Please tap *1*, *2*, or *3* (or type a number), or reply *menu*.'
          });
          return { success: true, output: inputData };
        }
        await this.handleQtySelected(ctx, session, snapshot, session.pending_item?.id, digits);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_order_type') {
        if (/dine/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'fs:type:dine-in' });
        }
        if (/take/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'fs:type:takeaway' });
        }
        await this.sendOrderTypePrompt(ctx, session, snapshot);
        return { success: true, output: inputData };
      }

      if (session.step === 'awaiting_addon') {
        if (/^(yes|add|ok|sure)/i.test(lowerText) && session.pending_item && session.pending_addon) {
          return this.handleTurn({
            ...inputData,
            interactive_id: `fs:addon:${session.pending_item.id}:${session.pending_qty}:${session.pending_addon.id}`
          });
        }
        if (/^(no|skip)/i.test(lowerText) && session.pending_item) {
          return this.handleTurn({
            ...inputData,
            interactive_id: `fs:addon:${session.pending_item.id}:${session.pending_qty}:skip`
          });
        }
      }

      if (session.step === 'awaiting_cart_action') {
        if (/checkout|pay|proceed/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'fs:cart:checkout' });
        }
        if (/clear|empty/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'fs:cart:clear' });
        }
        if (/add|more|menu/i.test(lowerText)) {
          return this.handleTurn({ ...inputData, interactive_id: 'fs:menu:0' });
        }
      }

      await this.sendWelcome(ctx, session, snapshot);
      return { success: true, output: inputData };
    } catch (err) {
      console.error('[FiveStarBot] Turn error:', err);
      await this.sendMessage(ctx, {
        messageType: 'text',
        messageText: '⚠️ Sorry, something went wrong. Reply *menu* to continue ordering!'
      }).catch(() => {});
      return { success: true, output: inputData, error: err.message };
    }
  }
}

export default new FiveStarBotService();
