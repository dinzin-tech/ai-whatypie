import {
  Contact,
  JathreBotSession,
  JathreConfig,
  JathreIncident,
  JathreLocation,
  WhatsappPhoneNumber,
  UserSetting,
  AIModel
} from '../models/index.js';
import unifiedWhatsAppService from './whatsapp/unified-whatsapp.service.js';
import jathreTicketService from './jathre-ticket.service.js';
import jathreConfigService from './jathre-config.service.js';
import {
  ENTRY_KEYWORDS,
  HANDOVER_KEYWORDS,
  MENU_RETURN_KEYWORDS,
  WELCOME_MESSAGES,
  MAIN_MENU_TEXT,
  MAIN_MENU_LIST_ITEMS,
  PROBLEM_CATEGORIES,
  LOCATION_CATEGORIES,
  MISSING_PERSON_MANDATORY_NOTICE,
  MISSING_PERSON_NOTICE_KN,
  AI_UNAVAILABLE_MESSAGE,
  AI_UNAVAILABLE_MESSAGE_KN,
  msg,
  formatMenuFooter
} from './jathre-i18n.service.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';
import { callAIModel } from '../utils/ai-utils.js';
import { getWhatsAppMediaUrl, downloadAndStoreMedia } from '../utils/whatsapp-message-handler.js';

const PHONE_CACHE = new Map();
const PHONE_CACHE_TTL_MS = 60 * 1000;

function extractLocationFromPayload(messagePayload, rawText) {
  const msgCtx = messagePayload?.messageContext || messagePayload;
  if (msgCtx?.type === 'location' && msgCtx.location) {
    return {
      latitude: Number(msgCtx.location.latitude),
      longitude: Number(msgCtx.location.longitude),
      name: msgCtx.location.name || msgCtx.location.address || ''
    };
  }
  if (typeof rawText === 'string' && rawText.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText);
      if (Number.isFinite(Number(parsed.latitude)) && Number.isFinite(Number(parsed.longitude))) {
        return {
          latitude: Number(parsed.latitude),
          longitude: Number(parsed.longitude),
          name: parsed.name || parsed.address || ''
        };
      }
    } catch {
      // ignore non-JSON
    }
  }
  return null;
}

function extractPhotoFromPayload(messagePayload) {
  if (!messagePayload) return null;
  if (messagePayload.file_url) return messagePayload.file_url;
  if (messagePayload.fileUrl) return messagePayload.fileUrl;
  if (messagePayload.mediaUrl) return messagePayload.mediaUrl;
  if (messagePayload.image_id) return `wa_media:${messagePayload.image_id}`;
  const msgCtx = messagePayload.messageContext;
  if (msgCtx?.type === 'image' && msgCtx.image?.id) {
    return `wa_media:${msgCtx.image.id}`;
  }
  return null;
}

function extractReadableLocation(messagePayload, rawText) {
  const loc = extractLocationFromPayload(messagePayload, rawText);
  if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) {
    return null;
  }
  const latStr = Number(loc.latitude).toFixed(5);
  const lngStr = Number(loc.longitude).toFixed(5);
  const readable = loc.name ? `${loc.name} (GPS: ${latStr}, ${lngStr})` : `GPS: ${latStr}, ${lngStr}`;
  return {
    latitude: loc.latitude,
    longitude: loc.longitude,
    text: readable
  };
}

function isUsableText(rawText) {
  if (!rawText) return false;
  const trimmed = String(rawText).trim();
  if (!trimmed) return false;
  if (/^\[(unknown|unsupported|sticker|audio|video|image|document|reaction)\b.*\]$/i.test(trimmed)) {
    return false;
  }
  return true;
}

function parseLanguageFromContact(contact) {
  if (!contact) return null;
  const cf = contact.custom_fields;
  let val = null;
  if (cf instanceof Map) {
    val = cf.get('language');
  } else if (cf && typeof cf === 'object') {
    val = cf.language;
  }
  if (!val) return null;
  const lower = String(val).trim().toLowerCase();
  if (['kn', 'kannada', 'ಕನ್ನಡ'].includes(lower)) return 'kn';
  if (['en', 'english'].includes(lower)) return 'en';
  return null;
}

class JathreBotService {
  clearCaches() {
    PHONE_CACHE.clear();
  }

  getSessionKey(userId, phoneMongoId, visitorPhone) {
    const digits = normalizeStoredPhone(visitorPhone) || String(visitorPhone || '').trim();
    return `${String(userId)}:${String(phoneMongoId)}:${digits}`;
  }

