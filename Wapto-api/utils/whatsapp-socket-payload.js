import { WhatsappPhoneNumber } from '../models/index.js';
import { normalizeStoredPhone } from './phone-normalization.js';

/**
 * Resolve WhatsappPhoneNumber Mongo _id for socket payloads (UI filters on this id).
 */
export async function resolveWhatsappPhoneNumberMongoId({
  explicitId = null,
  graphPhoneNumberId = null,
  messageDoc = null
} = {}) {
  if (explicitId) return String(explicitId);

  const metaId = messageDoc?.metadata?.whatsappPhoneNumberId;
  if (metaId) return String(metaId);

  if (graphPhoneNumberId) {
    const doc = await WhatsappPhoneNumber.findOne({
      phone_number_id: String(graphPhoneNumberId),
      deleted_at: null
    })
      .sort({ is_active: -1, updatedAt: -1 })
      .select('_id')
      .lean();
    if (doc?._id) return doc._id.toString();
  }

  if (messageDoc) {
    const variants = new Set();
    for (const n of [messageDoc.sender_number, messageDoc.recipient_number]) {
      if (!n) continue;
      const digits = normalizeStoredPhone(n);
      variants.add(n);
      if (digits) {
        variants.add(digits);
        variants.add(`+${digits}`);
      }
    }
    const list = [...variants].filter(Boolean);
    if (list.length) {
      const doc = await WhatsappPhoneNumber.findOne({
        deleted_at: null,
        display_phone_number: { $in: list }
      })
        .sort({ is_active: -1, updatedAt: -1 })
        .select('_id')
        .lean();
      if (doc?._id) return doc._id.toString();
    }
  }

  return null;
}

export function buildWhatsappSocketPayload(messageDoc, { whatsappPhoneNumberId = null, template = null } = {}) {
  if (!messageDoc) return null;

  const senderNumber = messageDoc.sender_number;
  const recipientNumber = messageDoc.recipient_number;
  const contactId = messageDoc.contact_id?.toString?.() || (messageDoc.contact_id ? String(messageDoc.contact_id) : null);

  return {
    id: messageDoc._id.toString(),
    content: messageDoc.content,
    interactiveData: messageDoc.interactive_data,
    messageType: messageDoc.message_type,
    fileUrl: messageDoc.file_url || null,
    template: template ?? messageDoc.template_id ?? null,
    createdAt: messageDoc.wa_timestamp || messageDoc.created_at,
    can_chat: true,
    delivered_at: messageDoc.delivered_at || null,
    delivery_status: messageDoc.delivery_status || 'pending',
    is_delivered: messageDoc.is_delivered || false,
    is_seen: messageDoc.is_seen || false,
    seen_at: messageDoc.seen_at || null,
    wa_status: messageDoc.wa_status || null,
    wa_message_id: messageDoc.wa_message_id || null,
    direction: messageDoc.direction || null,
    reply_message_id: messageDoc.reply_message_id || null,
    reaction_message_id: messageDoc.reaction_message_id || null,
    contact_id: contactId,
    sender: {
      id: senderNumber,
      name: senderNumber,
      contact_id: contactId
    },
    recipient: {
      id: recipientNumber,
      name: recipientNumber
    },
    submission_id: messageDoc.submission_id?._id || messageDoc.submission_id || null,
    fields: messageDoc.submission_id?.fields || [],
    user_id: messageDoc.user_id?.toString?.() || (messageDoc.user_id ? String(messageDoc.user_id) : null),
    whatsapp_phone_number_id: whatsappPhoneNumberId ? String(whatsappPhoneNumberId) : null
  };
}