import { WhatsappPhoneNumber, Message, EcommerceOrder, EcommerceProduct, User, AppointmentBooking, AppointmentConfig, Contact, FacebookAdCampaign, AutomationFlow, Setting } from '../models/index.js';
import moment from 'moment';
import {
  isWithinWorkingHours,
  findMatchingBot,
  sendAutomatedReply,
  assignRoundRobin
} from '../utils/automated-response.service.js';
import db from '../models/index.js';
const { WabaConfiguration } = db;
import { parseIncomingMessage, getWhatsAppMediaUrl, downloadAndStoreMedia } from '../utils/whatsapp-message-handler.js';
import automationEngine from '../utils/automation-engine.js';
import { updateWhatsAppStatus } from '../utils/message-status.service.js';
import { updateCampaignStatsFromWhatsApp } from '../utils/campaign-stats.service.js';
import { sendPushNotification } from '../utils/one-signal.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';


export const handleWebhookVerification = async (req, res) => {
  console.log("called");
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  let expectedToken = process.env.WHATSAPP_VERIFY_TOKEN ? String(process.env.WHATSAPP_VERIFY_TOKEN).trim() : '';
  if (!expectedToken) {
    try {
      const setting = await Setting.findOne().select('webhook_verification_token').lean();
      expectedToken = setting?.webhook_verification_token ? String(setting.webhook_verification_token).trim() : '';
    } catch (err) {
      console.error('[Webhook] Failed to load verify token from settings:', err.message);
    }
  }

  if (mode === 'subscribe' && token && expectedToken && token === expectedToken) {
    return res.status(200).send(challenge);
  }

  return res.sendStatus(403);
};




const PHONE_CONFIG_CACHE = new Map();
const PHONE_CONFIG_TTL_MS = 60 * 1000;
const downstreamSenderQueues = new Map();

const enqueueDownstreamWork = (senderKey, taskFn) => {
  const key = String(senderKey || 'default');
  const prev = downstreamSenderQueues.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(taskFn)
    .finally(() => {
      if (downstreamSenderQueues.get(key) === next) {
        downstreamSenderQueues.delete(key);
      }
    });
  downstreamSenderQueues.set(key, next);
  return next;
};
const ALLOWED_MESSAGE_TYPES = new Set([
  'text', 'link', 'image', 'sticker', 'file', 'video', 'poll', 'form',
  'system', 'call', 'document', 'audio', 'location', 'interactive',
  'template', 'order', 'system_messages', 'reaction', 'unsupported', 'unknown'
]);

