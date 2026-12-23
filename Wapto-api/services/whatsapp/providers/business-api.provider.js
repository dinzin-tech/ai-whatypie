

import fs from 'fs';
import os from 'os';
import path from 'path';
import BaseProvider from './base.provider.js';
import { WhatsappConnection, Message, Contact, Template } from '../../../models/index.js';
import {
  uploadMediaToWhatsApp,
  getWhatsAppTypeFromMime,
  getWhatsAppMediaUrl
} from '../../../utils/uploadMediaToWhatsapp.js';
import { saveBufferLocally, getExtension } from '../../../utils/whatsapp-message-handler.js';
import { formatWhatsAppGraphError, logWhatsAppGraphError } from '../../../utils/whatsapp-graph-error.js';
import {
  assertWhatsAppAllowedAudioMime,
  getWhatsAppAudioUploadMime,
  isLikelyChatVoiceNote
} from '../../../utils/whatsapp-voice-mime.js';
import { normalizeStoredPhone } from '../../../utils/phone-normalization.js';
import { sendWhatsAppGraphMessage, RetryableWhatsAppDeliveryError } from '../../../utils/whatsapp-api-sender.js';
import { enqueueOutboundRetry } from '../../../queues/whatsapp-outbound-queue.js';


const WHATSAPP_API_VERSION = 'v22.0';
const WHATSAPP_GRAPH_API_APP_URL = 'https://graph.facebook.com';
const LOCAL_MEDIA_ID_CACHE = new Map();
const LOCAL_MEDIA_ID_TTL_MS = 6 * 60 * 60 * 1000;

const sanitizeTemplateParamText = (val) => {
  if (val == null) return '';
  return String(val)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{4,}/g, '   ')
    .trim();
};

const sanitizeTemplateComponents = (components) => {
  if (!Array.isArray(components)) return components;
  return components.map((comp) => {
    if (!comp) return comp;
    const cleanComp = { ...comp };
    if (Array.isArray(cleanComp.parameters)) {
      cleanComp.parameters = cleanComp.parameters.map((p) => {
        if (!p) return p;
        if (p.type === 'text' && p.text !== undefined) {
          return { ...p, text: sanitizeTemplateParamText(p.text) };
        }
        return p;
      });
    }
    if (Array.isArray(cleanComp.cards)) {
      cleanComp.cards = cleanComp.cards.map((card) => {
        if (!card) return card;
        return {
          ...card,
          components: sanitizeTemplateComponents(card.components)
        };
      });
    }
    return cleanComp;
  });
};

const MESSAGE_TYPES = {
  TEXT: 'text',
  IMAGE: 'image',
  VIDEO: 'video',
  AUDIO: 'audio',
  DOCUMENT: 'document',
  INTERACTIVE: 'interactive',
  CATALOG: 'catalog',
  LOCATION: 'location',
  TEMPLATE: 'template',
  REACTION: 'reaction'
};

export default class BusinessAPIProvider extends BaseProvider {