  async resolvePhoneDoc(whatsappPhoneNumberId) {
    if (!whatsappPhoneNumberId) return null;
    const key = String(whatsappPhoneNumberId);
    const cached = PHONE_CACHE.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.doc;
    }
    const doc = await WhatsappPhoneNumber.findById(whatsappPhoneNumberId).populate('waba_id').lean();
    if (doc) {
      PHONE_CACHE.set(key, { doc, expiresAt: Date.now() + PHONE_CACHE_TTL_MS });
    }
    return doc;
  }

  async getSession(userId, phoneMongoId, visitorPhone, contact = null) {
    const key = this.getSessionKey(userId, phoneMongoId, visitorPhone);
    let session = await JathreBotSession.findOne({ session_key: key });
    const contactLang = parseLanguageFromContact(contact);

    if (!session) {
      session = await JathreBotSession.create({
        session_key: key,
        user_id: userId,
        whatsapp_phone_id: phoneMongoId,
        visitor_phone: normalizeStoredPhone(visitorPhone) || String(visitorPhone || ''),
        contact_id: contact?._id || null,
        language: contactLang,
        step: 'idle',
        flow_type: '',
        draft_data: {},
        invalid_attempts: 0,
        human_handover_active: false,
        last_message_at: new Date()
      });
    } else if (!session.language && contactLang) {
      session.language = contactLang;
      await session.save();
    }
    return session;
  }

  async hasPendingInputStep(userId, phoneMongoId, visitorPhone) {
    const key = this.getSessionKey(userId, phoneMongoId, visitorPhone);
    const session = await JathreBotSession.findOne({ session_key: key }).lean();
    if (!session) return false;
    return Boolean(session.human_handover_active || (session.step && session.step !== 'idle'));
  }

  async persistLanguage(contactId, session, lang) {
    const normalized = lang === 'kn' ? 'kn' : 'en';
    const label = normalized === 'kn' ? 'Kannada' : 'English';
    session.language = normalized;
    await session.save();

    if (contactId) {
      try {
        const contactDoc = await Contact.findById(contactId);
        if (contactDoc) {
          if (!(contactDoc.custom_fields instanceof Map)) {
            contactDoc.custom_fields = new Map(Object.entries(contactDoc.custom_fields || {}));
          }
          contactDoc.custom_fields.set('language', label);
          contactDoc.markModified('custom_fields');
          await contactDoc.save();
        }
      } catch (err) {
        console.warn('[JathreBot] Failed to persist contact custom_fields.language:', err.message);
      }
    }
  }

  async resolveAndPersistPhoto(ctx, messagePayload) {
    const raw = extractPhotoFromPayload(messagePayload);
    if (!raw) return null;
    if (!raw.startsWith('wa_media:')) return raw;

    const mediaId = raw.replace('wa_media:', '').trim();
    const accessToken = ctx.phoneDoc?.waba_id?.access_token;
    if (!mediaId || !accessToken) return raw;

    try {
      const mediaUrl = await getWhatsAppMediaUrl(mediaId, accessToken);
      const mimeType = messagePayload?.messageContext?.image?.mime_type || 'image/jpeg';
      const storedUrl = await downloadAndStoreMedia(mediaUrl, accessToken, mimeType, 'image', ctx.userId);
      return storedUrl || raw;
    } catch (err) {
      console.warn('[JathreBot] Photo fallback download failed:', err.message);
      return raw;
    }
  }

  sanitizeInteractivePayload(base) {
    const out = { ...base };
    if (out.footerText) out.footerText = String(out.footerText).trim().slice(0, 60);
    if (out.interactiveType === 'button' && Array.isArray(out.buttonParams)) {
      out.buttonParams = out.buttonParams
        .slice(0, 3)
        .map((b, idx) => ({
          id: String(b.id || `btn_${idx}`).slice(0, 256),
          title: String(b.title || `Option ${idx + 1}`).trim().slice(0, 20) || `Opt ${idx + 1}`
        }));
    }
    if (out.interactiveType === 'cta_url' && out.buttonParams) {
      out.buttonParams = {
        display_text: String(out.buttonParams.display_text || 'Open Jathre Portal').trim().slice(0, 20) || 'Open Jathre Portal',
        url: String(out.buttonParams.url || '').trim()
      };
    }
    if (out.interactiveType === 'list' && out.listParams) {
      const items = Array.isArray(out.listParams.items) ? out.listParams.items.slice(0, 10) : [];
      out.listParams = {
        ...out.listParams,
        header: String(out.listParams.header || 'Menu').trim().slice(0, 60),
        body: String(out.messageText || out.listParams.body || 'Please select an option').slice(0, 1024),
        buttonTitle: String(out.listParams.buttonTitle || 'Select').trim().slice(0, 20),
        sectionTitle: String(out.listParams.sectionTitle || 'Options').trim().slice(0, 24),
        ...(out.listParams.footer ? { footer: String(out.listParams.footer).trim().slice(0, 60) } : {}),
        items: items.map((it, idx) => ({
          id: String(it.id || `item_${idx}`).slice(0, 200),
          title: String(it.title || `Option ${idx + 1}`).trim().slice(0, 24) || `Option ${idx + 1}`,
          ...(it.description ? { description: String(it.description).trim().slice(0, 72) } : {})
        }))
      };
    }
    return out;
  }

  async sendSafe(ctx, payload) {
    const rawBase = {
      recipientNumber: ctx.visitorPhone,
      whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
      contactId: ctx.contactId || undefined,
      providerType: ctx.phoneDoc?.waba_id?.provider || 'business_api',
      ...(ctx.phoneDoc ? { whatsappPhoneNumber: ctx.phoneDoc } : {}),
      ...payload
    };
    const base = rawBase.messageType === 'interactive'
      ? this.sanitizeInteractivePayload(rawBase)
      : rawBase;

    const isCtaUrl =
      base.interactiveType === 'cta_url' &&
      /^https?:\/\//i.test(String(base.buttonParams?.url || ''));

    const usePlainNumberedWebMode =
      base.providerType === 'baileys' ||
      (!isCtaUrl && ctx.messagingMode !== 'interactive') ||
      String(base.messageText || '').length > 1000;

    // WhatsApp Web / Baileys compatible mode (or interactive bodies > 1024 chars): send clean numbered text instead of interactive widgets
    if (base.messageType === 'interactive' && usePlainNumberedWebMode) {
      const fallbackText = this.buildInteractiveFallbackText(base);
      return unifiedWhatsAppService.sendMessage(ctx.userId, {
        ...base,
        messageType: 'text',
        interactiveType: undefined,
        buttonParams: undefined,
        listParams: undefined,
        footerText: undefined,
        messageText: fallbackText
      });
    }

    try {
      return await unifiedWhatsAppService.sendMessage(ctx.userId, base);
    } catch (err) {
      // If interactive message fails (e.g. unsupported client/provider or #131009), automatically fall back to numbered text!
      if (base.messageType === 'interactive') {
        console.warn('[JathreBot] Interactive send failed, falling back to text:', err.message);
        const fallbackText = this.buildInteractiveFallbackText(base);
        return unifiedWhatsAppService.sendMessage(ctx.userId, {
          ...base,
          messageType: 'text',
          interactiveType: undefined,
          buttonParams: undefined,
          listParams: undefined,
          footerText: undefined,
          messageText: fallbackText
        });
      }
      throw err;
    }
  }

  buildInteractiveFallbackText(payload) {
    const parts = [];
    const mainText = String(payload.messageText || '').trim();
    if (mainText) parts.push(mainText);

    if (payload.interactiveType === 'button' && Array.isArray(payload.buttonParams)) {
      const ids = payload.buttonParams.map((b) => String(b.id || ''));
      const isKn = payload._lang === 'kn';
      if (ids.includes('js:cmd:menu') && ids.includes('js:cmd:volunteer')) {
        parts.push(
          isKn
            ? '━━━━━━━━━━━━━━\n• ಮುಖ್ಯ ಮೆನುಗೆ *0* ಅಥವಾ *ಮೆನು* ಕಳುಹಿಸಿ\n• ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಮಾತನಾಡಲು *9* ಕಳುಹಿಸಿ'
            : '━━━━━━━━━━━━━━\n• Reply *0* or *MENU* for Main Menu\n• Reply *9* or *VOLUNTEER* to talk to a Volunteer'
        );
      } else if (ids.some((id) => id.includes('skip_gps') || id.includes('skip_photo') || id.includes('skip_contact'))) {
        parts.push(
          isKn
            ? '👉 ಇದನ್ನು ಬಿಟ್ಟು ಮುಂದುವರಿಯಲು *SKIP* ಅಥವಾ *ಇಲ್ಲ* ಕಳುಹಿಸಿ.'
            : '👉 Reply *SKIP* to continue without this.'
        );
      } else {
        const hasNumberedAlready = /(^|\n)\s*1\.\s+/.test(mainText);
        if (!hasNumberedAlready) {
          parts.push(
            payload.buttonParams
              .map((b, i) => {
                const t = String(b.title || '').trim();
                return /^\d+\.\s*/.test(t) ? t : `${i + 1}. ${t}`;
              })
              .join('\n')
          );
        }
      }
    } else if (payload.interactiveType === 'cta_url' && payload.buttonParams?.url) {
      const label = String(payload.buttonParams.display_text || 'Open Portal').trim();
      parts.push(`🔗 *${label}*\n${payload.buttonParams.url}`);
    } else if (payload.interactiveType === 'list' && Array.isArray(payload.listParams?.items)) {
      if (!mainText) {
        parts.push(payload.listParams.items.map((item) => item.title).join('\n'));
      }
    }
    if (payload.footerText && !mainText.includes(payload.footerText)) {
      parts.push(payload.footerText);
    }
    return parts.join('\n\n');
  }

  async sendText(ctx, text) {
    return this.sendSafe(ctx, {
      messageType: 'text',
      messageText: text
    });
  }

  async sendButtons(ctx, messageText, buttons, footerText = '', lang = null) {
    return this.sendSafe(ctx, {
      messageType: 'interactive',
      interactiveType: 'button',
      _lang: lang || undefined,
      messageText,
      footerText,
      buttonParams: buttons.slice(0, 3).map((b) => ({
        id: b.id,
        title: String(b.title).slice(0, 20)
      }))
    });
  }

  async sendPortalCtaButton(ctx, lang = 'en') {
    const normalizedLang = lang === 'kn' ? 'kn' : 'en';
    const portalUrl = jathreConfigService.buildPublicPortalUrl({
      phone: ctx.visitorPhone,
      lang: normalizedLang,
      config: ctx.cfgDoc
    });
    if (!portalUrl) return null;

    const bodyText = normalizedLang === 'kn'
      ? '🌐 *ಜಾತ್ರೆ ಸಹಾಯಕ ವೆಬ್ ಪೋರ್ಟಲ್*\n\nಸುಲಭ ದೂರು ಫಾರ್ಮ್, ಲೈವ್ ನಕ್ಷೆ, ಫೋಟೋ ಅಪ್‌ಲೋಡ್ ಮತ್ತು ದೂರಿನ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಲು ಕೆಳಗಿನ ಬಟನ್ ಒತ್ತಿ.'
      : '🌐 *Jathre Sahayaka Web Portal*\n\nTap the button below to open easy complaint forms, live facility map, photo upload & ticket status.';

    return this.sendSafe(ctx, {
      messageType: 'interactive',
      interactiveType: 'cta_url',
      _lang: normalizedLang,
      messageText: bodyText,
      footerText: 'Powered by WhatyPie',
      buttonParams: {
        display_text: normalizedLang === 'kn' ? 'ಪೋರ್ಟಲ್ ತೆರೆಯಿರಿ' : 'Open Jathre Portal',
        url: portalUrl
      }
    });
  }

  async sendLanguagePrompt(ctx, preferredWelcomeLang = 'en') {
    const baseWelcome = preferredWelcomeLang === 'kn' ? WELCOME_MESSAGES.kn : WELCOME_MESSAGES.en;
    await this.sendButtons(
      ctx,
      baseWelcome,
      [
        { id: 'js:lang:kn', title: '1. ಕನ್ನಡ' },
        { id: 'js:lang:en', title: '2. English' }
      ],
      'Powered by WhatyPie',
      preferredWelcomeLang
    );
    await this.sendPortalCtaButton(ctx, preferredWelcomeLang);
  }

  async sendMainMenu(ctx, lang) {
    const items = MAIN_MENU_LIST_ITEMS[lang] || MAIN_MENU_LIST_ITEMS.en;
    const bodyText = MAIN_MENU_TEXT[lang] || MAIN_MENU_TEXT.en;
    await this.sendSafe(ctx, {
      messageType: 'interactive',
      interactiveType: 'list',
      _lang: lang,
      messageText: bodyText,
      footerText: 'Powered by WhatyPie',
      listParams: {
        header: lang === 'kn' ? 'ಜಾತ್ರೆ ಸಹಾಯಕ ಮೆನು' : 'Jathre Sahayaka Menu',
        body: bodyText,
        buttonTitle: lang === 'kn' ? 'ಆಯ್ಕೆ ಮಾಡಿ' : 'Select Option',
        sectionTitle: lang === 'kn' ? 'ಸಹಾಯ ಸೇವೆಗಳು' : 'Visitor Services',
        items: items.map((it) => ({
          id: it.id,
          title: String(it.title).slice(0, 24),
          description: String(it.description || '').slice(0, 72)
        })),
        footer: 'Powered by WhatyPie'
      }
    });
    await this.sendPortalCtaButton(ctx, lang);
  }

  async sendReturnMenuButtons(ctx, lang, text) {
    await this.sendButtons(
      ctx,
      text,
      [
        { id: 'js:cmd:menu', title: lang === 'kn' ? 'ಮುಖ್ಯ ಮೆನು' : 'Main Menu' },
        { id: 'js:cmd:volunteer', title: lang === 'kn' ? 'ಸ್ವಯಂಸೇವಕರು' : 'Talk to Volunteer' }
      ],
      formatMenuFooter(lang),
      lang
    );
  }

  async triggerHumanHandover(ctx, session, {
    reason = 'Visitor requested human volunteer',
    team = 'General Support Team',
    ticketId = null,
    isCritical = false
  } = {}) {
    const lang = session.language || 'en';
    session.human_handover_active = true;
    session.step = 'human_handover';
    session.invalid_attempts = 0;
    await session.save();

    let createdIncident = null;
    if (!ticketId) {
      const res = await jathreTicketService.createIncident({
        userId: ctx.userId,
        whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
        contactId: ctx.contactId,
        whatsappNumber: ctx.visitorPhone,
        visitorName: ctx.visitorName,
        language: lang,
        category: isCritical ? 'MISSING_PERSON' : 'GENERAL',
        description: reason,
        isImmediateDanger: isCritical,
        metadata: {
          handover_reason: reason,
          draft_data: session.draft_data || {}
        }
      });
      createdIncident = res.incident;
      ticketId = createdIncident.ticket_id;
    }

    const noteSummary = [
      `[Jathre Sahayaka Human Handover]`,
      `Ticket: ${ticketId}`,
      `Team: ${team}`,
      `Reason: ${reason}`,
      `Language: ${lang === 'kn' ? 'Kannada' : 'English'}`,
      session.draft_data && Object.keys(session.draft_data).length > 0
        ? `Collected info: ${JSON.stringify(session.draft_data)}`
        : ''
    ].filter(Boolean).join('\n');

    await jathreTicketService.syncTeamInboxHandover({
      userId: ctx.userId,
      contactId: ctx.contactId,
      whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
      senderNumber: ctx.visitorPhone,
      recipientNumber: ctx.recipientNumber || ctx.phoneDoc?.display_phone_number || '',
      noteText: noteSummary,
      tagName: isCritical ? 'JATHRE-CRITICAL' : 'JATHRE-HANDOVER'
    });

    if (isCritical) {
      return;
    }

    const reply = msg(
      lang,
      `🤝 Connecting you with a human volunteer (${team}).\nReference Ticket: *${ticketId}*\n\nA volunteer will review your chat history and respond here shortly.\n\n_(Automated replies are paused while a volunteer assists you. Reply MENU anytime to return to the automated menu.)_`,
      `🤝 ನಿಮ್ಮನ್ನು ಮಾನವ ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸಲಾಗುತ್ತಿದೆ (${team}).\nಉಲ್ಲೇಖ ಟಿಕೆಟ್: *${ticketId}*\n\nಸ್ವಯಂಸೇವಕರು ನಿಮ್ಮ ಸಂದೇಶಗಳನ್ನು ಪರಿಶೀಲಿಸಿ ಶೀಘ್ರದಲ್ಲೇ ಉತ್ತರಿಸುತ್ತಾರೆ.\n\n_(ಸ್ವಯಂಸೇವಕರು ಸಹಾಯ ಮಾಡುವಾಗ ಸ್ವಯಂಚಾಲಿತ ಉತ್ತರಗಳನ್ನು ವಿರಾಮಗೊಳಿಸಲಾಗಿದೆ. ಮೆನುಗೆ ಮರಳಲು MENU ಎಂದು ಕಳುಹಿಸಿ.)_`
    );
    await this.sendText(ctx, reply);
  }

  async handleTurn(eventData) {
    let ctx = null;
    let session = null;
    try {
      const result = await this._executeTurn(eventData, (resolvedCtx, resolvedSession) => {
        ctx = resolvedCtx;
        session = resolvedSession;
      });
      return result;
    } catch (err) {
      console.error(`[JathreBot] Unexpected handleTurn error at step=${session?.step || 'unknown'}:`, err);
      if (ctx?.visitorPhone && ctx?.userId && ctx?.whatsappPhoneNumberId) {
        const lang = session?.language === 'kn' ? 'kn' : 'en';
        try {
          if (session) {
            session.step = session.language ? 'main_menu' : 'idle';
            session.flow_type = '';
            session.draft_data = {};
            await session.save();
          }
          await this.sendReturnMenuButtons(
            ctx,
            lang,
            msg(
              lang,
              '⚠️ Sorry, we hit a temporary issue processing that step. Please tap *Main Menu* or try again.',
              '⚠️ ಕ್ಷಮಿಸಿ, ತಾತ್ಕಾಲಿಕ ತಾಂತ್ರಿಕ ದೋಷ ಉಂಟಾಗಿದೆ. ದಯವಿಟ್ಟು *ಮುಖ್ಯ ಮೆನು* ಒತ್ತಿ ಅಥವಾ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
            )
          );
        } catch (recoveryErr) {
          console.error('[JathreBot] Recovery reply failed:', recoveryErr.message);
        }
      }
      return { handled: false, error: err.message };
    }
  }

  async _executeTurn(eventData, onContextReady = null) {
    const {
      message,
      interactive_id: interactiveId,
      messagePayload,
      senderNumber,
      recipientNumber,
      userId,
      contactId,
      contact,
      whatsappPhoneNumberId
    } = eventData;

    const visitorPhone = normalizeStoredPhone(senderNumber) || String(senderNumber || '').trim();
    const phoneDoc = await this.resolvePhoneDoc(whatsappPhoneNumberId);
    const contactDoc = contact || (contactId ? await Contact.findById(contactId).lean() : null);
    const visitorName = contactDoc?.name && contactDoc.name !== visitorPhone ? contactDoc.name : '';
    const cfgDoc = await JathreConfig.findOne({ user_id: userId }).select('messaging_mode public_web_url').lean().catch(() => null);
    const messagingMode =
      phoneDoc?.waba_id?.provider === 'baileys'
        ? 'numbered_text'
        : (cfgDoc?.messaging_mode || 'numbered_text');

    const ctx = {
      userId,
      whatsappPhoneNumberId,
      phoneDoc,
      visitorPhone,
      recipientNumber: recipientNumber || phoneDoc?.display_phone_number || '',
      contactId: contactDoc?._id || contactId || null,
      visitorName,
      messagingMode,
      cfgDoc
    };

    const session = await this.getSession(userId, whatsappPhoneNumberId, visitorPhone, contactDoc);
    if (onContextReady) onContextReady(ctx, session);
    session.last_message_at = new Date();
    if (!session.contact_id && ctx.contactId) {
      session.contact_id = ctx.contactId;
    }

    const rawText = typeof message === 'string'
      ? message.trim()
      : (message?.body ? String(message.body).trim() : '');
    const usableText = isUsableText(rawText) ? rawText : '';
    const lowerText = usableText.toLowerCase();
    const cleanInteractive = String(interactiveId || '').trim();

    // Global command: Language switch
    if (lowerText === 'lang' || lowerText === 'language' || cleanInteractive === 'js:cmd:lang') {
      session.step = 'awaiting_language';
      session.flow_type = '';
      session.draft_data = {};
      session.human_handover_active = false;
      await session.save();
      await this.sendLanguagePrompt(ctx, session.language || 'en');
      return { handled: true, action: 'language_prompt' };
    }

    // Global command: Return to menu
    if (
      cleanInteractive === 'js:cmd:menu' ||
      MENU_RETURN_KEYWORDS.includes(lowerText)
    ) {
      session.human_handover_active = false;
      session.invalid_attempts = 0;
      if (!session.language) {
        session.step = 'awaiting_language';
        await session.save();
        await this.sendLanguagePrompt(ctx, 'en');
        return { handled: true, action: 'language_prompt' };
      }
      session.step = 'main_menu';
      session.flow_type = '';
      session.draft_data = {};
      await session.save();
      await this.sendMainMenu(ctx, session.language);
      return { handled: true, action: 'main_menu' };
    }

    const isEntryKeywordGlobal = ENTRY_KEYWORDS.some((kw) => lowerText === kw);
    const isAnyGlobalInteractive =
      cleanInteractive.startsWith('js:menu:') ||
      cleanInteractive.startsWith('js:lang:') ||
      cleanInteractive.startsWith('js:loc:') ||
      cleanInteractive.startsWith('js:probcat:') ||
      cleanInteractive === 'js:lf:lost' ||
      cleanInteractive === 'js:lf:found';

    // If human handover is active, allow explicit menu/entry/interactive buttons to re-enter bot,
    // while keeping normal free-text messages paused so AI never pretends to be a human agent.
    if (session.human_handover_active && !isEntryKeywordGlobal && !isAnyGlobalInteractive) {
      await session.save();
      return { handled: true, action: 'human_handover_paused' };
    }

    if (session.human_handover_active && (isEntryKeywordGlobal || isAnyGlobalInteractive)) {
      session.human_handover_active = false;
      session.invalid_attempts = 0;
    }

    // Global trigger: Human handover keywords
    if (
      cleanInteractive === 'js:cmd:volunteer' ||
      cleanInteractive === 'js:menu:9' ||
      HANDOVER_KEYWORDS.includes(lowerText) ||
      (session.step === 'main_menu' && lowerText === '9')
    ) {
      if (session.human_handover_active) {
        const activeLang = session.language || 'en';
        await this.sendReturnMenuButtons(
          ctx,
          activeLang,
          msg(
            activeLang,
            '🤝 Your chat is already queued for a human volunteer. Please type your details here or tap Main Menu.',
            '🤝 ನಿಮ್ಮ ಚಾಟ್ ಈಗಾಗಲೇ ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಸಂಪರ್ಕದಲ್ಲಿದೆ. ದಯವಿಟ್ಟು ಇಲ್ಲಿ ಸಂದೇಶ ಕಳುಹಿಸಿ ಅಥವಾ ಮುಖ್ಯ ಮೆನು ಒತ್ತಿ.'
          )
        );
        return { handled: true, action: 'human_handover_already_active' };
      }
      await this.triggerHumanHandover(ctx, session, {
        reason: usableText || 'Visitor selected Talk to a Volunteer (9)',
        team: 'General Support Team'
      });
      return { handled: true, action: 'human_handover' };
    }

    // Language Selection Step
    if (
      session.step === 'awaiting_language' ||
      cleanInteractive === 'js:lang:kn' ||
      cleanInteractive === 'js:lang:en'
    ) {
      let chosen = null;
      if (cleanInteractive === 'js:lang:kn' || ['1', 'kn', 'kannada', 'ಕನ್ನಡ'].includes(lowerText)) {
        chosen = 'kn';
      } else if (cleanInteractive === 'js:lang:en' || ['2', 'en', 'english'].includes(lowerText)) {
        chosen = 'en';
      }

      if (chosen) {
        await this.persistLanguage(ctx.contactId, session, chosen);
        session.step = 'main_menu';
        session.invalid_attempts = 0;
        await session.save();
        await this.sendMainMenu(ctx, chosen);
        return { handled: true, action: 'language_selected', language: chosen };
      }

      // Invalid language choice
      session.invalid_attempts = (session.invalid_attempts || 0) + 1;
      if (session.invalid_attempts >= 3) {
        await this.triggerHumanHandover(ctx, session, {
          reason: 'Repeated invalid responses during language selection',
          team: 'General Support Team'
        });
        return { handled: true, action: 'handover_invalid_limit' };
      }
      await session.save();
      await this.sendLanguagePrompt(ctx, 'en');
      return { handled: true, action: 'language_retry' };
    }

    // Entry greeting keywords
    const isEntryKeyword = ENTRY_KEYWORDS.some((kw) => lowerText === kw);
    if (isEntryKeyword || (!session.language && session.step === 'idle' && !isAnyGlobalInteractive)) {
      session.invalid_attempts = 0;
      if (!session.language) {
        session.step = 'awaiting_language';
        await session.save();
        const isKannadaEntry = ['ನಮಸ್ಕಾರ', 'ಸಹಾಯ'].includes(rawText);
        await this.sendLanguagePrompt(ctx, isKannadaEntry ? 'kn' : 'en');
        return { handled: true, action: 'welcome_language_prompt' };
      }
      session.step = 'main_menu';
      session.flow_type = '';
      session.draft_data = {};
      await session.save();
      await this.sendMainMenu(ctx, session.language);
      return { handled: true, action: 'main_menu' };
    }

    const lang = session.language || 'en';

    // Global interactive menu & list selections — always respond even if tapped from an older message in chat!
    if (cleanInteractive.startsWith('js:menu:')) {
      const opt = cleanInteractive.replace('js:menu:', '');
      return this.enterMenuOption(ctx, session, lang, opt);
    }
    if (cleanInteractive.startsWith('js:loc:')) {
      session.flow_type = 'LOCATION_DIRECTIONS';
      session.step = 'loc_category';
      return this.handleLocationDirectionsFlow(ctx, session, lang, rawText, cleanInteractive);
    }
    if (cleanInteractive.startsWith('js:probcat:')) {
      session.flow_type = 'REPORT_PROBLEM';
      session.step = 'prob_category';
      session.draft_data = {};
      return this.handleProblemFlow(ctx, session, lang, rawText, cleanInteractive, messagePayload);
    }
      if (cleanInteractive === 'js:lf:lost' || cleanInteractive === 'js:lf:found') {
      session.flow_type = 'LOST_FOUND';
      session.step = 'lf_branch';
      session.draft_data = {};
      return this.handleLostFoundFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }

    if (cleanInteractive.startsWith('js:veh:') && !session.step.startsWith('park_')) {
      session.flow_type = 'PARKING';
      session.step = 'park_vehicle';
      session.draft_data = {};
      return this.handleParkingFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }

    // Direct critical missing-person keyword detection even from idle/menu
    if (
      session.step === 'idle' ||
      session.step === 'main_menu'
    ) {
      if (
        cleanInteractive.startsWith('js:menu:') ||
        ['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(lowerText)
      ) {
        const opt = cleanInteractive.startsWith('js:menu:')
          ? cleanInteractive.replace('js:menu:', '')
          : lowerText;
        return this.enterMenuOption(ctx, session, lang, opt);
      }

      if (
        lowerText.includes('missing child') ||
        lowerText.includes('missing person') ||
        lowerText.includes('child missing') ||
        lowerText.includes('ಕಾಣೆ')
      ) {
        return this.enterMenuOption(ctx, session, lang, '3');
      }

      if (
        /\b(violence|fight|fighting|assault|attack|theft|robbery|harass|police)\b/i.test(lowerText) ||
        /ಗಲಾಟೆ|ಹಿಂಸೆ|ಹೊಡೆದಾಟ|ಕಳ್ಳತನ|ಪೊಲೀಸ್/.test(usableText)
      ) {
        session.flow_type = 'REPORT_PROBLEM';
        session.invalid_attempts = 0;
        session.draft_data = { category: 'VIOLENCE', subcategory: 'Violence / Safety / Police' };
        session.step = 'prob_description';
        await session.save();
        await this.sendText(
          ctx,
          msg(
            lang,
            '🚨 *Safety / Violence / Police Help*\n_For immediate danger or emergencies, call 112 or approach nearby police personnel._\n\nPlease briefly describe the incident:',
            '🚨 *ಭದ್ರತೆ / ಗಲಾಟೆ / ಪೊಲೀಸ್ ಸಹಾಯ*\n_ತಕ್ಷಣದ ಅಪಾಯವಿದ್ದರೆ 112 ಕರೆ ಮಾಡಿ ಅಥವಾ ಹತ್ತಿರದ ಪೊಲೀಸರನ್ನು ಸಂಪರ್ಕಿಸಿ._\n\nದಯವಿಟ್ಟು ಘಟನೆಯನ್ನು ಸಂಕ್ಷಿಪ್ತವಾಗಿ ವಿವರಿಸಿ:'
          )
        );
        return { handled: true, action: 'violence_direct_entry' };
      }

      if (lowerText.startsWith('jsh-')) {
        session.step = 'status_ticket_id';
        return this.handleStatusFlow(ctx, session, lang, usableText);
      }
    }

    // Dispatch active multi-step flows
    if (session.step.startsWith('prob_')) {
      return this.handleProblemFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }
    if (session.step.startsWith('lf_')) {
      return this.handleLostFoundFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }
    if (session.step.startsWith('mp_')) {
      return this.handleMissingPersonFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }
    if (session.step.startsWith('loc_')) {
      return this.handleLocationDirectionsFlow(ctx, session, lang, usableText, cleanInteractive);
    }
    if (session.step.startsWith('med_')) {
      return this.handleMedicalFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }
    if (session.step.startsWith('park_')) {
      return this.handleParkingFlow(ctx, session, lang, usableText, cleanInteractive, messagePayload);
    }
    if (session.step.startsWith('gen_')) {
      return this.handleGeneralFlow(ctx, session, lang, usableText);
    }
    if (session.step.startsWith('status_')) {
      return this.handleStatusFlow(ctx, session, lang, usableText);
    }

    // Guard stale sub-step buttons tapped after a step already completed (e.g., double tap)
    if (cleanInteractive.startsWith('js:')) {
      await session.save();
      await this.sendReturnMenuButtons(
        ctx,
        lang,
        msg(
          lang,
          'That option was from a previous step. Tap *Main Menu* to start a new request.',
          'ಈ ಆಯ್ಕೆ ಹಿಂದಿನ ಹಂತದ್ದಾಗಿದೆ. ಹೊಸದಾಗಿ ಪ್ರಾರಂಭಿಸಲು *ಮುಖ್ಯ ಮೆನು* ಒತ್ತಿ.'
        )
      );
      return { handled: true, action: 'stale_interactive_ignored' };
    }

    // Free-text fallback (AI Assistant with strict guardrails or exact fallback message)
    return this.handleAiOrFallback(ctx, session, lang, usableText);
  }

  async enterMenuOption(ctx, session, lang, option) {
    session.invalid_attempts = 0;
    session.draft_data = {};

    switch (option) {
      case '1': {
        session.flow_type = 'REPORT_PROBLEM';
        session.step = 'prob_category';
        await session.save();
        const catLines = PROBLEM_CATEGORIES.map((c) => `${c.num}. ${lang === 'kn' ? c.kn : c.en}`).join('\n');
        await this.sendSafe(ctx, {
          messageType: 'interactive',
          interactiveType: 'list',
          messageText: msg(
            lang,
            `📋 *Report a Problem*\nPlease select the problem category:\n\n${catLines}`,
            `📋 *ಸಮಸ್ಯೆಯನ್ನು ವರದಿ ಮಾಡಿ*\nದಯವಿಟ್ಟು ಸಮಸ್ಯೆಯ ವರ್ಗವನ್ನು ಆಯ್ಕೆಮಾಡಿ:\n\n${catLines}`
          ),
          listParams: {
            header: msg(lang, 'Problem Category', 'ಸಮಸ್ಯೆಯ ವರ್ಗ'),
            buttonTitle: msg(lang, 'Choose Category', 'ವರ್ಗ ಆಯ್ಕೆ'),
            sectionTitle: msg(lang, 'Categories', 'ವರ್ಗಗಳು'),
            items: PROBLEM_CATEGORIES.map((c) => ({
              id: `js:probcat:${c.key}`,
              title: `${c.num}. ${lang === 'kn' ? c.kn : (c.listEn || c.en)}`.slice(0, 24)
            })),
            footer: formatMenuFooter(lang)
          }
        });
        return { handled: true, action: 'enter_problem_flow' };
      }

      case '2': {
        session.flow_type = 'LOST_FOUND';
        session.step = 'lf_branch';
        await session.save();
        await this.sendButtons(
          ctx,
          msg(
            lang,
            '🎒 *Lost & Found*\nPlease choose an option:\n\n1. I LOST something\n2. I FOUND something',
            '🎒 *ಕಳೆದುಹೋದ / ಸಿಕ್ಕ ವಸ್ತುಗಳು*\nದಯವಿಟ್ಟು ಆಯ್ಕೆಮಾಡಿ:\n\n1. ನಾನು ವಸ್ತುವನ್ನು ಕಳೆದುಕೊಂಡಿದ್ದೇನೆ\n2. ನನಗೆ ವಸ್ತುವೊಂದು ಸಿಕ್ಕಿದೆ'
          ),
          [
            { id: 'js:lf:lost', title: lang === 'kn' ? '1. ಕಳೆದುಕೊಂಡಿದ್ದೇನೆ' : '1. I Lost Something' },
            { id: 'js:lf:found', title: lang === 'kn' ? '2. ಸಿಕ್ಕಿದೆ' : '2. I Found Something' },
            { id: 'js:cmd:menu', title: lang === 'kn' ? 'ಮುಖ್ಯ ಮೆನು' : 'Main Menu' }
          ],
          formatMenuFooter(lang)
        );
        return { handled: true, action: 'enter_lost_found' };
      }

      case '3': {
        session.flow_type = 'MISSING_PERSON';
        session.step = 'mp_name';
        await session.save();
        await this.sendText(
          ctx,
          msg(
            lang,
            `🚨 *CRITICAL: Missing Person / Child Report*\n\n${MISSING_PERSON_MANDATORY_NOTICE}\n\nPlease provide the *Missing Person's Name* right away so we can alert our Emergency Liaison and Operations Manager:`,
            `🚨 *ಅತ್ಯಂತ ತುರ್ತು: ವ್ಯಕ್ತಿ / ಮಗು ಕಾಣೆ ವರದಿ*\n\n${MISSING_PERSON_NOTICE_KN}\n\nದಯವಿಟ್ಟು ಕಾಣೆಯಾದ *ವ್ಯಕ್ತಿ / ಮಗುವಿನ ಹೆಸರನ್ನು* ತಕ್ಷಣ ತಿಳಿಸಿ:`
          )
        );
        return { handled: true, action: 'enter_missing_person' };
      }

      case '4': {
        session.flow_type = 'LOCATION_DIRECTIONS';
        session.step = 'loc_category';
        await session.save();
        const locLines = LOCATION_CATEGORIES.map((c) => `${c.num}. ${lang === 'kn' ? c.kn : c.en}`).join('\n');
        await this.sendSafe(ctx, {
          messageType: 'interactive',
          interactiveType: 'list',
          messageText: msg(
            lang,
            `📍 *Location & Directions*\nWhich facility or counter are you looking for?\n\n${locLines}`,
            `📍 *ಸ್ಥಳ ಮತ್ತು ದಾರಿ ಮಾಹಿತಿ*\nನಿಮಗೆ ಯಾವ ಸ್ಥಳ ಅಥವಾ ಕೌಂಟರ್ ಮಾಹಿತಿ ಬೇಕು?\n\n${locLines}`
          ),
          listParams: {
            header: msg(lang, 'Locations', 'ಸ್ಥಳಗಳು'),
            buttonTitle: msg(lang, 'Select Place', 'ಸ್ಥಳ ಆಯ್ಕೆ'),
            sectionTitle: msg(lang, 'Verified Facilities', 'ದೃಢೀಕೃತ ಸೌಲಭ್ಯಗಳು'),
            items: LOCATION_CATEGORIES.map((c) => ({
              id: `js:loc:${c.key}`,
              title: `${c.num}. ${lang === 'kn' ? c.kn : (c.listEn || c.en)}`.slice(0, 24)
            })),
            footer: formatMenuFooter(lang)
          }
        });
        return { handled: true, action: 'enter_locations' };
      }

      case '5': {
        session.flow_type = 'MEDICAL';
        session.step = 'med_type';
        await session.save();
        await this.sendText(
          ctx,
          msg(
            lang,
            '🏥 *Medical Assistance*\n_For life-threatening emergencies, immediately call 112 or approach the nearest medical personnel._\n\nWhat type of medical assistance is needed? (e.g., First aid, fainting, injury, fever)',
            '🏥 *ವೈದ್ಯಕೀಯ ಸಹಾಯ*\n_ಗಂಭೀರ ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ ತಕ್ಷಣ 112 ಕರೆ ಮಾಡಿ ಅಥವಾ ಹತ್ತಿರದ ವೈದ್ಯಕೀಯ ಸಿಬ್ಬಂದಿಯನ್ನು ಸಂಪರ್ಕಿಸಿ._\n\nಯಾವ ರೀತಿಯ ವೈದ್ಯಕೀಯ ಸಹಾಯ ಬೇಕಾಗಿದೆ? (ಉದಾ: ಪ್ರಥಮ ಚಿಕಿತ್ಸೆ, ಗಾಯ, ತಲೆಸುತ್ತು)'
          )
        );
        return { handled: true, action: 'enter_medical' };
      }

      case '6': {
        session.flow_type = 'PARKING';
        session.step = 'park_vehicle';
        await session.save();
        await this.sendButtons(
          ctx,
          msg(
            lang,
            '🅿️ *Parking Information*\nPlease select your *Vehicle Type*:\n\n1. Two-wheeler\n2. Car / Four-wheeler\n3. Bus / Heavy Vehicle',
            '🅿️ *ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ*\nದಯವಿಟ್ಟು ನಿಮ್ಮ *ವಾಹನದ ಪ್ರಕಾರ* ಆಯ್ಕೆಮಾಡಿ:\n\n1. ದ್ವಿಚಕ್ರ ವಾಹನ\n2. ಕಾರು / ನಾಲ್ಕು ಚಕ್ರ ವಾಹನ\n3. ಬಸ್ / ಭಾರಿ ವಾಹನ'
          ),
          [
            { id: 'js:veh:two_wheeler', title: lang === 'kn' ? '1. ದ್ವಿಚಕ್ರ' : '1. Two-wheeler' },
            { id: 'js:veh:car', title: lang === 'kn' ? '2. ಕಾರು' : '2. Car' },
            { id: 'js:veh:bus', title: lang === 'kn' ? '3. ಬಸ್/ಭಾರಿ' : '3. Bus / Heavy' }
          ],
          formatMenuFooter(lang),
          lang
        );
        return { handled: true, action: 'enter_parking' };
      }

      case '7': {
        session.flow_type = 'GENERAL';
        session.step = 'gen_message';
        await session.save();
        await this.sendText(
          ctx,
          msg(
            lang,
            '💬 *Other Assistance*\nPlease type your question or assistance request below:',
            '💬 *ಇತರೆ ಸಹಾಯ*\nದಯವಿಟ್ಟು ನಿಮ್ಮ ಪ್ರಶ್ನೆ ಅಥವಾ ಸಹಾಯದ ವಿವರವನ್ನು ಕೆಳಗೆ ಟೈಪ್ ಮಾಡಿ:'
          )
        );
        return { handled: true, action: 'enter_general' };
      }

      case '8': {
        session.flow_type = 'STATUS_CHECK';
        session.step = 'status_ticket_id';
        await session.save();
        await this.sendText(
          ctx,
          msg(
            lang,
            '🔎 *Check Complaint Status*\nPlease enter your Ticket ID (Example: *JSH-20261223-0001*):',
            '🔎 *ದೂರಿನ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ*\nದಯವಿಟ್ಟು ನಿಮ್ಮ ಟಿಕೆಟ್ ಸಂಖ್ಯೆಯನ್ನು ನಮೂದಿಸಿ (ಉದಾ: *JSH-20261223-0001*):'
          )
        );
        return { handled: true, action: 'enter_status_check' };
      }

      case '9':
      default: {
        await this.triggerHumanHandover(ctx, session, {
          reason: 'Visitor selected Talk to a Volunteer (9)',
          team: 'General Support Team'
        });
        return { handled: true, action: 'human_handover' };
      }
    }
  }

  async handleProblemFlow(ctx, session, lang, rawText, cleanInteractive, messagePayload) {
    const draft = { ...(session.draft_data || {}) };
    const lower = rawText.toLowerCase();

    if (session.step === 'prob_category') {
      let matched = null;
      if (cleanInteractive.startsWith('js:probcat:')) {
        const key = cleanInteractive.replace('js:probcat:', '');
        matched = PROBLEM_CATEGORIES.find((c) => c.key === key);
      } else {
        matched = PROBLEM_CATEGORIES.find(
          (c) => c.num === lower || c.en.toLowerCase() === lower || c.kn === rawText
        );
      }

      if (!matched) {
        session.invalid_attempts = (session.invalid_attempts || 0) + 1;
        if (session.invalid_attempts >= 3) {
          await this.triggerHumanHandover(ctx, session, { reason: 'Repeated invalid problem category selection' });
          return { handled: true, action: 'handover_invalid_limit' };
        }
        await session.save();
        await this.sendText(ctx, msg(lang, 'Please reply with a valid number (1 to 8).', 'ದಯವಿಟ್ಟು 1 ರಿಂದ 8 ರ ಒಳಗೆ ಸರಿಯಾದ ಸಂಖ್ಯೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ.'));
        return { handled: true, action: 'prob_category_retry' };
      }

      draft.category = matched.key;
      draft.subcategory = matched.en;
      session.draft_data = draft;
      session.step = 'prob_description';
      session.invalid_attempts = 0;
      await session.save();

      await this.sendText(
        ctx,
        msg(
          lang,
          `Selected: *${matched.en}*\n\nPlease briefly describe the problem:`,
          `ಆಯ್ಕೆ: *${matched.kn}*\n\nದಯವಿಟ್ಟು ಸಮಸ್ಯೆಯನ್ನು ಸಂಕ್ಷಿಪ್ತವಾಗಿ ವಿವರಿಸಿ:`
        )
      );
      return { handled: true, action: 'prob_ask_description' };
    }

    if (session.step === 'prob_description') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type a short description of the problem.', 'ದಯವಿಟ್ಟು ಸಮಸ್ಯೆಯ ವಿವರವನ್ನು ಟೈಪ್ ಮಾಡಿ.'));
        return { handled: true, action: 'prob_description_retry' };
      }
      draft.description = rawText;
      session.draft_data = draft;
      session.step = 'prob_location_text';
      await session.save();

      await this.sendText(
        ctx,
        msg(
          lang,
          '📍 Please enter the *location or nearest landmark* (e.g., Near Main Temple Gate / Food Stall Row 2):',
          '📍 ದಯವಿಟ್ಟು *ಸ್ಥಳ ಅಥವಾ ಹತ್ತಿರದ ಪ್ರಮುಖ ಗುರುತು* ತಿಳಿಸಿ (ಉದಾ: ಮುಖ್ಯ ದೇವಸ್ಥಾನದ ಗೇಟ್ ಹತ್ತಿರ):'
        )
      );
      return { handled: true, action: 'prob_ask_location' };
    }

    if (session.step === 'prob_location_text') {
      const sharedLoc = extractReadableLocation(messagePayload, rawText);
      if (sharedLoc) {
        draft.location_text = sharedLoc.text;
        draft.latitude = sharedLoc.latitude;
        draft.longitude = sharedLoc.longitude;
      } else if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please provide the nearest landmark or location.', 'ದಯವಿಟ್ಟು ಹತ್ತಿರದ ಸ್ಥಳವನ್ನು ತಿಳಿಸಿ.'));
        return { handled: true, action: 'prob_location_retry' };
      } else {
        draft.location_text = rawText;
      }
      session.draft_data = draft;
      session.step = 'prob_gps_location';
      await session.save();

      await this.sendButtons(
        ctx,
        msg(
          lang,
          '📌 If available, please *share your WhatsApp Location pin* now, or reply *SKIP*:',
          '📌 ಸಾಧ್ಯವಾದರೆ ದಯವಿಟ್ಟು ನಿಮ್ಮ *WhatsApp ಸ್ಥಳದ ಪಿನ್* ಹಂಚಿಕೊಳ್ಳಿ, ಅಥವಾ ಮುಂದುವರಿಯಲು *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ:'
        ),
        [{ id: 'js:prob:skip_gps', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
        '',
        lang
      );
      return { handled: true, action: 'prob_ask_gps' };
    }

    if (session.step === 'prob_gps_location') {
      if (cleanInteractive && cleanInteractive.startsWith('js:') && cleanInteractive !== 'js:prob:skip_gps') {
        await this.sendButtons(
          ctx,
          msg(lang, 'Please share your WhatsApp Location pin or reply *SKIP*:', 'ದಯವಿಟ್ಟು WhatsApp ಸ್ಥಳದ ಪಿನ್ ಹಂಚಿಕೊಳ್ಳಿ ಅಥವಾ *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ:'),
          [{ id: 'js:prob:skip_gps', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
          '',
          lang
        );
        return { handled: true, action: 'prob_gps_reprompt' };
      }
      const loc = extractLocationFromPayload(messagePayload, rawText);
      const isSkipGps = cleanInteractive === 'js:prob:skip_gps' || ['skip', 'no', 'ಇಲ್ಲ', 'ಬೇಡ', 'ಬಿಟ್ಟುಬಿಡಿ'].includes(lower);
      if (loc) {
        draft.latitude = loc.latitude;
        draft.longitude = loc.longitude;
        if (!draft.location_text && loc.name) draft.location_text = loc.name;
      } else if (!isSkipGps && rawText) {
        // Accept text fallback as extra landmark note if they typed instead of pinning
        draft.location_text = `${draft.location_text} (${rawText})`.slice(0, 500);
      }

      session.draft_data = draft;
      session.step = 'prob_photo';
      await session.save();

      await this.sendButtons(
        ctx,
        msg(
          lang,
          '📷 Please *upload a photo* of the issue if possible, or reply *SKIP*:',
          '📷 ಸಾಧ್ಯವಾದರೆ ಸಮಸ್ಯೆಯ *ಫೋಟೋವನ್ನು* ಕಳುಹಿಸಿ, ಅಥವಾ ಮುಂದುವರಿಯಲು *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ:'
        ),
        [{ id: 'js:prob:skip_photo', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
        '',
        lang
      );
      return { handled: true, action: 'prob_ask_photo' };
    }

    if (session.step === 'prob_photo') {
      if (cleanInteractive && cleanInteractive.startsWith('js:') && cleanInteractive !== 'js:prob:skip_photo') {
        await this.sendButtons(
          ctx,
          msg(lang, 'Please *upload a photo* or reply *SKIP*:', 'ದಯವಿಟ್ಟು *ಫೋಟೋ* ಕಳುಹಿಸಿ ಅಥವಾ *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ:'),
          [{ id: 'js:prob:skip_photo', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
          '',
          lang
        );
        return { handled: true, action: 'prob_photo_reprompt' };
      }
      const photoUrl = await this.resolveAndPersistPhoto(ctx, messagePayload);
      if (photoUrl) {
        draft.photo_url = photoUrl;
      }
      session.draft_data = draft;
      session.step = 'prob_danger';
      await session.save();

      await this.sendButtons(
        ctx,
        msg(
          lang,
          '⚠️ Is there any *immediate danger* to visitors right now?\n\n1. Yes (Immediate Danger)\n2. No',
          '⚠️ ಸಾರ್ವಜನಿಕರಿಗೆ ತಕ್ಷಣದ *ಅಪಾಯವಿದೆಯೇ*?\n\n1. ಹೌದು (ತಕ್ಷಣದ ಅಪಾಯವಿದೆ)\n2. ಇಲ್ಲ'
        ),
        [
          { id: 'js:prob:danger_yes', title: lang === 'kn' ? '1. ಹೌದು' : '1. Yes - Danger' },
          { id: 'js:prob:danger_no', title: lang === 'kn' ? '2. ಇಲ್ಲ' : '2. No' }
        ],
        '',
        lang
      );
      return { handled: true, action: 'prob_ask_danger' };
    }

    if (session.step === 'prob_danger') {
      const isDanger =
        cleanInteractive === 'js:prob:danger_yes' ||
        ['1', 'yes', 'y', 'ಹೌದು'].includes(lower) ||
        draft.category === 'VIOLENCE';

      const { incident, assignedVolunteer } = await jathreTicketService.createIncident({
        userId: ctx.userId,
        whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
        contactId: ctx.contactId,
        whatsappNumber: ctx.visitorPhone,
        visitorName: ctx.visitorName,
        language: lang,
        category: draft.category || 'OTHER',
        subcategory: draft.subcategory || '',
        description: draft.description || draft.subcategory || 'Visitor reported issue',
        locationText: draft.location_text || '',
        latitude: draft.latitude ?? null,
        longitude: draft.longitude ?? null,
        photoUrl: draft.photo_url || null,
        isImmediateDanger: isDanger
      });

      session.step = 'main_menu';
      session.flow_type = '';
      session.draft_data = {};
      session.last_ticket_id = incident.ticket_id;
      await session.save();

      const volunteerNote = assignedVolunteer
        ? msg(lang, `Assigned Volunteer: ${assignedVolunteer.name}`, `ನಿಯೋಜಿತ ಸ್ವಯಂಸೇವಕರು: ${assignedVolunteer.name}`)
        : msg(lang, 'Status: Queued for volunteer review', 'ಸ್ಥಿತಿ: ಸ್ವಯಂಸೇವಕರ ಪರಿಶೀಲನೆಗೆ ಕಾಯುತ್ತಿದೆ');

      const dangerLine = isDanger
        ? msg(lang, '\n🚨 Marked as CRITICAL immediate danger. For emergencies, call 112.\n', '\n🚨 ತಕ್ಷಣದ ಅಪಾಯವೆಂದು ಗುರುತಿಸಲಾಗಿದೆ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ 112 ಕರೆ ಮಾಡಿ.\n')
        : '';

      await this.sendReturnMenuButtons(
        ctx,
        lang,
        msg(
          lang,
          `✅ *Complaint Registered*\n\n🎫 Ticket ID: *${incident.ticket_id}*\n📂 Category: ${incident.category}\n🏷️ Status: ${incident.status}\n👥 Team: ${incident.assigned_team}\n${volunteerNote}${dangerLine}\n\n_Note: A volunteer will verify and update your ticket. It is not resolved until confirmed by a volunteer._`,
          `✅ *ದೂರು ದಾಖಲಾಗಿದೆ*\n\n🎫 ಟಿಕೆಟ್ ಸಂಖ್ಯೆ: *${incident.ticket_id}*\n📂 ವರ್ಗ: ${incident.category}\n🏷️ ಸ್ಥಿತಿ: ${incident.status}\n👥 ತಂಡ: ${incident.assigned_team}\n${volunteerNote}${dangerLine}\n\n_ಸೂಚನೆ: ಸ್ವಯಂಸೇವಕರು ಪರಿಶೀಲಿಸಿ ದೃಢೀಕರಿಸುವವರೆಗೆ ಸಮಸ್ಯೆ ಬಗೆಹರಿದಿದೆ ಎಂದು ಪರಿಗಣಿಸಲಾಗುವುದಿಲ್ಲ._`
        )
      );
      return { handled: true, action: 'prob_created', ticket_id: incident.ticket_id };
    }

    return { handled: false };
  }

  async handleLostFoundFlow(ctx, session, lang, rawText, cleanInteractive, messagePayload) {
    const draft = { ...(session.draft_data || {}) };
    const lower = rawText.toLowerCase();

    if (session.step === 'lf_branch') {
      if (cleanInteractive === 'js:lf:lost' || lower === '1' || lower === 'a' || lower.includes('lost')) {
        draft.branch = 'LOST';
        session.draft_data = draft;
        session.step = 'lf_item_name';
        await session.save();
        await this.sendText(ctx, msg(lang, 'What *item* did you lose? (Item name):', 'ನೀವು ಕಳೆದುಕೊಂಡ *ವಸ್ತುವಿನ ಹೆಸರು* ಏನು?'));
        return { handled: true, action: 'lf_lost_name' };
      }
      if (cleanInteractive === 'js:lf:found' || lower === '2' || lower === 'b' || lower.includes('found')) {
        draft.branch = 'FOUND';
        session.draft_data = draft;
        session.step = 'lf_item_name';
        await session.save();
        await this.sendText(ctx, msg(lang, 'What *item* did you find? (Item name / category):', 'ನಿಮಗೆ ಸಿಕ್ಕ *ವಸ್ತುವಿನ ಹೆಸರು / ವರ್ಗ* ಏನು?'));
        return { handled: true, action: 'lf_found_name' };
      }
      await this.sendText(ctx, msg(lang, 'Please reply 1 for Lost or 2 for Found.', 'ದಯವಿಟ್ಟು ಕಳೆದುಕೊಂಡಿದ್ದಕ್ಕೆ 1 ಅಥವಾ ಸಿಕ್ಕಿದ್ದಕ್ಕೆ 2 ಕಳುಹಿಸಿ.'));
      return { handled: true, action: 'lf_branch_retry' };
    }

    if (session.step === 'lf_item_name') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the item name.', 'ದಯವಿಟ್ಟು ವಸ್ತುವಿನ ಹೆಸರನ್ನು ಟೈಪ್ ಮಾಡಿ.'));
        return { handled: true, action: 'lf_item_name_retry' };
      }
      draft.item_name = rawText;
      session.draft_data = draft;
      if (draft.branch === 'LOST') {
        session.step = 'lf_category';
        await session.save();
        await this.sendText(ctx, msg(lang, 'Item *category* (e.g., Bag, Mobile, Wallet, Keys, Jewellery):', 'ವಸ್ತುವಿನ *ವರ್ಗ* (ಉದಾ: ಬ್ಯಾಗ್, ಮೊಬೈಲ್, ಪರ್ಸ್, ಕೀ):'));
      } else {
        session.step = 'lf_description';
        await session.save();
        await this.sendText(ctx, msg(lang, 'Please provide a brief *description* of the found item (avoid sharing sensitive ID/card numbers):', 'ಸಿಕ್ಕ ವಸ್ತುವಿನ ಸಂಕ್ಷಿಪ್ತ *ವಿವರ* ನೀಡಿ (ಸೂಕ್ಷ್ಮ ಗುರುತಿನ/ಬ್ಯಾಂಕ್ ಸಂಖ್ಯೆಗಳನ್ನು ಹಂಚಿಕೊಳ್ಳಬೇಡಿ):'));
      }
      return { handled: true, action: 'lf_next' };
    }

    if (session.step === 'lf_category') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the item category (e.g., Bag, Mobile, Wallet):', 'ದಯವಿಟ್ಟು ವಸ್ತುವಿನ ವರ್ಗವನ್ನು ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'lf_category_retry' };
      }
      draft.item_category = rawText;
      session.draft_data = draft;
      session.step = 'lf_colour';
      await session.save();
      await this.sendText(ctx, msg(lang, 'Item *colour*:', 'ವಸ್ತುವಿನ *ಬಣ್ಣ*:'));
      return { handled: true, action: 'lf_colour' };
    }

    if (session.step === 'lf_colour') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the item colour:', 'ದಯವಿಟ್ಟು ವಸ್ತುವಿನ ಬಣ್ಣವನ್ನು ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'lf_colour_retry' };
      }
      draft.colour = rawText;
      session.draft_data = draft;
      session.step = 'lf_description';
      await session.save();
      await this.sendText(ctx, msg(lang, 'Please *describe* the item (do not include sensitive ID/financial numbers):', 'ವಸ್ತುವಿನ *ವಿವರಣೆ* ನೀಡಿ (ಸೂಕ್ಷ್ಮ ದಾಖಲೆ/ಹಣಕಾಸಿನ ಸಂಖ್ಯೆಗಳನ್ನು ನಮೂದಿಸಬೇಡಿ):'));
      return { handled: true, action: 'lf_desc' };
    }

    if (session.step === 'lf_description') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type a short description of the item:', 'ದಯವಿಟ್ಟು ವಸ್ತುವಿನ ಸಂಕ್ಷಿಪ್ತ ವಿವರಣೆಯನ್ನು ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'lf_desc_retry' };
      }
      draft.description = rawText;
      session.draft_data = draft;
      session.step = 'lf_location';
      await session.save();
      await this.sendText(
        ctx,
        draft.branch === 'LOST'
          ? msg(lang, '*Last known location* where you had the item:', 'ವಸ್ತುವನ್ನು ಕೊನೆಯದಾಗಿ ನೋಡಿದ *ಸ್ಥಳ*:')
          : msg(lang, '*Location* where the item was found:', 'ವಸ್ತು ಸಿಕ್ಕ *ಸ್ಥಳ*:')
      );
      return { handled: true, action: 'lf_loc' };
    }

    if (session.step === 'lf_location') {
      const sharedLoc = extractReadableLocation(messagePayload, rawText);
      if (sharedLoc) {
        draft.location_text = sharedLoc.text;
        draft.latitude = sharedLoc.latitude;
        draft.longitude = sharedLoc.longitude;
      } else if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the location or share a location pin:', 'ದಯವಿಟ್ಟು ಸ್ಥಳವನ್ನು ಟೈಪ್ ಮಾಡಿ ಅಥವಾ ಸ್ಥಳದ ಪಿನ್ ಹಂಚಿಕೊಳ್ಳಿ:'));
        return { handled: true, action: 'lf_loc_retry' };
      } else {
        draft.location_text = rawText;
      }
      session.draft_data = draft;
      if (draft.branch === 'LOST') {
        session.step = 'lf_time';
        await session.save();
        await this.sendText(ctx, msg(lang, '*Approximate time* it was lost:', 'ಕಳೆದುಹೋದ *ಅಂದಾಜು ಸಮಯ*:'));
      } else {
        session.step = 'lf_photo';
        await session.save();
        await this.sendButtons(
          ctx,
          msg(lang, 'Upload an optional *photo* of the found item, or reply *SKIP*:', 'ಸಾಧ್ಯವಾದರೆ ವಸ್ತುವಿನ *ಫೋಟೋ* ಕಳುಹಿಸಿ, ಅಥವಾ ಮುಂದುವರಿಯಲು *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ:'),
          [{ id: 'js:lf:skip_photo', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
          '',
          lang
        );
      }
      return { handled: true, action: 'lf_step' };
    }

    if (session.step === 'lf_time') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter the approximate time:', 'ದಯವಿಟ್ಟು ಅಂದಾಜು ಸಮಯವನ್ನು ನಮೂದಿಸಿ:'));
        return { handled: true, action: 'lf_time_retry' };
      }
      draft.approx_time = rawText;
      session.draft_data = draft;
      session.step = 'lf_contact';
      await session.save();
      await this.sendButtons(
        ctx,
        msg(lang, 'Optional *alternate contact number* (or reply *SKIP* to use this WhatsApp number):', 'ಐಚ್ಛಿಕ *ಪರ್ಯಾಯ ಸಂಪರ್ಕ ಸಂಖ್ಯೆ* (ಅಥವಾ ಈ WhatsApp ಸಂಖ್ಯೆಯನ್ನೇ ಬಳಸಲು *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ):'),
        [{ id: 'js:lf:skip_contact', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
        '',
        lang
      );
      return { handled: true, action: 'lf_contact' };
    }

    if (session.step === 'lf_photo') {
      if (cleanInteractive && cleanInteractive.startsWith('js:') && cleanInteractive !== 'js:lf:skip_photo') {
        await this.sendButtons(
          ctx,
          msg(lang, 'Upload an optional *photo* or reply *SKIP*:', 'ಸಾಧ್ಯವಾದರೆ *ಫೋಟೋ* ಕಳುಹಿಸಿ ಅಥವಾ *SKIP* / *ಇಲ್ಲ* ಕಳುಹಿಸಿ:'),
          [{ id: 'js:lf:skip_photo', title: lang === 'kn' ? 'ಬಿಟ್ಟುಬಿಡಿ' : 'Skip' }],
          '',
          lang
        );
        return { handled: true, action: 'lf_photo_reprompt' };
      }
      const photoUrl = await this.resolveAndPersistPhoto(ctx, messagePayload);
      if (photoUrl) draft.photo_url = photoUrl;
      session.draft_data = draft;
      session.step = 'lf_handed_over';
      await session.save();
      await this.sendButtons(
        ctx,
        msg(lang, 'Was the item handed over to an authorized person / helpdesk?\n\n1. Yes\n2. No', 'ವಸ್ತುವನ್ನು ಅಧಿಕೃತ ವ್ಯಕ್ತಿ ಅಥವಾ ಸಹಾಯ ಕೇಂದ್ರಕ್ಕೆ ಹಸ್ತಾಂತರಿಸಲಾಗಿದೆಯೇ?\n\n1. ಹೌದು\n2. ಇಲ್ಲ'),
        [
          { id: 'js:lf:handover_yes', title: lang === 'kn' ? '1. ಹೌದು' : '1. Yes' },
          { id: 'js:lf:handover_no', title: lang === 'kn' ? '2. ಇಲ್ಲ' : '2. No' }
        ],
        '',
        lang
      );
      return { handled: true, action: 'lf_handed_over' };
    }

    if (session.step === 'lf_handed_over') {
      const handedOver = cleanInteractive === 'js:lf:handover_yes' || ['1', 'yes', 'y', 'ಹೌದು'].includes(lower);
      draft.handed_over = handedOver;
      session.draft_data = draft;
      if (handedOver) {
        session.step = 'lf_handover_location';
        await session.save();
        await this.sendText(ctx, msg(lang, 'Please enter the *handover location / counter name*:', 'ಹಸ್ತಾಂತರಿಸಿದ *ಸ್ಥಳ / ಕೌಂಟರ್ ಹೆಸರು* ತಿಳಿಸಿ:'));
        return { handled: true, action: 'lf_handover_loc' };
      }
      return this.finalizeLostFoundTicket(ctx, session, lang, draft);
    }

    if (session.step === 'lf_handover_location') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter the handover location or counter name:', 'ದಯವಿಟ್ಟು ಹಸ್ತಾಂತರಿಸಿದ ಸ್ಥಳವನ್ನು ನಮೂದಿಸಿ:'));
        return { handled: true, action: 'lf_handover_loc_retry' };
      }
      draft.handover_location = rawText;
      return this.finalizeLostFoundTicket(ctx, session, lang, draft);
    }

    if (session.step === 'lf_contact') {
      if (cleanInteractive !== 'js:lf:skip_contact' && !['skip', 'no', 'ಇಲ್ಲ', 'ಬೇಡ', 'ಬಿಟ್ಟುಬಿಡಿ'].includes(lower) && rawText) {
        draft.optional_contact = rawText;
      }
      return this.finalizeLostFoundTicket(ctx, session, lang, draft);
    }

    return { handled: false };
  }

  async finalizeLostFoundTicket(ctx, session, lang, draft) {
    const isLost = draft.branch === 'LOST';
    const category = isLost ? 'LOST_ITEM' : 'FOUND_ITEM';
    const summaryParts = [
      `${isLost ? 'Lost' : 'Found'} Item: ${draft.item_name}`,
      draft.item_category ? `Category: ${draft.item_category}` : '',
      draft.colour ? `Colour: ${draft.colour}` : '',
      draft.description ? `Description: ${draft.description}` : '',
      draft.approx_time ? `Approx Time: ${draft.approx_time}` : '',
      draft.handed_over !== undefined ? `Handed Over: ${draft.handed_over ? 'Yes' : 'No'}` : '',
      draft.handover_location ? `Handover Location: ${draft.handover_location}` : ''
    ].filter(Boolean).join(' | ');

    const { incident } = await jathreTicketService.createIncident({
      userId: ctx.userId,
      whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
      contactId: ctx.contactId,
      whatsappNumber: ctx.visitorPhone,
      visitorName: ctx.visitorName,
      language: lang,
      category,
      subcategory: draft.item_category || draft.item_name || '',
      description: summaryParts,
      locationText: draft.location_text || '',
      latitude: draft.latitude ?? null,
      longitude: draft.longitude ?? null,
      photoUrl: draft.photo_url || null,
      metadata: {
        branch: draft.branch,
        item_name: draft.item_name,
        item_category: draft.item_category || '',
        colour: draft.colour || '',
        approx_time: draft.approx_time || '',
        optional_contact: draft.optional_contact || '',
        handed_over: Boolean(draft.handed_over),
        handover_location: draft.handover_location || ''
      }
    });

    session.step = 'main_menu';
    session.flow_type = '';
    session.draft_data = {};
    session.last_ticket_id = incident.ticket_id;
    await session.save();

    await this.sendReturnMenuButtons(
      ctx,
      lang,
      msg(
        lang,
        `✅ *${isLost ? 'Lost Item' : 'Found Item'} Report Recorded*\n\n🎫 Reference ID: *${incident.ticket_id}*\n👥 Assigned Team: ${incident.assigned_team}\n🏷️ Status: ${incident.status}\n\n_Our Lost & Found team will verify reports privately. No item is marked as found/matched until verified by a volunteer._`,
        `✅ *${isLost ? 'ಕಳೆದುಹೋದ ವಸ್ತು' : 'ಸಿಕ್ಕ ವಸ್ತು'} ವರದಿ ದಾಖಲಾಗಿದೆ*\n\n🎫 ಉಲ್ಲೇಖ ಸಂಖ್ಯೆ: *${incident.ticket_id}*\n👥 ತಂಡ: ${incident.assigned_team}\n🏷️ ಸ್ಥಿತಿ: ${incident.status}\n\n_ಸ್ವಯಂಸೇವಕರು ಪರಿಶೀಲಿಸಿ ದೃಢೀಕರಿಸುವವರೆಗೆ ವಸ್ತು ಸಿಕ್ಕಿದೆ ಎಂದು ಪರಿಗಣಿಸಲಾಗುವುದಿಲ್ಲ._`
      )
    );
    return { handled: true, action: 'lf_created', ticket_id: incident.ticket_id };
  }

  async handleMissingPersonFlow(ctx, session, lang, rawText, cleanInteractive, messagePayload) {
    const draft = { ...(session.draft_data || {}) };

    if (session.step === 'mp_name') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the *Missing Person\'s Name*:', 'ದಯವಿಟ್ಟು ಕಾಣೆಯಾದ *ವ್ಯಕ್ತಿ / ಮಗುವಿನ ಹೆಸರನ್ನು* ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'mp_name_retry' };
      }
      draft.missing_person_name = rawText;
      session.draft_data = draft;
      session.step = 'mp_age';
      await session.save();
      await this.sendText(ctx, msg(lang, 'Approximate *age* of the missing person:', 'ಕಾಣೆಯಾದ ವ್ಯಕ್ತಿಯ ಅಂದಾಜು *ವಯಸ್ಸು*:'));
      return { handled: true, action: 'mp_ask_age' };
    }

    if (session.step === 'mp_age') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter the approximate *age*:', 'ದಯವಿಟ್ಟು ಅಂದಾಜು *ವಯಸ್ಸು* ನಮೂದಿಸಿ:'));
        return { handled: true, action: 'mp_age_retry' };
      }
      draft.age = rawText;
      session.draft_data = draft;
      session.step = 'mp_clothing';
      await session.save();
      await this.sendText(ctx, msg(lang, '*Clothing description* and physical details:', 'ಧರಿಸಿರುವ *ಬಟ್ಟೆಗಳ ವಿವರ* ಮತ್ತು ಗುರುತುಗಳು:'));
      return { handled: true, action: 'mp_ask_clothing' };
    }

    if (session.step === 'mp_clothing') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the *clothing description* and details:', 'ದಯವಿಟ್ಟು *ಬಟ್ಟೆಗಳ ವಿವರ* ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'mp_clothing_retry' };
      }
      draft.clothing = rawText;
      session.draft_data = draft;
      session.step = 'mp_location';
      await session.save();
      await this.sendText(ctx, msg(lang, '*Last known location* where they were seen:', 'ಕೊನೆಯದಾಗಿ ಕಂಡ *ಸ್ಥಳ*:'));
      return { handled: true, action: 'mp_ask_location' };
    }

    if (session.step === 'mp_location') {
      const sharedLoc = extractReadableLocation(messagePayload, rawText);
      if (sharedLoc) {
        draft.last_known_location = sharedLoc.text;
        draft.latitude = sharedLoc.latitude;
        draft.longitude = sharedLoc.longitude;
      } else if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please provide the *last known location*:', 'ದಯವಿಟ್ಟು ಕೊನೆಯದಾಗಿ ಕಂಡ *ಸ್ಥಳವನ್ನು* ತಿಳಿಸಿ:'));
        return { handled: true, action: 'mp_location_retry' };
      } else {
        draft.last_known_location = rawText;
      }
      session.draft_data = draft;
      session.step = 'mp_contact';
      await session.save();
      await this.sendText(ctx, msg(lang, '*Reporting person\'s contact number*:', 'ವರದಿ ಮಾಡುವವರ *ಸಂಪರ್ಕ ದೂರವಾಣಿ ಸಂಖ್ಯೆ*:'));
      return { handled: true, action: 'mp_ask_contact' };
    }

    if (session.step === 'mp_contact') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter your *contact phone number*:', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ *ಸಂಪರ್ಕ ದೂರವಾಣಿ ಸಂಖ್ಯೆ* ನಮೂದಿಸಿ:'));
        return { handled: true, action: 'mp_contact_retry' };
      }
      draft.reporter_contact = rawText;
      session.draft_data = draft;

      const description = [
        `CRITICAL MISSING PERSON REPORT`,
        `Name: ${draft.missing_person_name}`,
        `Approx Age: ${draft.age}`,
        `Clothing: ${draft.clothing}`,
        `Last Known Location: ${draft.last_known_location}`,
        `Reporter Contact: ${draft.reporter_contact}`
      ].join(' | ');

      const { incident } = await jathreTicketService.createIncident({
        userId: ctx.userId,
        whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
        contactId: ctx.contactId,
        whatsappNumber: ctx.visitorPhone,
        visitorName: ctx.visitorName,
        language: lang,
        category: 'MISSING_PERSON',
        subcategory: 'Missing Person / Child',
        description,
        locationText: draft.last_known_location,
        latitude: draft.latitude ?? null,
        longitude: draft.longitude ?? null,
        isImmediateDanger: true,
        skipDuplicateCheck: true,
        metadata: {
          missing_person_name: draft.missing_person_name,
          age: draft.age,
          clothing: draft.clothing,
          last_known_location: draft.last_known_location,
          reporter_contact: draft.reporter_contact,
          restricted_visibility: true
        }
      });

      session.last_ticket_id = incident.ticket_id;
      await this.triggerHumanHandover(ctx, session, {
        reason: `CRITICAL MISSING PERSON ESCALATION: ${draft.missing_person_name} (${draft.age})`,
        team: 'Emergency Response Liaison',
        ticketId: incident.ticket_id,
        isCritical: true
      });

      const finalMsg = lang === 'kn'
        ? `🚨 *ತುರ್ತು ಟಿಕೆಟ್ ದಾಖಲಾಗಿದೆ: ${incident.ticket_id}*\nಸ್ಥಿತಿ: *ತುರ್ತು ರವಾನೆ (CRITICAL)*\n\n${MISSING_PERSON_NOTICE_KN}\n\nನಮ್ಮ ತುರ್ತು ಸಂಪರ್ಕ ತಂಡ ಮತ್ತು ಕಾರ್ಯಾಚರಣೆ ವ್ಯವಸ್ಥಾಪಕರಿಗೆ ತಕ್ಷಣ ಮಾಹಿತಿ ನೀಡಲಾಗಿದೆ.`
        : `🚨 *CRITICAL Incident Logged: ${incident.ticket_id}*\nStatus: *ESCALATED (CRITICAL)*\n\n${MISSING_PERSON_MANDATORY_NOTICE}\n\nOur Emergency Liaison and Operations Manager have been alerted immediately, and this chat has been transferred to human responders.`;

      await this.sendText(ctx, finalMsg);
      return { handled: true, action: 'mp_escalated', ticket_id: incident.ticket_id };
    }

    return { handled: false };
  }

  async handleLocationDirectionsFlow(ctx, session, lang, rawText, cleanInteractive) {
    const lower = rawText.toLowerCase();
    let matched = null;
    if (cleanInteractive.startsWith('js:loc:')) {
      const key = cleanInteractive.replace('js:loc:', '');
      matched = LOCATION_CATEGORIES.find((c) => c.key === key);
    } else {
      matched = LOCATION_CATEGORIES.find(
        (c) => c.num === lower || c.en.toLowerCase().includes(lower) || c.kn === rawText
      );
    }

    if (!matched) {
      session.invalid_attempts = (session.invalid_attempts || 0) + 1;
      if (session.invalid_attempts >= 3) {
        await this.triggerHumanHandover(ctx, session, { reason: 'Repeated invalid location category' });
        return { handled: true, action: 'handover_invalid_limit' };
      }
      await session.save();
      await this.sendText(ctx, msg(lang, 'Please select a valid category number (1 to 9).', 'ದಯವಿಟ್ಟು 1 ರಿಂದ 9 ರ ಒಳಗೆ ಸರಿಯಾದ ಸಂಖ್ಯೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ.'));
      return { handled: true, action: 'loc_retry' };
    }

    // STRICT: Only display locations with verified = true
    const verifiedLocations = await JathreLocation.find({
      user_id: ctx.userId,
      category: matched.key,
      verified: true,
      deleted_at: null
    }).lean();

    if (!verifiedLocations || verifiedLocations.length === 0) {
      await this.triggerHumanHandover(ctx, session, {
        reason: `Requested location directions for unverified/missing category: ${matched.en}`,
        team: 'General Support Team'
      });
      return { handled: true, action: 'loc_unverified_handover' };
    }

    const lines = verifiedLocations.map((loc, idx) => {
      const title = lang === 'kn' && loc.name_kn ? loc.name_kn : loc.name;
      const desc = lang === 'kn' && loc.description_kn ? loc.description_kn : loc.description;
      const coords = loc.latitude !== null && loc.longitude !== null
        ? `\n   🗺️ https://maps.google.com/?q=${loc.latitude},${loc.longitude}`
        : '';
      const landmark = loc.landmark ? `\n   📌 ${loc.landmark}` : '';
      return `${idx + 1}. *${title}*${landmark}${desc ? `\n   ℹ️ ${desc}` : ''}${coords}`;
    }).join('\n\n');

    session.step = 'main_menu';
    session.flow_type = '';
    await session.save();

    await this.sendReturnMenuButtons(
      ctx,
      lang,
      msg(
        lang,
        `📍 *Verified ${matched.en} Locations:*\n\n${lines}`,
        `📍 *ದೃಢೀಕೃತ ${matched.kn} ಸ್ಥಳಗಳು:*\n\n${lines}`
      )
    );
    return { handled: true, action: 'loc_displayed', count: verifiedLocations.length };
  }

  async handleMedicalFlow(ctx, session, lang, rawText, cleanInteractive, messagePayload) {
    const draft = { ...(session.draft_data || {}) };
    const lower = rawText.toLowerCase();

    if (session.step === 'med_type') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the type of medical assistance needed:', 'ದಯವಿಟ್ಟು ಯಾವ ರೀತಿಯ ವೈದ್ಯಕೀಯ ಸಹಾಯ ಬೇಕಾಗಿದೆ ಎಂದು ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'med_type_retry' };
      }
      draft.assistance_type = rawText;
      session.draft_data = draft;
      session.step = 'med_location';
      await session.save();
      await this.sendText(ctx, msg(lang, 'Please enter your *current location*:', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ *ಪ್ರಸ್ತುತ ಸ್ಥಳವನ್ನು* ತಿಳಿಸಿ:'));
      return { handled: true, action: 'med_ask_location' };
    }

    if (session.step === 'med_location') {
      const sharedLoc = extractReadableLocation(messagePayload, rawText);
      if (sharedLoc) {
        draft.location_text = sharedLoc.text;
        draft.latitude = sharedLoc.latitude;
        draft.longitude = sharedLoc.longitude;
      } else if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter your *current location* or share a location pin:', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ *ಪ್ರಸ್ತುತ ಸ್ಥಳವನ್ನು* ತಿಳಿಸಿ:'));
        return { handled: true, action: 'med_loc_retry' };
      } else {
        draft.location_text = rawText;
      }
      session.draft_data = draft;
      session.step = 'med_landmark';
      await session.save();
      await this.sendText(ctx, msg(lang, 'Nearest *landmark*:', 'ಹತ್ತಿರದ *ಪ್ರಮುಖ ಗುರುತು*:'));
      return { handled: true, action: 'med_ask_landmark' };
    }

    if (session.step === 'med_landmark') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter the nearest *landmark*:', 'ದಯವಿಟ್ಟು ಹತ್ತಿರದ *ಗುರುತು* ನಮೂದಿಸಿ:'));
        return { handled: true, action: 'med_landmark_retry' };
      }
      draft.landmark = rawText;
      session.draft_data = draft;
      session.step = 'med_emergency';
      await session.save();
      await this.sendButtons(
        ctx,
        msg(lang, 'Is this a serious *medical emergency*?\n\n1. Yes - Emergency\n2. No', 'ಇದು ಗಂಭೀರ *ವೈದ್ಯಕೀಯ ತುರ್ತು ಪರಿಸ್ಥಿತಿಯೇ*?\n\n1. ಹೌದು - ತುರ್ತು\n2. ಇಲ್ಲ'),
        [
          { id: 'js:med:emerg_yes', title: lang === 'kn' ? '1. ಹೌದು - ತುರ್ತು' : '1. Yes - Emergency' },
          { id: 'js:med:emerg_no', title: lang === 'kn' ? '2. ಇಲ್ಲ' : '2. No' }
        ],
        '',
        lang
      );
      return { handled: true, action: 'med_ask_emergency' };
    }

    if (session.step === 'med_emergency') {
      const isEmergency = cleanInteractive === 'js:med:emerg_yes' || ['1', 'yes', 'y', 'ಹೌದು'].includes(lower);
      const { incident, assignedVolunteer } = await jathreTicketService.createIncident({
        userId: ctx.userId,
        whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
        contactId: ctx.contactId,
        whatsappNumber: ctx.visitorPhone,
        visitorName: ctx.visitorName,
        language: lang,
        category: 'MEDICAL',
        subcategory: draft.assistance_type,
        description: `Medical Assistance: ${draft.assistance_type} | Landmark: ${draft.landmark}`,
        locationText: `${draft.location_text} (${draft.landmark})`,
        latitude: draft.latitude ?? null,
        longitude: draft.longitude ?? null,
        isImmediateDanger: isEmergency,
        isMedicalEmergency: isEmergency,
        metadata: {
          assistance_type: draft.assistance_type,
          landmark: draft.landmark,
          is_emergency: isEmergency
        }
      });

      if (isEmergency) {
        await this.triggerHumanHandover(ctx, session, {
          reason: `MEDICAL EMERGENCY: ${draft.assistance_type} at ${draft.location_text}`,
          team: 'Medical Liaison',
          ticketId: incident.ticket_id,
          isCritical: true
        });
        await this.sendText(
          ctx,
          msg(
            lang,
            `🚨 *Medical Emergency Escalated — Ticket ${incident.ticket_id}*\n\nPlease immediately approach nearby medical personnel or call *112*.\n\nOur Medical Liaison and Operations Manager have been alerted. Note: We cannot provide medical diagnoses or guarantee arrival until confirmed by an authorized responder.`,
            `🚨 *ತುರ್ತು ವೈದ್ಯಕೀಯ ವರದಿ — ಟಿಕೆಟ್ ${incident.ticket_id}*\n\nದಯವಿಟ್ಟು ತಕ್ಷಣ ಹತ್ತಿರದ ವೈದ್ಯಕೀಯ ಸಿಬ್ಬಂದಿಯನ್ನು ಸಂಪರ್ಕಿಸಿ ಅಥವಾ *112* ಗೆ ಕರೆ ಮಾಡಿ.\n\nನಮ್ಮ ವೈದ್ಯಕೀಯ ಸಂಪರ್ಕ ತಂಡಕ್ಕೆ ತಕ್ಷಣ ಮಾಹಿತಿ ನೀಡಲಾಗಿದೆ.`
          )
        );
        return { handled: true, action: 'med_escalated', ticket_id: incident.ticket_id };
      }

      session.step = 'main_menu';
      session.flow_type = '';
      session.draft_data = {};
      await session.save();

      await this.sendReturnMenuButtons(
        ctx,
        lang,
        msg(
          lang,
          `🏥 *Medical Request Logged — Ticket ${incident.ticket_id}*\nTeam: ${incident.assigned_team}\n${assignedVolunteer ? `Liaison: ${assignedVolunteer.name}\n` : ''}\nFor urgent symptoms, please approach nearby medical personnel or call *112*.`,
          `🏥 *ವೈದ್ಯಕೀಯ ಸಹಾಯ ವಿನಂತಿ ದಾಖಲಾಗಿದೆ — ಟಿಕೆಟ್ ${incident.ticket_id}*\nತಂಡ: ${incident.assigned_team}\nತುರ್ತು ಲಕ್ಷಣಗಳಿದ್ದರೆ ಹತ್ತಿರದ ವೈದ್ಯಕೀಯ ಸಿಬ್ಬಂದಿಯನ್ನು ಸಂಪರ್ಕಿಸಿ ಅಥವಾ *112* ಕರೆ ಮಾಡಿ.`
        )
      );
      return { handled: true, action: 'med_created', ticket_id: incident.ticket_id };
    }

    return { handled: false };
  }

  async handleParkingFlow(ctx, session, lang, rawText, cleanInteractive, messagePayload) {
    const draft = { ...(session.draft_data || {}) };

    if (session.step === 'park_vehicle') {
      const vehMap = {
        'js:veh:two_wheeler': 'Two-wheeler',
        '1': 'Two-wheeler',
        'js:veh:car': 'Car',
        '2': 'Car',
        'js:veh:bus': 'Bus / Heavy Vehicle',
        '3': 'Bus / Heavy Vehicle'
      };
      const picked = vehMap[cleanInteractive] || vehMap[rawText.toLowerCase()] || rawText;
      if (!picked) {
        await this.sendButtons(
          ctx,
          msg(lang, 'Please select your *Vehicle Type*:\n\n1. Two-wheeler\n2. Car\n3. Bus / Heavy', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ *ವಾಹನದ ಪ್ರಕಾರ* ಆಯ್ಕೆಮಾಡಿ:\n\n1. ದ್ವಿಚಕ್ರ\n2. ಕಾರು\n3. ಬಸ್ / ಭಾರಿ'),
          [
            { id: 'js:veh:two_wheeler', title: lang === 'kn' ? '1. ದ್ವಿಚಕ್ರ' : '1. Two-wheeler' },
            { id: 'js:veh:car', title: lang === 'kn' ? '2. ಕಾರು' : '2. Car' },
            { id: 'js:veh:bus', title: lang === 'kn' ? '3. ಬಸ್/ಭಾರಿ' : '3. Bus / Heavy' }
          ],
          '',
          lang
        );
        return { handled: true, action: 'park_vehicle_retry' };
      }
      draft.vehicle_type = picked;
      session.draft_data = draft;
      session.step = 'park_location';
      await session.save();
      await this.sendText(ctx, msg(lang, 'Please enter your *current location / approaching road*:', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ *ಪ್ರಸ್ತುತ ಸ್ಥಳ / ರಸ್ತೆ* ತಿಳಿಸಿ:'));
      return { handled: true, action: 'park_ask_location' };
    }

    if (session.step === 'park_location') {
      const sharedLoc = extractReadableLocation(messagePayload, rawText);
      if (sharedLoc) {
        draft.current_location = sharedLoc.text;
        draft.latitude = sharedLoc.latitude;
        draft.longitude = sharedLoc.longitude;
      } else if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please enter your *current location / approaching road*:', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ *ಪ್ರಸ್ತುತ ಸ್ಥಳ / ರಸ್ತೆ* ತಿಳಿಸಿ:'));
        return { handled: true, action: 'park_location_retry' };
      } else {
        draft.current_location = rawText;
      }
      session.draft_data = draft;
      session.step = 'park_need';
      await session.save();
      await this.sendText(ctx, msg(lang, 'What *parking assistance* do you need? (e.g., Nearest parking area, traffic access, directions)', 'ಯಾವ ರೀತಿಯ *ಪಾರ್ಕಿಂಗ್ ಸಹಾಯ* ಬೇಕಾಗಿದೆ?'));
      return { handled: true, action: 'park_ask_need' };
    }

    if (session.step === 'park_need') {
      if (!rawText) {
        await this.sendText(ctx, msg(lang, 'Please type the parking assistance you need:', 'ದಯವಿಟ್ಟು ಬೇಕಾದ ಪಾರ್ಕಿಂಗ್ ಸಹಾಯವನ್ನು ಟೈಪ್ ಮಾಡಿ:'));
        return { handled: true, action: 'park_need_retry' };
      }
      draft.assistance_need = rawText;
      const verifiedParking = await JathreLocation.find({
        user_id: ctx.userId,
        category: 'parking',
        verified: true,
        deleted_at: null
      }).lean();

      if (!verifiedParking || verifiedParking.length === 0) {
        const { incident } = await jathreTicketService.createIncident({
          userId: ctx.userId,
          whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
          contactId: ctx.contactId,
          whatsappNumber: ctx.visitorPhone,
          visitorName: ctx.visitorName,
          language: lang,
          category: 'PARKING',
          subcategory: draft.vehicle_type,
          description: `Parking Enquiry (${draft.vehicle_type}): ${draft.assistance_need}`,
          locationText: draft.current_location,
          latitude: draft.latitude ?? null,
          longitude: draft.longitude ?? null,
          metadata: draft
        });
        await this.triggerHumanHandover(ctx, session, {
          reason: `No verified parking configured; transferred parking query (${draft.vehicle_type})`,
          team: 'General Support Team',
          ticketId: incident.ticket_id
        });
        return { handled: true, action: 'park_unverified_handover', ticket_id: incident.ticket_id };
      }

      const listText = verifiedParking.map((p, i) => {
        const title = lang === 'kn' && p.name_kn ? p.name_kn : p.name;
        const desc = lang === 'kn' && p.description_kn ? p.description_kn : p.description;
        const coords = p.latitude !== null && p.longitude !== null
          ? `\n   🗺️ https://maps.google.com/?q=${p.latitude},${p.longitude}`
          : '';
        return `${i + 1}. *${title}*${p.landmark ? ` (${p.landmark})` : ''}${desc ? `\n   ${desc}` : ''}${coords}`;
      }).join('\n\n');

      session.step = 'main_menu';
      session.flow_type = '';
      session.draft_data = {};
      await session.save();

      await this.sendReturnMenuButtons(
        ctx,
        lang,
        msg(
          lang,
          `🅿️ *Organizer-Confirmed Parking (${draft.vehicle_type}):*\n\n${listText}`,
          `🅿️ *ದೃಢೀಕೃತ ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ (${draft.vehicle_type}):*\n\n${listText}`
        )
      );
      return { handled: true, action: 'park_displayed' };
    }

    return { handled: false };
  }

  async handleGeneralFlow(ctx, session, lang, rawText) {
    if (!rawText) {
      await this.sendText(ctx, msg(lang, 'Please type your message.', 'ದಯವಿಟ್ಟು ನಿಮ್ಮ ಸಂದೇಶವನ್ನು ಟೈಪ್ ಮಾಡಿ.'));
      return { handled: true, action: 'gen_retry' };
    }

    const { incident } = await jathreTicketService.createIncident({
      userId: ctx.userId,
      whatsappPhoneNumberId: ctx.whatsappPhoneNumberId,
      contactId: ctx.contactId,
      whatsappNumber: ctx.visitorPhone,
      visitorName: ctx.visitorName,
      language: lang,
      category: 'GENERAL',
      subcategory: 'General Visitor Assistance',
      description: rawText
    });

    session.step = 'main_menu';
    session.flow_type = '';
    session.draft_data = {};
    session.last_ticket_id = incident.ticket_id;
    await session.save();

    await this.sendReturnMenuButtons(
      ctx,
      lang,
      msg(
        lang,
        `✅ *General Request Recorded*\n🎫 Ticket ID: *${incident.ticket_id}*\n👥 Team: ${incident.assigned_team}\n\nWould you like to speak directly with a volunteer?`,
        `✅ *ಸಾಮಾನ್ಯ ಸಹಾಯ ವಿನಂತಿ ದಾಖಲಾಗಿದೆ*\n🎫 ಟಿಕೆಟ್ ಸಂಖ್ಯೆ: *${incident.ticket_id}*\n👥 ತಂಡ: ${incident.assigned_team}\n\nನೀವು ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ನೇರವಾಗಿ ಮಾತನಾಡಲು ಬಯಸುವಿರಾ?`
      )
    );
    return { handled: true, action: 'gen_created', ticket_id: incident.ticket_id };
  }

  async handleStatusFlow(ctx, session, lang, rawText) {
    const match = String(rawText || '').toUpperCase().match(/JSH-\d{8}-\d{4,}/);
    const cleanId = match ? match[0] : rawText.trim().toUpperCase();
    if (!/^JSH-\d{8}-\d{4,}$/.test(cleanId)) {
      session.invalid_attempts = (session.invalid_attempts || 0) + 1;
      if (session.invalid_attempts >= 3) {
        await this.triggerHumanHandover(ctx, session, { reason: 'Repeated invalid ticket ID entries' });
        return { handled: true, action: 'handover_invalid_limit' };
      }
      await session.save();
      await this.sendReturnMenuButtons(
        ctx,
        lang,
        msg(
          lang,
          '❌ Invalid Ticket ID format. Please enter a valid Ticket ID like *JSH-20261223-0001*, or tap Talk to Volunteer.',
          '❌ ಅಮಾನ್ಯ ಟಿಕೆಟ್ ಸಂಖ್ಯೆ. ದಯವಿಟ್ಟು *JSH-20261223-0001* ಮಾದರಿಯಲ್ಲಿ ಟಿಕೆಟ್ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ ಅಥವಾ ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಮಾತನಾಡಿ.'
        )
      );
      return { handled: true, action: 'status_invalid_format' };
    }

    const incident = await JathreIncident.findOne({ ticket_id: cleanId, user_id: ctx.userId, deleted_at: null }).lean();
    const visitorNorm = normalizeStoredPhone(ctx.visitorPhone);
    const ownerNorm = normalizeStoredPhone(incident?.whatsapp_number);

    // Strictly verify ticket belongs to this WhatsApp visitor — never reveal other visitors' tickets!
    if (!incident || !visitorNorm || visitorNorm !== ownerNorm) {
      session.step = 'main_menu';
      session.flow_type = '';
      await session.save();
      await this.sendReturnMenuButtons(
        ctx,
        lang,
        msg(
          lang,
          `⚠️ No matching ticket found for *${cleanId}* linked to your WhatsApp number.\nIf you reported from a different number, please tap *Talk to Volunteer*.`,
          `⚠️ ನಿಮ್ಮ WhatsApp ಸಂಖ್ಯೆಗೆ ಸಂಬಂಧಿಸಿದ *${cleanId}* ಟಿಕೆಟ್ ಕಂಡುಬಂದಿಲ್ಲ.\nನೀವು ಬೇರೆ ಸಂಖ್ಯೆಯಿಂದ ದೂರು ನೀಡಿದ್ದರೆ *ಸ್ವಯಂಸೇವಕರು* ಆಯ್ಕೆಮಾಡಿ.`
        )
      );
      return { handled: true, action: 'status_not_found_or_unauthorized' };
    }

    session.step = 'main_menu';
    session.flow_type = '';
    await session.save();

    const updatedAt = new Date(incident.updated_at || incident.created_at).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata'
    });
    const pubMsg = incident.public_resolution_message
      ? msg(lang, `\n💬 Update: ${incident.public_resolution_message}`, `\n💬 ಮಾಹಿತಿ: ${incident.public_resolution_message}`)
      : '';

    await this.sendReturnMenuButtons(
      ctx,
      lang,
      msg(
        lang,
        `📋 *Ticket Status*\n\n🎫 Ticket ID: *${incident.ticket_id}*\n📂 Category: ${incident.category}\n🏷️ Current Status: *${incident.status}*\n🕒 Last Update: ${updatedAt}${pubMsg}`,
        `📋 *ದೂರಿನ ಸ್ಥಿತಿ*\n\n🎫 ಟಿಕೆಟ್ ಸಂಖ್ಯೆ: *${incident.ticket_id}*\n📂 ವರ್ಗ: ${incident.category}\n🏷️ ಪ್ರಸ್ತುತ ಸ್ಥಿತಿ: *${incident.status}*\n🕒 ಕೊನೆಯ ನವೀಕರಣ: ${updatedAt}${pubMsg}`
      )
    );
    return { handled: true, action: 'status_displayed', ticket_id: incident.ticket_id };
  }

  async handleAiOrFallback(ctx, session, lang, rawText) {
    session.invalid_attempts = (session.invalid_attempts || 0) + 1;
    if (session.invalid_attempts >= 3) {
      await this.triggerHumanHandover(ctx, session, {
        reason: 'Visitor repeated unrecognized messages 3 times',
        team: 'General Support Team'
      });
      return { handled: true, action: 'handover_invalid_limit' };
    }
    await session.save();

    const cfg = await JathreConfig.findOne({ user_id: ctx.userId }).lean();
    if (cfg?.ai_enabled && rawText) {
      try {
        const userSettings = await UserSetting.findOne({ user_id: ctx.userId }).lean();
        if (userSettings?.ai_model && userSettings?.api_key) {
          const aiModel = await AIModel.findOne({ _id: userSettings.ai_model, status: 'active', deleted_at: null }).lean();
          if (aiModel) {
            const verifiedLocs = await JathreLocation.find({ user_id: ctx.userId, verified: true, deleted_at: null })
              .select('name category landmark description latitude longitude')
              .lean();
            const systemPrompt = [
              `You are Jathre Sahayaka, a visitor assistance chatbot for the Nelamangala Kadlekai Jathre community initiative.`,
              `Respond in ${lang === 'kn' ? 'Kannada' : 'English'} concisely and helpfully.`,
              `Verified locations JSON: ${JSON.stringify(verifiedLocs)}`,
              `MANDATORY RESTRICTIONS:`,
              `- Never invent event details or facility locations.`,
              `- Never claim to be an official government or police service.`,
              `- Never provide false emergency assurances or diagnose medical conditions.`,
              `- Never claim a ticket is resolved without verification.`,
              `- Never disclose personal information belonging to another visitor.`,
              `- If verified information is not in the JSON above, reply ONLY with: "${AI_UNAVAILABLE_MESSAGE}"`,
              `Visitor message: ${rawText}`
            ].join('\n');

            const aiReply = await callAIModel(ctx.userId, aiModel, userSettings.api_key, systemPrompt);
            if (aiReply && String(aiReply).trim()) {
              await this.sendReturnMenuButtons(ctx, lang, String(aiReply).trim());
              return { handled: true, action: 'ai_replied' };
            }
          }
        }
      } catch (err) {
        console.warn('[JathreBot] AI assistant fallback error:', err.message);
      }
    }

    const fallbackText = lang === 'kn'
      ? AI_UNAVAILABLE_MESSAGE_KN
      : AI_UNAVAILABLE_MESSAGE;

    await this.sendReturnMenuButtons(ctx, lang, fallbackText);
    return { handled: true, action: 'unverified_fallback' };
  }
}

const jathreBotService = new JathreBotService();
export default jathreBotService;