const processDownstreamInboundTasks = async ({
  message,
  whatsappPhoneNumber,
  contactDoc,
  messageDoc,
  senderPhone,
  content,
  fileType,
  interactiveId,
  value,
  entry
}) => {
  let automatedHandled = false;

  // 6. Isolated Downstream Work (Ad Referrals)
  if (message.referral && message.referral.source_id && message.referral.source_type === 'ad') {
    try {
      const adId = message.referral.source_id;
      console.log(`[Webhook] Ad Referral detected: source_id=${adId}`);

      const campaign = await FacebookAdCampaign.findOne({ fb_ad_id: adId }).lean();

      if (campaign && campaign.automation_trigger && campaign.automation_trigger.type_name !== 'none') {
        const trigger = campaign.automation_trigger;
        console.log(`[Webhook] Found linked automation: ${trigger.type_name} (${trigger.id})`);

        if (trigger.type_name === 'reply_material') {
          await sendAutomatedReply({
            wabaId: whatsappPhoneNumber.waba_id._id || whatsappPhoneNumber.waba_id,
            contactId: contactDoc._id,
            replyType: 'reply_material',
            replyId: trigger.id,
            senderNumber: message.from,
            incomingText: content,
            userId: whatsappPhoneNumber.user_id,
            whatsappPhoneNumberId: whatsappPhoneNumber._id
          });
          automatedHandled = true;
        } else if (trigger.type_name === 'workflow') {
          const flow = await AutomationFlow.findById(trigger.id).lean();
          if (flow && flow.is_active) {
            await automationEngine.executeFlow(flow, {
              message: content,
              senderNumber: message.from,
              recipientNumber: whatsappPhoneNumber.display_phone_number,
              messageType: message.type,
              userId: whatsappPhoneNumber.user_id.toString(),
              whatsappPhoneNumberId: whatsappPhoneNumber._id.toString(),
              waMessageId: message.id,
              contactId: contactDoc._id.toString(),
              timestamp: new Date(Number(message.timestamp) * 1000),
              event_type: 'ad_click'
            });
            automatedHandled = true;
          }
        }
      }
    } catch (attrError) {
      console.error('[Webhook] Error handling ad referral attribution:', attrError);
    }
  }

  // 7. Isolated Downstream Work (Non-blocking Push Notifications)
  try {
    const notificationContent = content || (fileType ? `Received ${fileType}` : 'New message');
    const senderName = contactDoc.name || message.from;
    User.findById(whatsappPhoneNumber.user_id)
      .select('player_id')
      .lean()
      .then((user) => {
        if (user && user.player_id) {
          return sendPushNotification({
            userIds: user.player_id,
            heading: `New message from ${senderName}`,
            content: notificationContent.length > 100 ? notificationContent.substring(0, 97) + '...' : notificationContent,
            data: {
              contact_id: contactDoc._id.toString(),
              wa_message_id: message.id,
              sender_number: message.from,
              type: 'incoming_message'
            }
          });
        }
        return null;
      })
      .catch((pushError) => {
        console.error('Error sending push notification:', pushError);
      });
  } catch (pushError) {
    console.error('Error queuing push notification:', pushError);
  }

  // 8. Isolated Downstream Work (Interactive Appointment Questionnaires)
  const metadata = contactDoc.metadata || {};
  const waitingType = metadata.automation_waiting_type;
  const configId = metadata.automation_waiting_config_id;
  const bookingId = metadata.automation_current_booking_id;

  if (message.type === 'interactive' && (waitingType || bookingId)) {
    console.log(`[PIVOTAL] Entering Clinical Priority Handler: WaitingType=${waitingType}, BookingId=${bookingId}`);
  }

  if (waitingType === 'appointment_question' && message.type === 'text') {
    try {
      const inputData = JSON.parse(metadata.automation_input_data || "{}");
      const answers = inputData.appointment_answers || {};
      const questionId = metadata.automation_current_question_id;

      if (questionId) {
        answers[questionId] = content;
        inputData.appointment_answers = answers;

        contactDoc.metadata.automation_waiting_type = null;
        contactDoc.markModified('metadata');
        await contactDoc.save();

        const { default: appointmentService } = await import('../services/appointment.service.js');
        console.log(`[PIVOTAL] Resuming Questionnaire. Handing off to startConversationalFlow.`);
        await appointmentService.startConversationalFlow({
          userId: whatsappPhoneNumber.user_id,
          contactId: contactDoc._id,
          configId: metadata.automation_waiting_config_id,
          whatsappPhoneNumberId: whatsappPhoneNumber._id,
          inputData: inputData
        });
        return;
      }
    } catch (err) {
      console.error("[PIVOTAL] Error resuming questionnaire:", err);
    }
  } else if (message.type === 'interactive' && message.interactive?.type === 'list_reply' && waitingType?.startsWith('appointment_')) {
    const selectionId = message.interactive.list_reply.id;
    try {
      const { default: appointmentService } = await import('../services/appointment.service.js');
      const inputData = JSON.parse(metadata.automation_input_data || "{}");

      if (waitingType === 'appointment_date_selection' && selectionId.startsWith('date_')) {
        const selectedDate = selectionId.replace('date_', '');
        console.log(`[PIVOTAL] Date selection detected: ${selectedDate}`);
        await appointmentService.sendTimeSelection(whatsappPhoneNumber.user_id, contactDoc._id, configId, selectedDate, whatsappPhoneNumber._id, inputData);
        return;
      } else if (waitingType === 'appointment_time_selection' && selectionId.startsWith('slot_')) {
        const slotStart = selectionId.replace('slot_', '');
        console.log(`[PIVOTAL] Slot selection detected: ${slotStart}`);
        const { AppointmentConfig } = await import('../models/index.js');
        const config = await AppointmentConfig.findById(configId).lean();
        const duration = config?.duration_minutes || 30;
        const startTime = new Date(slotStart);
        const endTime = new Date(startTime.getTime() + duration * 60000);
        const rescheduleBookingId = metadata.automation_reschedule_booking_id;

        if (rescheduleBookingId) {
          await appointmentService.rescheduleBooking(rescheduleBookingId, startTime.toISOString(), endTime.toISOString(), whatsappPhoneNumber._id);
          contactDoc.metadata.automation_waiting_type = null;
          contactDoc.metadata.automation_reschedule_booking_id = null;
          contactDoc.markModified('metadata');
          await contactDoc.save();
        } else {
          const booking = await appointmentService.createBooking({
            configId,
            contactId: contactDoc._id,
            userId: whatsappPhoneNumber.user_id,
            startTime,
            endTime: endTime.toISOString(),
            answers: inputData.appointment_answers || {},
            whatsappPhoneNumberId: whatsappPhoneNumber._id
          });

          console.log(`[PIVOTAL] Booking Created: ${booking._id}. Sending confirmation...`);

          contactDoc.metadata.automation_waiting_type = null;
          contactDoc.metadata.automation_waiting_config_id = null;
          contactDoc.markModified('metadata');
          await contactDoc.save();

          if (!config?.success_template_id) {
            const { default: unifiedWhatsAppService } = await import('../services/whatsapp/unified-whatsapp.service.js');
            const visitDate = moment(startTime).format('dddd, MMM D, YYYY');
            const visitTime = moment(startTime).format('h:mm A');
            const locationLine = config?.location ? `\n📍 Location: ${config.location}` : '';
            await unifiedWhatsAppService.sendMessage(whatsappPhoneNumber.user_id, {
              recipientNumber: contactDoc.phone_number,
              messageType: 'text',
              messageText: `✅ *Site Visit Confirmed!*\n\n📅 Date: ${visitDate}\n⏰ Time: ${visitTime}${locationLine}\n\nOur expert will be there to guide you personally. See you soon! 🏡\n\n_Reply *reschedule* or *cancel* if your plans change._`,
              whatsappPhoneNumberId: whatsappPhoneNumber._id
            });
          }
        }
        return;
      }
    } catch (err) {
      console.error("[PIVOTAL] Error handling appointment list reply:", err);
    }
  } else if (message.type === 'interactive' && message.interactive?.type === 'button_reply' && (waitingType === 'appointment_status_selection' || bookingId)) {
    const buttonId = message.interactive.button_reply.id;
    if (buttonId.startsWith('status_')) {
      try {
        const { default: appointmentService } = await import('../services/appointment.service.js');
        console.log(`[PIVOTAL] Status Update detected: ${buttonId} for Booking: ${bookingId}`);

        if (buttonId === 'status_confirm') {
          if (bookingId) {
            const booking = await AppointmentBooking.findByIdAndUpdate(bookingId, { status: 'confirmed' }, { returnDocument: 'after' });
            if (booking) {
              const config = await AppointmentConfig.findById(booking.config_id).lean();
              if (config?.confirm_template_id) {
                await appointmentService.sendAppointmentTemplate(whatsappPhoneNumber.user_id, contactDoc._id, config.confirm_template_id, booking, 'confirm', whatsappPhoneNumber._id);
              }
            }
          }
          contactDoc.metadata.automation_waiting_type = null;
        } else if (buttonId === 'status_cancel') {
          if (bookingId) {
            await appointmentService.cancelBooking(bookingId, whatsappPhoneNumber._id);
          }
          contactDoc.metadata.automation_waiting_type = null;
        } else if (buttonId === 'status_reschedule') {
          if (bookingId) {
            const inputData = JSON.parse(metadata.automation_input_data || "{}");
            contactDoc.metadata.automation_reschedule_booking_id = bookingId;
            contactDoc.markModified('metadata');
            await contactDoc.save();
            await appointmentService.sendDateSelection(whatsappPhoneNumber.user_id, contactDoc._id, configId, whatsappPhoneNumber._id, inputData);
            return;
          }
        }

        contactDoc.markModified('metadata');
        await contactDoc.save();
        return;
      } catch (err) {
        console.error("[PIVOTAL] Error handling appointment status button:", err);
      }
    }
  }

  // 9. Isolated Downstream Work (Meta Flow Response / NFM Reply)
  if (message.type === 'interactive' && message.interactive?.type === 'nfm_reply') {
    try {
      const { default: appointmentWebhookService } = await import('../services/whatsapp/appointment-webhook.service.js');
      const handled = await appointmentWebhookService.handleFlowResponse(message, contactDoc);

      if (!handled) {
        const { default: metaFlowService } = await import('../services/whatsapp/meta-flow.service.js');
        const submission = await metaFlowService.handleFlowSubmission(message, whatsappPhoneNumber, contactDoc);
        if (submission?._id) {
          messageDoc.submission_id = submission._id;
          await messageDoc.save();
          console.log(`[Webhook] Linked submission ${submission._id} to message ${messageDoc._id}`);
        }
      }
    } catch (err) {
      console.error("Error processing meta-flow/appointment submission:", err);
    }
  }

  // 10. Isolated Downstream Work (Ecommerce Orders)
  if (message.order) {
    try {
      const order = message.order;
      const rawItems = Array.isArray(order.product_items) ? order.product_items : [];
      const missingNameRetailerIds = [
        ...new Set(
          rawItems
            .filter((item) => !item.name && (item.product_retailer_id || item.retailer_id))
            .map((item) => String(item.product_retailer_id || item.retailer_id))
        )
      ];

      const productNameMap = {};
      if (missingNameRetailerIds.length > 0) {
        try {
          const products = await EcommerceProduct.find({
            user_id: whatsappPhoneNumber.user_id,
            retailer_id: { $in: missingNameRetailerIds },
            deleted_at: null
          })
            .select('retailer_id name currency')
            .lean();
          for (const prod of products) {
            if (prod.retailer_id) {
              productNameMap[String(prod.retailer_id)] = prod;
            }
          }
        } catch (productLookupError) {
          console.warn('[Webhook] Failed to resolve EcommerceProduct names:', productLookupError.message);
        }
      }

      const items = rawItems.map((item) => {
        const retailerId = item.product_retailer_id || item.retailer_id || null;
        const matchedProduct = retailerId ? productNameMap[String(retailerId)] : null;
        return {
          product_retailer_id: retailerId,
          quantity: Number(item.quantity) || 1,
          price: item.item_price !== undefined && item.item_price !== null ? Number(item.item_price) : null,
          name: item.name || matchedProduct?.name || null,
          raw: item
        };
      });

      const totalPrice = items.reduce(
        (sum, it) => (it.price && it.quantity ? sum + it.price * it.quantity : sum),
        0
      );

      const createdOrder = await EcommerceOrder.create({
        user_id: whatsappPhoneNumber.user_id,
        phone_no_id: whatsappPhoneNumber._id,
        contact_id: contactDoc._id,
        wa_message_id: message.id,
        wa_order_id: order.id || null,
        currency: order.currency || null,
        total_price: Number.isFinite(totalPrice) ? totalPrice : null,
        items,
        raw_payload: message
      });

      const enrichedItems = items.map((item) => ({
        product_retailer_id: item.product_retailer_id,
        name: item.name,
        quantity: item.quantity,
        price: item.price,
        currency: item.raw?.currency || createdOrder.currency || order.currency || null
      }));

      try {
        await automationEngine.triggerEvent("order_received", {
          order_id: createdOrder._id?.toString(),
          wa_order_id: createdOrder.wa_order_id,
          wa_message_id: createdOrder.wa_message_id,
          total_price: createdOrder.total_price,
          currency: createdOrder.currency,
          items_count: enrichedItems.length,
          items: enrichedItems,
          customer_name: contactDoc.name || contactDoc.push_name || message.from,
          customer_phone: senderPhone,
          order_text: order.text || '',
          senderNumber: message.from,
          recipientNumber: whatsappPhoneNumber.display_phone_number,
          userId: whatsappPhoneNumber.user_id.toString(),
          whatsappPhoneNumberId: whatsappPhoneNumber._id.toString(),
          contactId: contactDoc._id.toString(),
          timestamp: new Date(Number(message.timestamp) * 1000)
        });
      } catch (automationOrderError) {
        console.error('Error triggering order_received automation:', automationOrderError);
      }
    } catch (orderError) {
      console.error('Error saving WhatsApp order:', orderError);
    }
  }

  // 11. Isolated Downstream Work (Automation Event message_received)
  try {
    const isFlowInteractive = interactiveId && String(interactiveId).includes('___');
    const automationMessage = isFlowInteractive ? interactiveId : content;

    await automationEngine.triggerEvent("message_received", {
      message: automationMessage,
      interactive_id: interactiveId,
      senderNumber: message.from,
      recipientNumber: whatsappPhoneNumber.display_phone_number,
      messageType: message.type,
      userId: whatsappPhoneNumber.user_id.toString(),
      whatsappPhoneNumberId: whatsappPhoneNumber._id.toString(),
      waMessageId: message.id,
      waJid: message.from,
      contactId: contactDoc?._id?.toString(),
      timestamp: new Date(Number(message.timestamp) * 1000),
    });
  } catch (automationError) {
    console.error('Error triggering automation:', automationError);
  }

  // 12. Isolated Downstream Work (Chatbots, Out of Hours, Welcome, Fallback Messages)
  try {
    const wabaId = whatsappPhoneNumber.waba_id._id || whatsappPhoneNumber.waba_id;
    const config = await WabaConfiguration.findOne({ waba_id: wabaId });

    const nowIncoming = new Date();
    contactDoc.last_incoming_message_at = nowIncoming;
    const contactUpdate = { last_incoming_message_at: nowIncoming };
    if (!contactDoc.user_id) {
      contactDoc.user_id = whatsappPhoneNumber.user_id;
      contactUpdate.user_id = whatsappPhoneNumber.user_id;
    }
    await Contact.updateOne({ _id: contactDoc._id }, { $set: contactUpdate });

    const chatAssignment = await db.ChatAssignment.findOne({
      sender_number: { $in: [...new Set([message.from, senderPhone, senderPhone ? `+${senderPhone}` : null].filter(Boolean))] },
      whatsapp_phone_number_id: whatsappPhoneNumber._id,
      status: 'assigned'
    }).lean();

    if (chatAssignment && chatAssignment.chatbot_id) {
      const isExpired = chatAssignment.chatbot_expires_at && new Date() > new Date(chatAssignment.chatbot_expires_at);
      if (!isExpired) {
        console.log(`[Webhook] Forwarding message to assigned chatbot ${chatAssignment.chatbot_id}`);
        await sendAutomatedReply({
          wabaId,
          contactId: contactDoc._id,
          replyType: 'chatbot',
          replyId: chatAssignment.chatbot_id,
          senderNumber: message.from,
          incomingText: content,
          userId: whatsappPhoneNumber.user_id,
          whatsappPhoneNumberId: whatsappPhoneNumber._id
        });
        automatedHandled = true;
      } else {
        console.log(`[Webhook] Chatbot assignment expired for ${message.from}`);
        await db.ChatAssignment.findByIdAndUpdate(chatAssignment._id, { chatbot_id: null, chatbot_expires_at: null });
      }
    }

    const open = await isWithinWorkingHours(wabaId);
    if (!open && config?.out_of_working_hours?.id) {
      await sendAutomatedReply({
        wabaId,
        contactId: contactDoc._id,
        replyType: config.out_of_working_hours.type,
        replyId: config.out_of_working_hours.id,
        senderNumber: message.from,
        incomingText: content,
        userId: whatsappPhoneNumber.user_id,
        whatsappPhoneNumberId: whatsappPhoneNumber._id
      });
      automatedHandled = true;
    }

    if (!automatedHandled) {
      const matchingBot = await findMatchingBot(wabaId, content);
      if (matchingBot) {
        await sendAutomatedReply({
          wabaId,
          contactId: contactDoc._id,
          replyType: matchingBot.reply_type,
          replyId: matchingBot.reply_id,
          senderNumber: message.from,
          incomingText: content,
          userId: whatsappPhoneNumber.user_id,
          whatsappPhoneNumberId: whatsappPhoneNumber._id
        });
        automatedHandled = true;
      }
    }

    const isNewContact = (Date.now() - new Date(contactDoc.created_at).getTime() < 10000);

    if (!automatedHandled && isNewContact) {
      if (config?.welcome_message?.id) {
        await sendAutomatedReply({
          wabaId,
          contactId: contactDoc._id,
          replyType: config.welcome_message.type,
          replyId: config.welcome_message.id,
          senderNumber: message.from,
          incomingText: content,
          userId: whatsappPhoneNumber.user_id,
          whatsappPhoneNumberId: whatsappPhoneNumber._id
        });
        automatedHandled = true;
      }

      if (config?.round_robin_assignment) {
        await assignRoundRobin(whatsappPhoneNumber.user_id, contactDoc._id, whatsappPhoneNumber._id);
      }
    }

    if (!automatedHandled && config?.fallback_message?.id) {
      await sendAutomatedReply({
        wabaId,
        contactId: contactDoc._id,
        replyType: config.fallback_message.type,
        replyId: config.fallback_message.id,
        senderNumber: message.from,
        incomingText: content,
        userId: whatsappPhoneNumber.user_id,
        whatsappPhoneNumberId: whatsappPhoneNumber._id
      });
    }
  } catch (autoErr) {
    console.error('Error in advanced automated handling:', autoErr);
  }

  // 13. Call Permissions
  if (message.type === 'interactive' && message.interactive?.call_permission_reply) {
    try {
      const permissionResponse = message.interactive.call_permission_reply;
      if (permissionResponse.response === 'accept') {
        await Contact.findOneAndUpdate(
          { phone_number: { $in: [...new Set([senderPhone, message.from, senderPhone ? `+${senderPhone}` : null].filter(Boolean))] } },
          {
            call_permission_status: 'granted',
            call_permission_type: permissionResponse.is_permanent ? 'permanent' : 'temporary',
            call_permission_updated_at: new Date()
          }
        );

        const { handleCallPermissionGranted } = await import('../utils/whatsapp-message-handler.js');
        await handleCallPermissionGranted(
          senderPhone,
          value.metadata?.phone_number_id,
          entry?.id
        );
      } else if (permissionResponse.response === 'reject') {
        await Contact.findOneAndUpdate(
          { phone_number: { $in: [...new Set([senderPhone, message.from, senderPhone ? `+${senderPhone}` : null].filter(Boolean))] } },
          {
            call_permission_status: 'denied',
            call_permission_updated_at: new Date()
          }
        );
      }
    } catch (permissionError) {
      console.error('Error handling call permission response:', permissionError);
    }
  }
};