  buildInteractiveObject(params) {
    const {
      interactiveType: rawInteractiveType,
      messageText,
      bodyText,
      headerText,
      footerText,
      buttonParams,
      listParams,
      mediaId,
      finalMediaUrl,
      catalogId,
      productRetailerId,
      thumbnailProductRetailerId,
      sections,
      flowToken,
      flowId,
      buttonText,
      flowCta,
      screenName,
      flowData
    } = params;

    const interactiveType = rawInteractiveType || (
      Array.isArray(sections) && sections.length > 0
        ? 'product_list'
        : (catalogId && productRetailerId ? 'product' : 'catalog_message')
    );

    if (interactiveType === 'button') {
      const interactive = {
        type: 'button',
        body: {
          text: messageText
        },
        action: {
          buttons: buttonParams?.map((btn, index) => ({
            type: 'reply',
            reply: {
              id: btn.id || `btn_${index}`,
              title: btn.title || `Button ${index + 1}`
            }
          })) || []
        }
      };
      if (mediaId) {
        interactive.header = { type: 'image', image: { id: mediaId } };
      } else if (finalMediaUrl && /^https?:\/\//i.test(finalMediaUrl)) {
        interactive.header = { type: 'image', image: { link: finalMediaUrl } };
      } else if (headerText) {
        interactive.header = { type: 'text', text: headerText };
      }
      if (footerText) {
        interactive.footer = { text: footerText };
      }
      return interactive;
    }

    if (interactiveType === 'list') {
      const interactive = {
        type: 'list',
        header: {
          type: 'text',
          text: listParams?.header || 'Options'
        },
        body: {
          text: messageText || listParams?.body || 'Please select an option'
        },
        action: {
          button: listParams?.buttonTitle || 'Select',
          sections: [
            {
              title: listParams?.sectionTitle || 'Menu',
              rows: (listParams?.items || []).map((item, index) => ({
                id: item.id || `item_${index}`,
                title: item.title || `Item ${index + 1}`,
                ...(item.description ? { description: item.description } : {})
              }))
            }
          ]
        }
      };
      if (listParams?.footer) {
        interactive.footer = { text: listParams.footer };
      }
      return interactive;
    }

    if (interactiveType === 'flow') {
      const interactive = {
        type: 'flow',
        body: {
          text: messageText || bodyText || 'Please complete the form'
        },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: flowToken || `token_${Date.now()}`,
            flow_id: flowId,
            flow_cta: flowCta || buttonText || 'Open Form',
            flow_action: 'navigate',
            flow_action_payload: {
              screen: screenName || 'STEP_ONE',
              ...(flowData && typeof flowData === 'object' && Object.keys(flowData).length > 0 ? { data: flowData } : {})
            }
          }
        }
      };
      if (headerText) {
        interactive.header = { type: 'text', text: headerText };
      }
      if (footerText) {
        interactive.footer = { text: footerText };
      }
      return interactive;
    }

    if (interactiveType === 'cta_url') {
      const interactive = {
        type: 'cta_url',
        body: {
          text: messageText
        },
        action: {
          name: 'cta_url',
          parameters: {
            display_text: buttonParams?.display_text || 'Visit',
            url: buttonParams?.url || ''
          }
        }
      };
      if (mediaId) {
        interactive.header = { type: 'image', image: { id: mediaId } };
      } else if (finalMediaUrl && /^https?:\/\//i.test(finalMediaUrl)) {
        interactive.header = { type: 'image', image: { link: finalMediaUrl } };
      } else if (headerText) {
        interactive.header = { type: 'text', text: headerText };
      }
      if (footerText) {
        interactive.footer = { text: footerText };
      }
      return interactive;
    }

    if (interactiveType === 'catalog_message') {
      const interactive = {
        type: 'catalog_message',
        body: {
          text: messageText || bodyText || 'Browse our product catalog'
        },
        action: {
          name: 'catalog_message'
        }
      };
      if (thumbnailProductRetailerId) {
        interactive.action.parameters = {
          thumbnail_product_retailer_id: thumbnailProductRetailerId
        };
      }
      if (footerText) {
        interactive.footer = { text: footerText };
      }
      return interactive;
    }

    if (interactiveType === 'product') {
      const interactive = {
        type: 'product',
        action: {
          catalog_id: catalogId,
          product_retailer_id: productRetailerId
        }
      };
      if (messageText || bodyText) {
        interactive.body = { text: messageText || bodyText };
      }
      if (footerText) {
        interactive.footer = { text: footerText };
      }
      return interactive;
    }

    if (interactiveType === 'product_list') {
      let remaining = 30;
      const normalizedSections = (Array.isArray(sections) ? sections : [])
        .map((section) => {
          const rawItems = Array.isArray(section?.product_items)
            ? section.product_items
            : (Array.isArray(section?.items) ? section.items : []);
          const productItems = rawItems
            .slice(0, remaining)
            .map((item) => ({
              product_retailer_id: typeof item === 'string'
                ? item
                : (item?.product_retailer_id || item?.retailer_id || item?.id)
            }))
            .filter((item) => Boolean(item.product_retailer_id));
          remaining -= productItems.length;
          return {
            title: String(section?.title || 'Products').slice(0, 24),
            product_items: productItems
          };
        })
        .filter((section) => section.product_items.length > 0);

      const interactive = {
        type: 'product_list',
        header: {
          type: 'text',
          text: String(headerText || 'Products').slice(0, 60)
        },
        body: {
          text: messageText || bodyText || 'Select items from our catalog'
        },
        action: {
          catalog_id: catalogId,
          sections: normalizedSections
        }
      };
      if (footerText) {
        interactive.footer = { text: footerText };
      }
      return interactive;
    }

    return null;
  }

  async buildWhatsAppPayload(params) {
    const { recipientNumber, messageType, messageText, mediaId, mediaUrl, fileName, replyMessageId, reactionMessageId, reactionEmoji, isVoiceNote } = params;

    const effectiveType = messageType === MESSAGE_TYPES.CATALOG ? MESSAGE_TYPES.INTERACTIVE : messageType;

    const payload = {
      messaging_product: 'whatsapp',
      to: recipientNumber,
      type: effectiveType
    };

    if (replyMessageId) {
      payload.context = {
        message_id: replyMessageId
      };
    }

    switch (effectiveType) {
      case MESSAGE_TYPES.TEXT:
        payload.text = { body: messageText };
        break;

      case MESSAGE_TYPES.IMAGE:
        payload.image = {};
        if (mediaId) payload.image.id = mediaId;
        else if (mediaUrl) payload.image.link = mediaUrl;

        if (messageText) payload.image.caption = messageText;
        break;

      case MESSAGE_TYPES.VIDEO:
        payload.video = {};
        if (mediaId) payload.video.id = mediaId;
        else if (mediaUrl) payload.video.link = mediaUrl;

        if (messageText) payload.video.caption = messageText;
        break;

      case MESSAGE_TYPES.AUDIO:
        payload.audio = {};
        if (mediaId) {
          payload.audio.id = mediaId;
          console.log('[BusinessAPI] Audio payload using media ID:', mediaId);
        } else if (mediaUrl) {
          payload.audio.link = mediaUrl;
          console.log('[BusinessAPI] Audio payload using media URL:', mediaUrl);
        } else {
          console.error('[BusinessAPI] Audio payload has NO media ID or URL!');
        }

        if (isVoiceNote) {
          payload.audio.voice = true;
          console.log('[BusinessAPI] Voice note flag set to true');
        }
        break;

      case MESSAGE_TYPES.DOCUMENT:
        payload.document = {};
        if (mediaId) payload.document.id = mediaId;
        else if (mediaUrl) payload.document.link = mediaUrl;

        if (fileName) payload.document.filename = fileName;
        if (messageText) payload.document.caption = messageText;
        break;

      case MESSAGE_TYPES.LOCATION:
        const { location } = params;
        payload.location = {
          longitude: location.longitude,
          latitude: location.latitude,
          name: location.name,
          address: location.address
        };
        break;

      case MESSAGE_TYPES.INTERACTIVE: {
        const interactiveObj = this.buildInteractiveObject(params);
        if (!interactiveObj) {
          throw new Error(`Unsupported interactive message type: ${params.interactiveType}`);
        }
        payload.interactive = interactiveObj;
        break;
      }

      case MESSAGE_TYPES.TEMPLATE:
        const { templateName, languageCode, templateComponents } = params;

        payload.template = {
          name: templateName || params.template_name,
          language: { code: languageCode || params.language_code || 'en_US' }
        };

        if (templateComponents && templateComponents.length > 0) {
          const resolvedComponents = await Promise.all(templateComponents.map(async (comp) => {
            if (comp.type !== 'carousel' || !comp.cards) return comp;
            const resolvedCards = await Promise.all(comp.cards.map(async (card) => {
              const resolvedCardComponents = await Promise.all((card.components || []).map(async (cardComp) => {
                if (cardComp.type !== 'header') return cardComp;
                const resolvedParams = await Promise.all((cardComp.parameters || []).map(async (p) => {
                  if (!p._uploadedFile) return p;
                  const file = p._uploadedFile;
                  const mediaId = await uploadMediaToWhatsApp({
                    phone_number_id: params.phone_number_id,
                    access_token: params.access_token,
                    buffer: file.buffer,
                    mime_type: file.mimetype,
                    filename: file.originalname
                  });
                  const { _uploadedFile, ...rest } = p;
                  rest[p.type] = { id: mediaId };
                  return rest;
                }));
                return { ...cardComp, parameters: resolvedParams };
              }));
              return { ...card, components: resolvedCardComponents };
            }));
            return { ...comp, cards: resolvedCards };
          }));
          payload.template.components = sanitizeTemplateComponents(resolvedComponents);
        }

        console.log('Template payload being sent to WhatsApp:', JSON.stringify(payload, null, 2));
        break;

      case MESSAGE_TYPES.REACTION:
        payload.reaction = {
          message_id: params.reactionMessageId,
          emoji: params.reactionEmoji
        };
        break;

      default:
        throw new Error(`Unsupported message type: ${messageType}`);
    }

    return payload;
  }

  async sendWhatsAppAPIMessage(params) {
    const { phone_number_id, access_token, payload, options = {} } = params;
    console.log("phone_number_id", phone_number_id);
    const apiUrl = `${WHATSAPP_GRAPH_API_APP_URL}/${WHATSAPP_API_VERSION}/${phone_number_id}/messages`;

    console.log('Sending WhatsApp API Payload:', JSON.stringify(payload, null, 2));

    return await sendWhatsAppGraphMessage({
      phoneNumberId: phone_number_id,
      accessToken: access_token,
      payload,
      apiUrl,
      context: 'sendWhatsAppAPIMessage',
      options
    });
  }

  async processMediaUpload(params, userId = null) {
    const { file, phone_number_id, access_token } = params;

    if (!file) {
      return { mediaId: null, localPath: null, messageType: MESSAGE_TYPES.TEXT };
    }

    const messageType = getWhatsAppTypeFromMime(file.mimetype);
    const isVoiceNote = isLikelyChatVoiceNote(file);

    if (messageType === MESSAGE_TYPES.AUDIO) {
      assertWhatsAppAllowedAudioMime(file.mimetype);
    }

    const uploadMimeType = messageType === MESSAGE_TYPES.AUDIO
      ? getWhatsAppAudioUploadMime(file.mimetype, { isVoiceNote })
      : file.mimetype;

    let buffer = file.buffer;
    if (!buffer && file.path) {
      try {
        if (file.path.startsWith('http')) {
          const response = await axios.get(file.path, { responseType: 'arraybuffer' });
          buffer = Buffer.from(response.data);
        } else {
          buffer = fs.readFileSync(path.join(process.cwd(), file.path));
        }
      } catch (err) {
        console.error('[BusinessAPI] Error reading file for buffer:', err.message);
      }
    }

    if (!buffer) {
      throw new Error("Could not retrieve file buffer for WhatsApp upload.");
    }

    let localPath = null;
    try {
      localPath = await saveBufferLocally(buffer, file.mimetype, messageType, userId);
    } catch (saveErr) {
      console.error('[BusinessAPI] Error saving media:', saveErr.message);
    }

    const mediaId = await uploadMediaToWhatsApp({
      phone_number_id: phone_number_id,
      access_token: access_token,
      buffer: buffer,
      mime_type: uploadMimeType,
      filename: file.originalname,
      isVoiceNote
    });

    return { mediaId, localPath, messageType, isVoiceNote };
  }


  getPublicMediaUrl(filePath) {
    if (!filePath) return null;
    if (String(filePath).startsWith('blob:')) {
      throw new Error('Invalid media URL: blob URLs are local browser references and must be uploaded first.');
    }

    if (filePath.startsWith('http://') || filePath.startsWith('https://')) {
      return filePath;
    }

    const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
    if (appUrl) {
      const cleanPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
      return `${appUrl}${cleanPath}`;
    }

    console.warn('[BusinessAPI] APP_URL not set, media URL may not be accessible:', filePath);
    return filePath;
  }

  async sendMessage(userId, params, connection = null) {
    const {
      recipientNumber,
      messageText,
      file,
      messageType = 'text',
      interactiveType,
      buttonParams,
      listParams,
      locationParams,
      mediaUrl,
      replyMessageId,
      reactionMessageId,
      reactionEmoji,
      templateId
    } = params;

    if (!connection) {
      throw new Error(
        'WhatsApp Business API connection not found. Please provide a connection ID.'
      );
    }

    const {
      access_token,
      phone_number_id,
      registred_phone_number
    } = connection;

    const myPhoneNumber = connection.registred_phone_number || registred_phone_number;


    let contact = null;
    if (!params.fromCampaignSystem && !params.contactId) {
      const normalizedRecipient = normalizeStoredPhone(recipientNumber);
      const phoneCandidates = [
        ...new Set([
          recipientNumber,
          normalizedRecipient,
          normalizedRecipient ? `+${normalizedRecipient}` : null
        ].filter(Boolean))
      ];

      contact = await Contact.findOne({
        phone_number: { $in: phoneCandidates },
        $or: [{ user_id: userId }, { created_by: userId }],
        deleted_at: null
      });

      if (!contact) {
        const softDeleted = await Contact.findOne({
          phone_number: { $in: phoneCandidates },
          user_id: userId,
          deleted_at: { $ne: null }
        });
        if (softDeleted) {
          softDeleted.deleted_at = null;
          await softDeleted.save();
          contact = softDeleted;
        }
      }

      if (!contact) {
        const canonicalPhone = normalizedRecipient || recipientNumber;
        try {
          contact = await Contact.create({
            phone_number: canonicalPhone,
            name: canonicalPhone,
            source: 'whatsapp',
            user_id: userId,
            created_by: userId,
            status: 'lead'
          });
        } catch (createErr) {
          if (createErr?.code === 11000) {
            contact = await Contact.findOne({
              phone_number: { $in: phoneCandidates },
              user_id: userId
            });
          } else {
            throw createErr;
          }
        }
      }
    } else {
      contact = { _id: params.contactId || null };
    }

    let mediaId = null;
    let fileMediaUrl = null;
    let localFilePath = null;
    let isVoiceNote = false;
    if (file && (messageType !== 'interactive' || interactiveType === 'button' || interactiveType === 'cta_url')) {
      if (file.buffer) {
        console.log('[BusinessAPI] Uploading media file with buffer:', {
          mimetype: file.mimetype,
          originalname: file.originalname,
          size: file.size || file.buffer.length
        });
        const mediaResult = await this.processMediaUpload({
          file,
          phone_number_id,
          access_token
        }, userId);
        mediaId = mediaResult.mediaId;
        localFilePath = mediaResult.localPath;
        fileMediaUrl = null;
        isVoiceNote = mediaResult.isVoiceNote || false;
        console.log('[BusinessAPI] Media upload result:', {
          mediaId,
          localFilePath,
          isVoiceNote,
          messageType: mediaResult.messageType
        });
      } else if (file.url) {
        const cleanRel = String(file.url).replace(/^\/+/, '');
        let absLocalPath = null;
        if (file.url.startsWith('/uploads/')) {
          absLocalPath = path.join(process.cwd(), cleanRel);
        } else if (file.url.startsWith('/tmp-fivestar-menu/')) {
          absLocalPath = path.join(os.tmpdir(), 'whatypie-fivestar-menu', path.basename(cleanRel));
        } else if (file.url.startsWith('/tmp-abhayavastra-catalog/')) {
          absLocalPath = path.join(os.tmpdir(), 'whatypie-abhayavastra-catalog', path.basename(cleanRel));
        }
        if (absLocalPath && fs.existsSync(absLocalPath)) {
          const stat = fs.statSync(absLocalPath);
          const cacheKey = `${phone_number_id}:${absLocalPath}`;
          const cachedEntry = LOCAL_MEDIA_ID_CACHE.get(cacheKey);
          if (
            cachedEntry &&
            cachedEntry.mtimeMs === stat.mtimeMs &&
            cachedEntry.expiresAt > Date.now()
          ) {
            mediaId = cachedEntry.mediaId;
            params._cachedMediaKey = cacheKey;
            params._cachedMediaPath = absLocalPath;
            params._cachedMediaMime = file.mimetype || 'image/jpeg';
          } else {
            const localBuffer = fs.readFileSync(absLocalPath);
            mediaId = await uploadMediaToWhatsApp({
              phone_number_id,
              access_token,
              buffer: localBuffer,
              mime_type: file.mimetype || 'image/jpeg',
              filename: path.basename(absLocalPath)
            });
            LOCAL_MEDIA_ID_CACHE.set(cacheKey, {
              mediaId,
              mtimeMs: stat.mtimeMs,
              expiresAt: Date.now() + LOCAL_MEDIA_ID_TTL_MS
            });
          }
          localFilePath = file.url;
          fileMediaUrl = null;
        } else {
          console.log('[BusinessAPI] Using media URL instead of buffer:', file.url);
          fileMediaUrl = this.getPublicMediaUrl(file.url);
        }
      }
    }

    const finalMediaUrl = fileMediaUrl || this.getPublicMediaUrl(mediaUrl);

    console.log('[BusinessAPI] Final media parameters:', {
      mediaId,
      finalMediaUrl,
      messageType,
      isVoiceNote,
      willUseMediaId: !!mediaId,
      willUseUrl: !mediaId && !!finalMediaUrl
    });

    const effectiveMessageType = messageType === MESSAGE_TYPES.CATALOG ? MESSAGE_TYPES.INTERACTIVE : messageType;
    const resolvedInteractiveType = effectiveMessageType === MESSAGE_TYPES.INTERACTIVE
      ? (interactiveType || (Array.isArray(params.sections) && params.sections.length > 0
        ? 'product_list'
        : (params.catalogId && params.productRetailerId ? 'product' : 'catalog_message')))
      : interactiveType;

    let whatsappPayload;

    if (effectiveMessageType === 'interactive') {
      const interactiveObj = this.buildInteractiveObject({
        ...params,
        mediaId,
        finalMediaUrl,
        interactiveType: resolvedInteractiveType
      });
      if (interactiveObj) {
        whatsappPayload = {
          messaging_product: 'whatsapp',
          to: recipientNumber,
          type: 'interactive',
          interactive: interactiveObj
        };
      }
    }

    else {
      whatsappPayload = await this.buildWhatsAppPayload({
        recipientNumber,
        messageType: effectiveMessageType,
        messageText,
        mediaId,
        mediaUrl: finalMediaUrl,
        fileName: file?.originalname,
        location: locationParams,
        templateName: params.templateName,
        template_name: params.templateName,
        languageCode: params.languageCode,
        language_code: params.languageCode,
        templateComponents: params.templateComponents,
        replyMessageId: replyMessageId,
        reactionMessageId: reactionMessageId,
        isVoiceNote: isVoiceNote,
        reactionEmoji: reactionEmoji,
        phone_number_id,
        access_token
      });
    }

    if (!whatsappPayload) {
      whatsappPayload = {
        messaging_product: 'whatsapp',
        to: recipientNumber,
        type: 'text',
        text: { body: messageText || 'Error: Empty Payload' }
      };
    }

    const allowQueueFallback = !params.fromCampaignSystem && !params._fromOutboundQueue;
    let apiResponse = null;
    let queuedRetryError = null;
    try {
      apiResponse = await this.sendWhatsAppAPIMessage({
        phone_number_id,
        access_token,
        payload: whatsappPayload,
        options: {
          allowQueueFallback,
          ...(params.senderOptions || {})
        }
      });
    } catch (sendErr) {
      const isRetryable = sendErr instanceof RetryableWhatsAppDeliveryError || Boolean(sendErr?.isRetryable);
      if (isRetryable && allowQueueFallback) {
        queuedRetryError = sendErr;
      } else if (!isRetryable && params._cachedMediaKey && params._cachedMediaPath && fs.existsSync(params._cachedMediaPath)) {
        LOCAL_MEDIA_ID_CACHE.delete(params._cachedMediaKey);
        const freshStat = fs.statSync(params._cachedMediaPath);
        const freshBuffer = fs.readFileSync(params._cachedMediaPath);
        const freshMediaId = await uploadMediaToWhatsApp({
          phone_number_id,
          access_token,
          buffer: freshBuffer,
          mime_type: params._cachedMediaMime || 'image/jpeg',
          filename: path.basename(params._cachedMediaPath)
        });
        LOCAL_MEDIA_ID_CACHE.set(params._cachedMediaKey, {
          mediaId: freshMediaId,
          mtimeMs: freshStat.mtimeMs,
          expiresAt: Date.now() + LOCAL_MEDIA_ID_TTL_MS
        });
        if (whatsappPayload[effectiveMessageType]?.id) {
          whatsappPayload[effectiveMessageType].id = freshMediaId;
        }
        if (whatsappPayload.interactive?.header?.image?.id) {
          whatsappPayload.interactive.header.image.id = freshMediaId;
        }
        try {
          apiResponse = await this.sendWhatsAppAPIMessage({
            phone_number_id,
            access_token,
            payload: whatsappPayload,
            options: {
              allowQueueFallback,
              ...(params.senderOptions || {})
            }
          });
        } catch (retryMediaErr) {
          const mediaRetryable = retryMediaErr instanceof RetryableWhatsAppDeliveryError || Boolean(retryMediaErr?.isRetryable);
          if (mediaRetryable && allowQueueFallback) {
            queuedRetryError = retryMediaErr;
          } else {
            throw retryMediaErr;
          }
        }
      } else {
        throw sendErr;
      }
    }
    const messageMeta = effectiveMessageType === 'interactive'
      ? {
        interactiveType: resolvedInteractiveType,
        buttons: resolvedInteractiveType === 'button' ? buttonParams : undefined,
        list: resolvedInteractiveType === 'list' ? listParams : undefined,
        flowId: resolvedInteractiveType === 'flow' ? params.flowId : undefined,
        flowToken: resolvedInteractiveType === 'flow' ? (whatsappPayload.interactive.action.parameters.flow_token) : undefined,
        flow_cta: resolvedInteractiveType === 'flow' ? (params.flowCta || params.buttonText || 'Open Form') : undefined,
        catalogId: ['product', 'product_list'].includes(resolvedInteractiveType) ? params.catalogId : undefined,
        productRetailerId: resolvedInteractiveType === 'product' ? params.productRetailerId : undefined,
        sections: resolvedInteractiveType === 'product_list' ? whatsappPayload.interactive.action.sections : undefined,
        thumbnailProductRetailerId: resolvedInteractiveType === 'catalog_message' ? params.thumbnailProductRetailerId : undefined,
      }
      : null;


    let savedMessage = null;
    if (!params.fromCampaignSystem) {
      let contentToStore = messageText || null;

      if (messageType === MESSAGE_TYPES.LOCATION && locationParams) {
        contentToStore = JSON.stringify({
          latitude: locationParams.latitude,
          longitude: locationParams.longitude,
          name: locationParams.name,
          address: locationParams.address
        });
      } else if (messageType === MESSAGE_TYPES.REACTION) {
        contentToStore = reactionEmoji;
      }

      const isQueued = Boolean(queuedRetryError);
      savedMessage = await Message.create({
        sender_number: myPhoneNumber,
        user_id: userId,
        recipient_number: recipientNumber,
        contact_id: contact?._id || params.contactId,
        content: contentToStore,
        message_type: effectiveMessageType,
        file_url: localFilePath || finalMediaUrl || null,
        file_type: file?.mimetype || null,
        from_me: true,
        direction: 'outbound',
        wa_message_id: isQueued ? null : (apiResponse?.messages?.[0]?.id || null),
        delivery_status: isQueued ? 'pending' : 'sent',
        wa_status: isQueued ? null : 'sent',
        wa_timestamp: new Date(),
        metadata: isQueued
          ? {
              queued: true,
              phone_number_id,
              whatsappPhoneNumberId: params.whatsappPhoneNumberId
                ? String(params.whatsappPhoneNumberId)
                : (params.whatsappPhoneNumber?._id ? String(params.whatsappPhoneNumber._id) : null),
              whatsappPayload,
              retryReason: queuedRetryError.message
            }
          : {
              ...(apiResponse && typeof apiResponse === 'object' ? apiResponse : {}),
              whatsappPhoneNumberId: params.whatsappPhoneNumberId
                ? String(params.whatsappPhoneNumberId)
                : (params.whatsappPhoneNumber?._id ? String(params.whatsappPhoneNumber._id) : null)
            },
        interactive_data: messageMeta,
        provider: 'business_api',
        reply_message_id: params.replyMessageId || null,
        reaction_message_id: params.reactionMessageId || null,
        template_id: templateId || null
      });

      if (isQueued && savedMessage) {
        await enqueueOutboundRetry({
          messageId: savedMessage._id.toString(),
          phoneNumberId: phone_number_id,
          payload: whatsappPayload,
          whatsappPhoneNumberId: params.whatsappPhoneNumberId || null,
          delayMs: queuedRetryError.retryAfterMs
        });
      }
    }

    return {
      messageId: savedMessage ? savedMessage._id.toString() : apiResponse?.messages?.[0]?.id || null,
      waMessageId: savedMessage ? savedMessage.wa_message_id : apiResponse?.messages?.[0]?.id || null,
      queued: Boolean(queuedRetryError),
      delivery_status: queuedRetryError ? 'pending' : 'sent',
      recipientNumber,
      messageType: effectiveMessageType,
      timestamp: new Date(),
      apiResponse,
      provider: 'business_api'
    };
  }

  async getMessages(userId, contactNumber, connection = null, options = {}) {
    if (!connection) {
      throw new Error('WhatsApp Business API connection not found');
    }

    const myPhoneNumber = connection.display_phone_number || connection.registred_phone_number;
    const normMy = normalizeStoredPhone(myPhoneNumber);
    const normReg = normalizeStoredPhone(connection.registred_phone_number);
    const myPhoneVariants = [
      ...new Set([
        myPhoneNumber,
        connection.display_phone_number,
        connection.registred_phone_number,
        normMy,
        normMy ? `+${normMy}` : null,
        normReg,
        normReg ? `+${normReg}` : null
      ].filter(Boolean))
    ];

    const normContact = normalizeStoredPhone(contactNumber);
    const contactVariants = [
      ...new Set([
        contactNumber,
        normContact,
        normContact ? `+${normContact}` : null
      ].filter(Boolean))
    ];

    const contactQuery = Contact.findOne(
      {
        phone_number: { $in: contactVariants },
        $or: [{ user_id: userId }, { created_by: userId }],
        deleted_at: null
      },
      '_id phone_number',
      { lean: true }
    );

    const baseCondition = {
      $or: [
        {
          sender_number: { $in: contactVariants },
          recipient_number: { $in: myPhoneVariants },
          deleted_at: null
        },
        {
          sender_number: { $in: myPhoneVariants },
          recipient_number: { $in: contactVariants },
          deleted_at: null
        }
      ]
    };

    const query = { ...baseCondition };

    if (options.search) {
      query.content = { $regex: options.search, $options: 'i' };
    }

    if (options.start_date || options.end_date) {
      query.wa_timestamp = {};
      if (options.start_date) query.wa_timestamp.$gte = options.start_date;
      if (options.end_date) query.wa_timestamp.$lte = options.end_date;
    }

    const messagesQuery = Message.find(query)
      .sort({ wa_timestamp: 1, _id: 1 })
      .populate({
        path: 'template_id',
        select: 'template_name language category status message_body body_variables header footer_text buttons meta_template_id'
      })
      .populate('submission_id')
      .populate('user_id', 'name')
      .lean();

    const hasFilters = Boolean(options.search || options.start_date || options.end_date);
    const lastInboundQuery = hasFilters
      ? Message.findOne({
        sender_number: { $in: contactVariants },
        recipient_number: { $in: myPhoneVariants },
        deleted_at: null
      })
        .sort({ wa_timestamp: -1 })
        .select('wa_timestamp')
        .lean()
      : Promise.resolve(null);

    const [contact, messages, filteredLastInbound] = await Promise.all([
      contactQuery,
      messagesQuery,
      lastInboundQuery
    ]);

    let canChat = true;
    if (contact) {
      let lastInboundTimestamp = filteredLastInbound?.wa_timestamp || null;
      if (!hasFilters) {
        const myPhoneSet = new Set(myPhoneVariants);
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m.direction === 'inbound' || (myPhoneSet.has(m.recipient_number) && !myPhoneSet.has(m.sender_number))) {
            lastInboundTimestamp = m.wa_timestamp;
            break;
          }
        }
      }

      if (lastInboundTimestamp) {
        const lastMessageTime = new Date(lastInboundTimestamp);
        const currentTime = new Date();
        const timeDifference = currentTime - lastMessageTime;
        const twentyFourHours = 24 * 60 * 60 * 1000;

        canChat = timeDifference < twentyFourHours;
      }
    }

    const enrichedMessages = messages.map(message => ({
      ...message,
      can_chat: canChat,
      contact_id: contact ? contact._id.toString() : null
    }));

    return enrichedMessages;
  }

  async getConnectionStatus(userId, connection = null) {
    if (!connection) {
      throw new Error('WhatsApp Business API connection not found');
    }

    return {
      connected: !!connection,
    };
  }

  async initializeConnection(userId, connectionData) {
    if (!connectionData) {
      throw new Error('Connection data is required for Business API');
    }

    const { name, phone_number_id, access_token, whatsapp_business_account_id, registred_phone_number, app_id } = connectionData;

    if (!phone_number_id || !access_token || !whatsapp_business_account_id || !app_id) {
      throw new Error('Name, Phone number ID, access token, app_id, registred_phone_number and WhatsApp Business Account ID are required');
    }

    const connection = await WhatsappConnection.create({
      user_id: userId,
      name: name,
      phone_number_id: phone_number_id,
      access_token: access_token,
      whatsapp_business_account_id: whatsapp_business_account_id,
      registred_phone_number: registred_phone_number,
      app_id: app_id,
      is_active: true
    });

    return {
      success: true,
      connected: true,
      provider: 'business_api',
      connection: {
        id: connection._id.toString(),
        phone_number_id: connection.phone_number_id
      }
    };
  }

  async getRecentChats(userId, connection = null) {
    if (!connection) {
      throw new Error('WhatsApp Business API connection not found');
    }

    const myPhoneNumber = connection.registred_phone_number;
    const normReg = normalizeStoredPhone(connection.registred_phone_number);
    const normDisp = normalizeStoredPhone(connection.display_phone_number);

    const myPhoneVariants = [
      ...new Set([
        myPhoneNumber,
        connection.display_phone_number,
        normReg,
        normReg ? '+' + normReg : null,
        normDisp,
        normDisp ? '+' + normDisp : null
      ].filter(Boolean))
    ];

    const messageProjection = {
      _id: '$_id',
      content: '$content',
      message_type: '$message_type',
      file_url: '$file_url',
      direction: '$direction',
      from_me: '$from_me',
      wa_timestamp: '$wa_timestamp',
      is_seen: '$is_seen',
      read_status: '$read_status'
    };

    const [outboundLatest, inboundLatest] = await Promise.all([
      Message.aggregate([
        {
          $match: {
            sender_number: { $in: myPhoneVariants },
            recipient_number: { $ne: null },
            deleted_at: null
          }
        },
        { $sort: { wa_timestamp: -1, _id: -1 } },
        { $group: { _id: '$recipient_number', doc: { $first: messageProjection } } }
      ]),
      Message.aggregate([
        {
          $match: {
            recipient_number: { $in: myPhoneVariants },
            sender_number: { $ne: null },
            deleted_at: null
          }
        },
        { $sort: { wa_timestamp: -1, _id: -1 } },
        { $group: { _id: '$sender_number', doc: { $first: messageProjection } } }
      ])
    ]);

    const myPhoneSet = new Set(myPhoneVariants);
    const myNormPhoneSet = new Set(
      myPhoneVariants.map((n) => normalizeStoredPhone(n)).filter(Boolean)
    );
    const latestByPeer = new Map();

    for (const row of [...outboundLatest, ...inboundLatest]) {
      const peerNumber = row?._id;
      const doc = row?.doc;
      if (!peerNumber || !doc) continue;
      const normPeer = normalizeStoredPhone(peerNumber) || peerNumber;
      if (myPhoneSet.has(peerNumber) || myNormPhoneSet.has(normPeer)) continue;

      const existing = latestByPeer.get(normPeer);
      const docTime = doc.wa_timestamp ? new Date(doc.wa_timestamp).getTime() : 0;
      const existingTime = existing?.doc?.wa_timestamp
        ? new Date(existing.doc.wa_timestamp).getTime()
        : -1;

      if (!existing || docTime >= existingTime) {
        latestByPeer.set(normPeer, {
          contactNumber: peerNumber,
          doc
        });
      }
    }

    const recentChats = Array.from(latestByPeer.values()).map(({ contactNumber, doc: lastMessage }) => ({
      contact: {
        number: contactNumber,
        name: contactNumber,
        avatar: null
      },
      lastMessage: {
        id: lastMessage._id.toString(),
        content: lastMessage.content,
        messageType: lastMessage.message_type,
        fileUrl: lastMessage.file_url,
        direction: lastMessage.direction,
        fromMe: lastMessage.from_me,
        createdAt: lastMessage.wa_timestamp,
        is_seen: lastMessage.is_seen || false,
        read_status: lastMessage.read_status || 'unread'
      }
    }));

    return recentChats.sort((a, b) => {
      if (!a.lastMessage && !b.lastMessage) return 0;
      if (!a.lastMessage) return 1;
      if (!b.lastMessage) return -1;
      return new Date(b.lastMessage.createdAt) - new Date(a.lastMessage.createdAt);
    });
  }

  async disconnect(userId, connection = null) {
    if (!connection) {
      throw new Error('WhatsApp Business API connection not found');
    }

    const { WhatsappWaba, WhatsappConnection, WhatsappPhoneNumber } = await import('../../../models/index.js');

    let phone_number_id = connection.phone_number_id;

    if (!phone_number_id) {
      const phoneDoc = await WhatsappPhoneNumber.findOne({ waba_id: connection._id || connection.id, deleted_at: null });
      if (phoneDoc) {
        phone_number_id = phoneDoc.phone_number_id;
      }
    }

    const deleteOps = [
      WhatsappWaba.findOneAndDelete(
        { _id: connection._id || connection.id, user_id: userId }
      )
    ];

    if (phone_number_id) {
      deleteOps.push(
        WhatsappConnection.findOneAndDelete(
          { phone_number_id: phone_number_id, user_id: userId }
        ),
        WhatsappPhoneNumber.deleteMany(
          {
            $or: [
              { waba_id: connection._id || connection.id },
              { phone_number_id: phone_number_id }
            ],
            user_id: userId
          }
        )
      );
    }

    await Promise.all(deleteOps);


    return { success: true };
  }
}