export const handleIncomingMessage = async (req, res, io = null, changeContext = null, options = {}) => {
  try {
    console.log("WhatsApp webhook called");

    const entry = req.body?.entry?.[0];
    const change = changeContext || entry?.changes?.[0];
    const value = change?.value;

    if (!value?.messages || !Array.isArray(value.messages)) {
      if (res && !res.headersSent) return res.sendStatus(200);
      return;
    }

    const phoneNumberId = value.metadata?.phone_number_id;

    let whatsappPhoneNumber = null;
    const cachedPhoneEntry = phoneNumberId ? PHONE_CONFIG_CACHE.get(phoneNumberId) : null;
    if (cachedPhoneEntry && cachedPhoneEntry.expiresAt > Date.now()) {
      whatsappPhoneNumber = cachedPhoneEntry.doc;
    } else {
      whatsappPhoneNumber = await WhatsappPhoneNumber.findOne({
        phone_number_id: phoneNumberId,
        deleted_at: null
      })
        .sort({ is_active: -1, updatedAt: -1 })
        .populate('waba_id')
        .lean();
      if (phoneNumberId && whatsappPhoneNumber && whatsappPhoneNumber.waba_id) {
        PHONE_CONFIG_CACHE.set(phoneNumberId, {
          doc: whatsappPhoneNumber,
          expiresAt: Date.now() + PHONE_CONFIG_TTL_MS
        });
      }
    }

    if (!whatsappPhoneNumber || !whatsappPhoneNumber.waba_id) {
      console.log(`WhatsApp phone number not found for phone_number_id: ${phoneNumberId}`);
      if (res && !res.headersSent) return res.sendStatus(200);
      return;
    }

    const { access_token } = whatsappPhoneNumber.waba_id;
    const contactModule = await import('../models/index.js');
    const Contact = contactModule.Contact;
    const userId = whatsappPhoneNumber.user_id;

    for (const message of value.messages) {
      try {
        if (message.type === 'call') {
          try {
            const callAutomationService = (await import('../services/whatsapp/call-automation.service.js')).default;
            callAutomationService.handleIncomingCall(
              message.call.id,
              value.metadata?.phone_number_id,
              message.from
            );
          } catch (callErr) {
            console.error("Error handling incoming call message:", callErr);
          }
          continue;
        }

        // 1. Idempotency Protection Check
        if (message.id) {
          const existingMessage = await Message.findOne({ wa_message_id: message.id }).lean();
          if (existingMessage) {
            console.log(`[Webhook] Duplicate wa_message_id detected (${message.id}), skipping message persistence.`);
            continue;
          }
        }

        const senderPhone = normalizeStoredPhone(message.from) || message.from;
        const contactPhoneVariants = [
          ...new Set([
            senderPhone,
            message.from,
            senderPhone ? `+${senderPhone}` : null
          ].filter(Boolean))
        ];

        const {
          content,
          mediaId,
          fileType,
          mimeType,
          interactiveId,
          interactiveData,
          replyMessageId,
          reactionMessageId,
          reactionEmoji
        } = parseIncomingMessage(message);

        // 2. Safe Media Downloading
        let mediaUrl = null;
        let storedPath = null;
        if (mediaId) {
          try {
            mediaUrl = await getWhatsAppMediaUrl(mediaId, access_token);
            storedPath = await downloadAndStoreMedia(
              mediaUrl,
              access_token,
              mimeType,
              fileType,
              whatsappPhoneNumber.user_id
            );
          } catch (mediaErr) {
            console.error(`[Webhook] Failed to download media (id=${mediaId}):`, mediaErr.message);
          }
        }

        // 3. Contact Resolution (supports stored + / non-+ phone variants)
        let contactDoc = await Contact.findOne({
          phone_number: { $in: contactPhoneVariants },
          user_id: userId,
          deleted_at: null
        });

        if (!contactDoc) {
          const softDeletedContact = await Contact.findOne({
            phone_number: { $in: contactPhoneVariants },
            user_id: userId,
            deleted_at: { $ne: null }
          });

          if (softDeletedContact) {
            softDeletedContact.deleted_at = null;
            softDeletedContact.name = softDeletedContact.name || senderPhone;
            softDeletedContact.source = softDeletedContact.source || 'whatsapp';
            await softDeletedContact.save();
            contactDoc = softDeletedContact;
          }
        }

        if (!contactDoc) {
          try {
            contactDoc = await Contact.create({
              phone_number: senderPhone,
              name: senderPhone,
              source: 'whatsapp',
              user_id: userId,
              created_by: userId,
              status: 'lead'
            });
          } catch (createErr) {
            if (createErr?.code === 11000) {
              contactDoc = await Contact.findOne({
                phone_number: { $in: contactPhoneVariants },
                user_id: userId
              });
              if (contactDoc && contactDoc.deleted_at) {
                contactDoc.deleted_at = null;
                await contactDoc.save();
              }
            } else {
              console.error('[Webhook] Error creating contact for incoming message:', createErr);
              continue;
            }
          }
        }

        if (!contactDoc) {
          console.error(`[Webhook] Unable to find/create contact for phone ${senderPhone}`);
          continue;
        }

        const safeMessageType = ALLOWED_MESSAGE_TYPES.has(message.type) ? message.type : 'unknown';

        const parsedTimestamp = Number(message.timestamp);
        const safeTimestamp = Number.isFinite(parsedTimestamp) && parsedTimestamp > 0
          ? new Date(parsedTimestamp * 1000)
          : new Date();

        // 4. Core Message Database Persistence
        const messageDoc = await Message.create({
          sender_number: senderPhone,
          recipient_number: whatsappPhoneNumber.display_phone_number,
          message_type: safeMessageType,
          content,
          wa_message_id: message.id,
          wa_media_id: mediaId,
          file_url: storedPath,
          file_type: fileType,
          from_me: false,
          direction: "inbound",
          wa_timestamp: safeTimestamp,
          metadata: message,
          user_id: whatsappPhoneNumber.user_id,
          contact_id: contactDoc._id,
          interactive_data: interactiveData,
          provider: 'business_api',
          reply_message_id: replyMessageId,
          reaction_message_id: reactionMessageId
        });

        console.log('[Webhook] Persisted inbound message', {
          messageId: messageDoc._id.toString(),
          waMessageId: message.id,
          from: senderPhone,
          to: whatsappPhoneNumber.display_phone_number,
          type: safeMessageType
        });

        // 5. Immediate Socket Emission (with contact_id included)
        if (io) {
          try {
            const populatedMessage = await Message.findById(messageDoc._id)
              .populate({
                path: 'template_id',
                select: 'template_name language category status message_body body_variables header footer_text buttons meta_template_id'
              })
              .populate('submission_id')
              .lean();

            if (populatedMessage) {
              const senderNumber = populatedMessage.sender_number;
              const recipientNumber = populatedMessage.recipient_number;

              const formattedMessage = {
                id: populatedMessage._id.toString(),
                content: populatedMessage.content,
                interactiveData: populatedMessage.interactive_data,
                messageType: populatedMessage.message_type,
                fileUrl: populatedMessage.file_url || null,
                template: populatedMessage.template_id || null,
                createdAt: populatedMessage.wa_timestamp,
                can_chat: true,
                delivered_at: populatedMessage.delivered_at || null,
                delivery_status: populatedMessage.delivery_status || 'pending',
                is_delivered: populatedMessage.is_delivered || false,
                is_seen: populatedMessage.is_seen || false,
                seen_at: populatedMessage.seen_at || null,
                wa_status: populatedMessage.wa_status || null,
                wa_message_id: populatedMessage.wa_message_id || null,
                direction: populatedMessage.direction || null,
                reply_message_id: populatedMessage.reply_message_id || null,
                reaction_message_id: populatedMessage.reaction_message_id || null,
                contact_id: contactDoc._id.toString(),
                sender: {
                  id: senderNumber,
                  name: senderNumber,
                  contact_id: contactDoc._id.toString()
                },
                recipient: {
                  id: recipientNumber,
                  name: recipientNumber
                },
                submission_id: populatedMessage.submission_id?._id || populatedMessage.submission_id || null,
                fields: populatedMessage.submission_id?.fields || [],
                user_id: populatedMessage.user_id?.toString(),
                whatsapp_phone_number_id: whatsappPhoneNumber._id?.toString()
              };

              if (formattedMessage.reply_message_id) {
                const replyMsg = await Message.findOne({ wa_message_id: formattedMessage.reply_message_id }).lean();
                if (replyMsg) {
                  formattedMessage.reply_message = {
                    id: replyMsg._id.toString(),
                    content: replyMsg.content,
                    interactiveData: replyMsg.interactive_data,
                    messageType: replyMsg.message_type,
                    fileUrl: replyMsg.file_url || null,
                    template: replyMsg.template_id || null,
                    createdAt: replyMsg.wa_timestamp,
                    wa_message_id: replyMsg.wa_message_id || null,
                    direction: replyMsg.direction || null,
                    sender: {
                      id: replyMsg.sender_number,
                      name: replyMsg.sender_number
                    }
                  };
                }
              }

              io.emit('whatsapp:message', formattedMessage);
            }
          } catch (socketErr) {
            console.error('[Webhook] Error formatting/emitting socket message:', socketErr);
          }
        }

        const downstreamPayload = {
          message,
          whatsappPhoneNumber,
          contactDoc,
          messageDoc,
          senderPhone,
          content,
          fileType,
          interactiveId,
          value,
          entry
        };

        if (options?.deferDownstream) {
          // Dispatch downstream automation/chatbot work asynchronously per sender so slow replies
          // never block webhook ingestion while rapid back-to-back messages stay ordered.
          const downstreamKey = `${value.metadata?.phone_number_id || ''}:${senderPhone}`;
          setImmediate(() => {
            enqueueDownstreamWork(downstreamKey, () =>
              processDownstreamInboundTasks(downstreamPayload)
            ).catch((downstreamErr) => {
              console.error('[Webhook] Error in async downstream inbound tasks:', downstreamErr);
            });
          });
        } else {
          await processDownstreamInboundTasks(downstreamPayload);
        }
      } catch (msgErr) {
        console.error(`[Webhook] Error processing inbound message ${message?.id || 'unknown'}:`, msgErr);
      }
    }

    if (res && !res.headersSent) {
      res.sendStatus(200);
    }

  } catch (error) {
    console.error("WhatsApp webhook error:", error);
    if (res && !res.headersSent) {
      res.sendStatus(200);
    }
  }
};


export const handleStatusUpdate = async (req, res, io = null, changeContext = null) => {
  try {
    console.log("WhatsApp status webhook called");

    const entry = req.body?.entry?.[0];
    const change = changeContext || entry?.changes?.[0];
    const value = change?.value;

    if (!value?.statuses || !Array.isArray(value.statuses)) {
      if (res && !res.headersSent) return res.sendStatus(200);
      return;
    }

    for (const status of value.statuses) {
      if (status.errors) {
        console.log("Status errors:", status.errors);
      }
      const waMessageId = status.id;
      const statusType = status.status;
      const timestamp = new Date(Number(status.timestamp) * 1000);

      console.log(`Processing status update for message ${waMessageId}: ${statusType}`);

      try {
        const updatedMessage = await updateWhatsAppStatus(waMessageId, statusType, timestamp);

        if (io && updatedMessage) {
          const populatedMessage = await Message.findById(updatedMessage._id)
            .populate({
              path: 'template_id',
              select: 'template_name language category status message_body body_variables header footer_text buttons meta_template_id'
            })
            .populate('submission_id')
            .lean();

          if (populatedMessage) {
            const senderNumber = populatedMessage.sender_number;
            const recipientNumber = populatedMessage.recipient_number;

            const formattedMessage = {
              id: populatedMessage._id.toString(),
              content: populatedMessage.content,
              interactiveData: populatedMessage.interactive_data,
              messageType: populatedMessage.message_type,
              fileUrl: populatedMessage.file_url || null,
              template: populatedMessage.template_id || null,
              createdAt: populatedMessage.wa_timestamp,
              can_chat: true,
              delivered_at: populatedMessage.delivered_at || null,
              delivery_status: populatedMessage.delivery_status || 'pending',
              is_delivered: populatedMessage.is_delivered || false,
              is_seen: populatedMessage.is_seen || false,
              seen_at: populatedMessage.seen_at || null,
              wa_status: populatedMessage.wa_status || null,
              direction: populatedMessage.direction || null,
              contact_id: populatedMessage.contact_id?.toString(),
              sender: {
                id: senderNumber,
                name: senderNumber,
                contact_id: populatedMessage.contact_id?.toString()
              },
              recipient: {
                id: recipientNumber,
                name: recipientNumber
              },
              submission_id: populatedMessage.submission_id?._id || populatedMessage.submission_id || null,
              fields: populatedMessage.submission_id?.fields || [],
              user_id: populatedMessage.user_id?.toString(),
              whatsapp_phone_number_id: populatedMessage.whatsapp_connection_id?.toString()
            };

            console.log("formattedMessage", formattedMessage);
            io.emit('whatsapp:status', formattedMessage);
          }
        }

        try {
          const { updateCampaignStatsFromWhatsApp } = await import('../utils/campaign-stats.service.js');
          const result = await updateCampaignStatsFromWhatsApp(waMessageId, statusType, timestamp);
          console.log(`Campaign stats update result for ${waMessageId}:`, result);
        } catch (campaignError) {
          console.error(`Error updating campaign stats for message ${waMessageId}:`, campaignError);
        }

        if (updatedMessage) {
          await automationEngine.triggerEvent("status_update", {
            waMessageId: waMessageId,
            status: statusType,
            timestamp: timestamp,
            recipientId: status.recipient_id,
            messageId: updatedMessage._id.toString(),
            userId: updatedMessage.user_id?.toString()
          });

          console.log(`Status updated successfully for message ${waMessageId}`);
        } else {
          console.log(`Status update processed for call: ${waMessageId}`);
        }

      } catch (updateError) {
        console.error(`Error updating status for message ${waMessageId}:`, updateError);
      }
    }

    if (res && !res.headersSent) {
      res.sendStatus(200);
    }
  } catch (error) {
    console.error("WhatsApp status webhook error:", error);
    if (res && !res.headersSent) {
      res.sendStatus(200);
    }
  }
};
