import crypto from 'crypto';
import mongoose from 'mongoose';
import { AutomationFlow, AutomationExecution, Contact, EcommerceOrder, EcommerceCatalog, Message, WhatsappPhoneNumber, Template, Tag, ContactTag, ChatAssignment, Chatbot, AIModel, FiveStarCheckoutSession } from '../models/index.js';
import unifiedWhatsAppService from '../services/whatsapp/unified-whatsapp.service.js';
import { getSheetsClient, getCalendarClient, handleGoogleApiError } from './google-api-helper.js';
import { PROVIDER_TYPES } from '../services/whatsapp/unified-whatsapp.service.js';
import appointmentService from '../services/appointment.service.js';
import fivestarMenuService from '../services/fivestar-menu.service.js';
import fivestarBotService from '../services/fivestar-bot.service.js';
import abhayaBotService from '../services/abhayavastra-bot.service.js';
import jathreBotService from '../services/jathre-bot.service.js';
import automationCache from './automation-cache.js';
import { callAIModel } from './ai-utils.js';
import { v4 as uuidv4 } from 'uuid';
import { normalizeStoredPhone } from './phone-normalization.js';


const FIVE_STAR_FLOW_NAME_CONST = 'Five Star WhatsApp Order Booking (No-AI)';
const ABHAYA_VASTRA_FLOW_NAME_CONST = 'Abhaya Vastra WhatsApp Order Booking (No-AI)';
const JATHRE_FLOW_NAME_CONST = 'Jathre Sahayaka – Visitor Assistance (Bilingual)';
const JATHRE_DEFAULT_PHONE_NUMBER_ID = process.env.JATHRE_PHONE_NUMBER_ID || '772106959316644';
const JATHRE_DEFAULT_PHONE_SUFFIX = String(process.env.JATHRE_PHONE_NUMBER || '917411001943').replace(/\D/g, '').slice(-10);
const PHONE_TARGET_CACHE = new Map();
const PHONE_TARGET_TTL_MS = 60 * 1000;

function resolveFiveStarJumpTarget(interactiveId, waitingNodeId = '', hasCartItems = false) {
  const id = String(interactiveId || '').trim();
  if (!id) return null;

  if ((id === 'mode_menu' || id === 'cart_add_more' || id === 'back_to_categories') &&
      !['wait_mode', 'wait_cart_action', 'wait_item'].includes(waitingNodeId)) {
    return { nodeId: 'custom_load_categories' };
  }
  if ((id === 'mode_recs' || id === 'cat_recs') &&
      !['wait_mode', 'wait_cat'].includes(waitingNodeId)) {
    return { nodeId: 'custom_load_recs' };
  }
  if (id === 'mode_track' && waitingNodeId !== 'wait_mode') {
    return { nodeId: 'api_track_order' };
  }
  if (id === 'cart_clear' && waitingNodeId !== 'wait_cart_action') {
    return { nodeId: 'custom_clear_cart' };
  }
  if (id === 'cart_checkout' && waitingNodeId !== 'wait_cart_action') {
    return { nodeId: hasCartItems ? 'msg_ask_order_type' : 'custom_load_categories' };
  }
  if (
    id.startsWith('cat_') &&
    id !== 'cat_page_next' &&
    id !== 'cat_page_prev' &&
    id !== 'cat_recs' &&
    waitingNodeId !== 'wait_cat'
  ) {
    return { nodeId: 'custom_load_items', categoryId: id };
  }
  return null;
}

class AutomationEngine {
  constructor() {
    this.runningExecutions = new Map();
    this.executionLogMap = new WeakMap();
    this.eventListeners = new Map();
    this.senderQueues = new Map();
    this.callAIModel = callAIModel;
    this.initializeEventListeners();
  }

  enqueueSenderWork(senderKey, taskFn) {
    const key = String(senderKey || 'default');
    const prev = this.senderQueues.get(key) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(taskFn)
      .finally(() => {
        if (this.senderQueues.get(key) === next) {
          this.senderQueues.delete(key);
        }
      });
    this.senderQueues.set(key, next);
    return next;
  }


  initializeEventListeners() {
    this.eventListeners.set('message_received', this.handleMessageReceived.bind(this));

    this.eventListeners.set('contact_joined', this.handleContactJoined.bind(this));
    this.eventListeners.set('status_update', this.handleStatusUpdate.bind(this));
    this.eventListeners.set('order_received', this.handleOrderReceived.bind(this));
    this.eventListeners.set('form_submitted', this.handleFormSubmitted.bind(this));

    console.log('Automation engine event listeners initialized:', Array.from(this.eventListeners.keys()));
  }

  async handleOrderReceived(eventData) {
    try {
      console.log("=====================handleOrderReceived called", eventData);
      const { userId } = eventData;

      let contact = null;
      try {
        if (eventData.contactId) {
          contact = await Contact.findOne({
            _id: eventData.contactId,
            created_by: userId,
            deleted_at: null
          }).lean();
        }
      } catch (contactErr) {
        console.warn('Failed to load contact for order_received:', contactErr.message);
      }

      const triggers = await automationCache.getUserActiveFlows(userId);
      console.log(`Found ${triggers.length} triggers for user ${userId}`);

      const cleanMsgTypeEarly = String(messageType || 'text').toLowerCase();
      const isIgnorableMsgTypeEarly = ['reaction', 'system', 'system_messages', 'unsupported', 'call'].includes(cleanMsgTypeEarly);
      const recipientDigitsEarly = String(recipientNumber || '').replace(/\D/g, '');
      const incomingMetaPhoneIdEarly = String(eventData.phoneNumberId || '').trim();
      const isJathreInteractiveId = String(eventData.interactive_id || '').startsWith('js:');
      const isConfiguredJathrePhone =
        incomingMetaPhoneIdEarly === JATHRE_DEFAULT_PHONE_NUMBER_ID ||
        (JATHRE_DEFAULT_PHONE_SUFFIX && recipientDigitsEarly.endsWith(JATHRE_DEFAULT_PHONE_SUFFIX));

      if (!isIgnorableMsgTypeEarly && (isConfiguredJathrePhone || isJathreInteractiveId)) {
        console.log(`[JathreSahayaka] Priority routing turn for ${recipientNumber || incomingMetaPhoneIdEarly} (interactive=${eventData.interactive_id || 'none'})`);
        await jathreBotService.handleTurn({
          event_type: 'message_received',
          message,
          interactive_id: eventData.interactive_id || null,
          messagePayload: {
            ...(normalizedMessagePayload || {}),
            ...(eventData.fileUrl ? { file_url: eventData.fileUrl } : {}),
            ...(eventData.rawMessage ? { messageContext: eventData.rawMessage } : {})
          },
          senderNumber,
          recipientNumber,
          userId,
          messageType,
          contactId: eventData.contactId || contact?._id?.toString() || null,
          contact,
          whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
          timestamp: new Date()
        });
        eventData._handledByConcierge = true;
        return;
      }

      const orderTriggers = triggers.filter(t => t.event_type === 'order_received');
      console.log(`Found ${orderTriggers.length} order received triggers`);

      for (const trigger of orderTriggers) {
        let flow = automationCache.getFlow(trigger.flow_id.toString());
        if (!flow) {
          flow = await AutomationFlow.findById(trigger.flow_id).populate('user_id').lean();
          if (flow) {
            automationCache.setFlow(trigger.flow_id.toString(), flow);
            console.log(`Loaded flow from DB and cached: ${trigger.flow_id}`);
          }
        }

        if (flow && flow.is_active && !flow.deleted_at) {
          const shouldExecute = this.checkOrderTriggerConditions(flow, eventData);
          console.log(`Should execute order flow: ${shouldExecute}`);
          if (shouldExecute) {
            await this.executeFlow(flow, {
              event_type: 'order_received',
              ...eventData,
              customer_name: eventData.customer_name || contact?.name || contact?.push_name || eventData.senderNumber,
              customer_phone: eventData.customer_phone || eventData.senderNumber,
              order_text: eventData.order_text ?? '',
              items: Array.isArray(eventData.items) ? eventData.items : [],
              contact,
              timestamp: new Date()
            });
          }
        }
      }
    } catch (error) {
      console.error('Error handling order received event:', error);
    }
  }

  checkOrderTriggerConditions(flow, eventData) {
    const triggers = flow.triggers.filter(t => t.event_type === 'order_received');

    const dataObject = {
      eventType: "orderReceived",
      order_id: eventData.order_id,
      wa_order_id: eventData.wa_order_id,
      wa_message_id: eventData.wa_message_id,
      total_price: eventData.total_price,
      currency: eventData.currency,
      items_count: eventData.items_count,
      items: eventData.items,
      customer_name: eventData.customer_name,
      customer_phone: eventData.customer_phone,
      order_text: eventData.order_text,
      senderNumber: eventData.senderNumber,
      recipientNumber: eventData.recipientNumber,
      contactId: eventData.contactId,
      userId: eventData.userId,
      whatsappPhoneNumberId: eventData.whatsappPhoneNumberId
    };

    for (const trigger of triggers) {
      const conditions = trigger.conditions || {};
      if (Object.keys(conditions).length === 0) {
        return true;
      }

      const result = this.evaluateCondition(conditions, dataObject);
      if (result) return true;
    }

    return false;
  }

  async handleFormSubmitted(eventData) {
    try {
      console.log('=====================handleFormSubmitted called', eventData);
      const { userId } = eventData;

      let contact = null;
      try {
        if (eventData.contactId) {
          contact = await Contact.findOne({
            _id: eventData.contactId,
            created_by: userId,
            deleted_at: null
          }).lean();
        } else if (eventData.senderNumber) {
          contact = await Contact.findOne({
            phone_number: eventData.senderNumber,
            created_by: userId,
            deleted_at: null
          }).lean();
        }
      } catch (contactErr) {
        console.warn('Failed to load contact for form_submitted:', contactErr.message);
      }

      const triggers = await automationCache.getUserActiveFlows(userId);
      const formTriggers = triggers.filter((t, i, arr) =>
        t.event_type === 'form_submitted' &&
        arr.findIndex(tt => String(tt.flow_id) === String(t.flow_id) && tt.event_type === 'form_submitted') === i
      );

      for (const trigger of formTriggers) {
        let flow = automationCache.getFlow(trigger.flow_id.toString());
        if (!flow) {
          flow = await AutomationFlow.findById(trigger.flow_id).populate('user_id').lean();
          if (flow) {
            automationCache.setFlow(trigger.flow_id.toString(), flow);
          }
        }

        if (flow && flow.is_active && !flow.deleted_at) {
          const shouldExecute = this.checkFormTriggerConditions(flow, eventData);
          if (shouldExecute) {
            await this.executeFlow(flow, {
              event_type: 'form_submitted',
              ...eventData,
              contact,
              timestamp: eventData.timestamp || new Date()
            });
          }
        }
      }
    } catch (error) {
      console.error('Error handling form_submitted event:', error);
    }
  }

  checkFormTriggerConditions(flow, eventData) {
    const triggers = (flow.triggers || []).filter(t => t.event_type === 'form_submitted');

    const dataObject = {
      eventType: 'formSubmitted',
      event_type: 'form_submitted',
      form_id: eventData.form_id,
      flow_id: eventData.flow_id,
      flow_token: eventData.flow_token,
      submission_id: eventData.submission_id,
      data: eventData.data,
      fields: eventData.fields,
      senderNumber: eventData.senderNumber,
      recipientNumber: eventData.recipientNumber,
      contactId: eventData.contactId,
      userId: eventData.userId,
      whatsappPhoneNumberId: eventData.whatsappPhoneNumberId
    };

    for (const trigger of triggers) {
      const conditions = trigger.conditions || {};
      if (Array.isArray(conditions)) {
        if (conditions.length === 0 || conditions.every(c => this.evaluateCondition(c, dataObject))) {
          return true;
        }
        continue;
      }

      if (Object.keys(conditions).length === 0) {
        return true;
      }

      if (!conditions.field && !conditions.operator) {
        const allMatch = Object.entries(conditions).every(([k, v]) => this.getNestedValue(dataObject, k) == v);
        if (allMatch) return true;
        continue;
      }

      if (this.evaluateCondition(conditions, dataObject)) {
        return true;
      }
    }

    return false;
  }


  async handleMessageReceived(eventData) {
    const { userId, senderNumber } = eventData || {};
    const phoneDigits = normalizeStoredPhone(senderNumber) || String(senderNumber || 'unknown');
    const queueKey = `${userId || 'anon'}:${phoneDigits}`;
    return this.enqueueSenderWork(queueKey, () => this._processMessageReceived(eventData));
  }

  async _processMessageReceived(eventData) {
    try {
      console.log("=====================handleMessageReceived called", eventData);
      const { message, senderNumber, recipientNumber, userId, messageType } = eventData;
      const normalizedMessagePayload = this.normalizeMessagePayload(message);

      let contact = null;
      try {
        if (eventData.contactId) {
          contact = await Contact.findOne({
            _id: eventData.contactId,
            $or: [{ user_id: userId }, { created_by: userId }],
            deleted_at: null
          }).lean();
        } else if (senderNumber) {
          const phoneDigits = normalizeStoredPhone(senderNumber);
          const phoneVariants = [
            ...new Set([
              senderNumber,
              phoneDigits,
              phoneDigits ? `+${phoneDigits}` : null
            ].filter(Boolean))
          ];
          contact = await Contact.findOne({
            phone_number: { $in: phoneVariants },
            $or: [{ user_id: userId }, { created_by: userId }],
            deleted_at: null
          }).lean();
        }
      } catch (contactErr) {
        console.warn('Failed to load contact for message_received:', contactErr.message);
      }

      const triggers = await automationCache.getUserActiveFlows(userId);
      console.log(`Found ${triggers.length} triggers for user ${userId}`);

      const cleanMsgTypeEarly = String(messageType || 'text').toLowerCase();
      const isIgnorableMsgTypeEarly = ['reaction', 'system', 'system_messages', 'unsupported', 'call'].includes(cleanMsgTypeEarly);
      const recipientDigitsEarly = String(recipientNumber || '').replace(/\D/g, '');
      const incomingMetaPhoneIdEarly = String(eventData.phoneNumberId || '').trim();
      const isJathreInteractiveId = String(eventData.interactive_id || '').startsWith('js:');
      const isConfiguredJathrePhone =
        incomingMetaPhoneIdEarly === JATHRE_DEFAULT_PHONE_NUMBER_ID ||
        (JATHRE_DEFAULT_PHONE_SUFFIX && recipientDigitsEarly.endsWith(JATHRE_DEFAULT_PHONE_SUFFIX));

      if (!isIgnorableMsgTypeEarly && (isConfiguredJathrePhone || isJathreInteractiveId)) {
        console.log(`[JathreSahayaka] Priority routing turn for ${recipientNumber || incomingMetaPhoneIdEarly} (interactive=${eventData.interactive_id || 'none'})`);
        await jathreBotService.handleTurn({
          event_type: 'message_received',
          message,
          interactive_id: eventData.interactive_id || null,
          messagePayload: {
            ...(normalizedMessagePayload || {}),
            ...(eventData.fileUrl ? { file_url: eventData.fileUrl } : {}),
            ...(eventData.rawMessage ? { messageContext: eventData.rawMessage } : {})
          },
          senderNumber,
          recipientNumber,
          userId,
          messageType,
          contactId: eventData.contactId || contact?._id?.toString() || null,
          contact,
          whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
          timestamp: new Date()
        });
        eventData._handledByConcierge = true;
        return;
      }


      const messageTriggers = triggers.filter((t, i, arr) => t.event_type === 'message_received' && arr.findIndex(tt => String(tt.flow_id) === String(t.flow_id) && tt.event_type === 'message_received') === i);
      console.log(`Found ${messageTriggers.length} message received triggers`);

      const phoneDigits = normalizeStoredPhone(senderNumber);
      const phoneVariants = [
        ...new Set([
          senderNumber,
          phoneDigits,
          phoneDigits ? '+' + phoneDigits : null
        ].filter(Boolean))
      ];

      const waitingOrConditions = [
        { contact_identifier: { $in: phoneVariants } },
        { 'input_data.senderNumber': { $in: phoneVariants } }
      ];

      const resolvedContactId = (contact?._id || eventData.contactId)?.toString?.();
      if (resolvedContactId) {
        waitingOrConditions.unshift(
          { 'input_data.contactId': resolvedContactId },
          { 'input_data.contact._id': resolvedContactId }
        );
      }

      const waitingQuery = {
        user_id: userId,
        status: 'waiting',
        $or: waitingOrConditions
      };
      const waitingExecution = await AutomationExecution.findOne(waitingQuery).sort({ updated_at: -1 });

      const waitingPhoneId = waitingExecution?.input_data?.whatsappPhoneNumberId?.toString?.();
      const incomingPhoneId = eventData.whatsappPhoneNumberId?.toString?.();
      const isDifferentPhoneWaiting = Boolean(waitingExecution && waitingPhoneId && incomingPhoneId && waitingPhoneId !== incomingPhoneId);

      if (waitingExecution && !isDifferentPhoneWaiting) {
        console.log(`Found waiting execution ${waitingExecution._id} for ${senderNumber}. Checking timeout & resuming...`);
        const waitFlowId = waitingExecution.flow_id?.toString?.();
        let flow = waitFlowId ? automationCache.getFlow(waitFlowId) : null;
        if (!flow || (waitFlowId && String(flow._id) !== waitFlowId)) {
          flow = await AutomationFlow.findById(waitingExecution.flow_id).populate('user_id').lean();
          if (flow && waitFlowId) {
            automationCache.setFlow(waitFlowId, flow);
          }
        }
        if (!flow) {
          await AutomationExecution.findByIdAndUpdate(waitingExecution._id, {
            status: 'failed',
            waiting_for_node_id: null,
            next_node_id: null,
            contact_identifier: null,
            completed_at: new Date(),
            error: 'Associated flow not found'
          });
        } else if (await this.isWaitingExecutionExpired(flow, waitingExecution)) {
          console.log(`Waiting execution ${waitingExecution._id} timed out; allowing fresh trigger matching.`);
        } else {
          const normalizedCmd = typeof message === 'string' ? message.trim().toLowerCase() : '';
          const waitingNode = (flow.nodes || []).find((n) => n.id === waitingExecution.waiting_for_node_id);
          const waitingVar = waitingNode?.parameters?.variable_name || '';
          const isFiveStarFlow = flow.name === FIVE_STAR_FLOW_NAME_CONST;
          const alwaysResetCmds = new Set(['menu', 'restart', 'start', 'reset', 'stop', 'cancel']);
          const nonNameResetCmds = new Set(['hi', 'hello', 'hlo', 'hii', 'hey']);

          if (
            alwaysResetCmds.has(normalizedCmd) ||
            (isFiveStarFlow && waitingVar !== 'customer_name' && nonNameResetCmds.has(normalizedCmd))
          ) {
            console.log(`[Automation] Reset keyword "${normalizedCmd}" received while waiting at ${waitingExecution.waiting_for_node_id}; allowing fresh triggers.`);
            await AutomationExecution.findByIdAndUpdate(waitingExecution._id, {
              status: 'cancelled',
              waiting_for_node_id: null,
              next_node_id: null,
              contact_identifier: null,
              completed_at: new Date(),
              error: `Restarted by user keyword: ${normalizedCmd}`
            });
          } else {
            let executionToResume = waitingExecution;
            if (isFiveStarFlow && eventData.interactive_id) {
              const hasCartItems = Array.isArray(waitingExecution.input_data?.cart_items) &&
                waitingExecution.input_data.cart_items.length > 0;
              const jump = resolveFiveStarJumpTarget(
                eventData.interactive_id,
                waitingExecution.waiting_for_node_id,
                hasCartItems
              );
              if (jump?.nodeId && (flow.nodes || []).some((n) => n.id === jump.nodeId)) {
                console.log(`[FiveStar] Out-of-order interactive button ${eventData.interactive_id} at ${waitingExecution.waiting_for_node_id}; jumping to ${jump.nodeId}.`);
                executionToResume = {
                  ...waitingExecution,
                  next_node_id: jump.nodeId,
                  input_data: {
                    ...(waitingExecution.input_data || {}),
                    ...(jump.categoryId ? { selected_category_id: jump.categoryId } : {})
                  }
                };
              }
            }
            return await this.resumeExecution(flow, executionToResume, eventData, normalizedMessagePayload);
          }
        }
      }

      for (const trigger of messageTriggers) {
        console.log(`Processing trigger:`, trigger);
        let flow = automationCache.getFlow(trigger.flow_id.toString());
        if (!flow) {
          flow = await AutomationFlow.findById(trigger.flow_id).populate('user_id').lean();
          if (flow) {
            automationCache.setFlow(trigger.flow_id.toString(), flow);
            console.log(`Loaded flow from DB and cached: ${trigger.flow_id}`);
          }
        }

        if (flow && flow.is_active && !flow.deleted_at) {
          console.log(`Checking conditions for flow:`, flow.name);
          const isSingleTurnConcierge =
            flow.name === FIVE_STAR_FLOW_NAME_CONST &&
            Array.isArray(flow.nodes) &&
            flow.nodes.some((n) => n?.parameters?.custom_logic === 'fivestar_bot_turn');

          if (isSingleTurnConcierge) {
            const phoneOnlyTriggers = (flow.triggers || []).filter(t => t.event_type === 'message_received').map(t => ({
              ...t,
              conditions: Array.isArray(t.conditions)
                ? t.conditions.filter(c => c.field === 'whatsappPhoneNumberId')
                : t.conditions
            }));
            const phoneMatched = this.checkMessageTriggerConditions(
              { ...flow, triggers: phoneOnlyTriggers },
              message,
              senderNumber,
              recipientNumber,
              messageType,
              null,
              eventData,
              normalizedMessagePayload
            );
            if (!phoneMatched) {
              console.log(`Flow conditions not met for: ${flow.name}`);
              continue;
            }

            const shouldExecute = this.checkMessageTriggerConditions(flow, message, senderNumber, recipientNumber, messageType, null, eventData, normalizedMessagePayload);
            const isFsButton = String(eventData.interactive_id || '').startsWith('fs:');
            const normalizedLowerMsg = String(message || '').trim().toLowerCase();
            const isTrackCmd = ['track', 'track order', 'my order', 'status', 'order status'].includes(normalizedLowerMsg);
            const hasActiveStep = !shouldExecute && !isFsButton && !isTrackCmd
              ? await fivestarBotService.hasPendingInputStep(userId, eventData.whatsappPhoneNumberId, senderNumber)
              : false;

            if (shouldExecute || isFsButton || isTrackCmd || hasActiveStep) {
              console.log(`Executing Five Star Concierge turn for: ${message || eventData.interactive_id}`);
              await fivestarBotService.handleTurn({
                event_type: 'message_received',
                message,
                interactive_id: eventData.interactive_id || null,
                messagePayload: normalizedMessagePayload,
                senderNumber,
                recipientNumber,
                userId,
                messageType,
                contactId: eventData.contactId || contact?._id?.toString() || null,
                contact,
                whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
                timestamp: new Date()
              });
              break;
            }
            console.log(`Flow conditions not met for: ${flow.name}`);
            continue;
          }

          const isAbhayaConcierge =
            flow.name === ABHAYA_VASTRA_FLOW_NAME_CONST &&
            Array.isArray(flow.nodes) &&
            flow.nodes.some((n) => n?.parameters?.custom_logic === 'abhayavastra_bot_turn');

          if (isAbhayaConcierge) {
            const phoneOnlyTriggers = (flow.triggers || []).filter(t => t.event_type === 'message_received').map(t => ({
              ...t,
              conditions: Array.isArray(t.conditions)
                ? t.conditions.filter(c => c.field === 'whatsappPhoneNumberId')
                : t.conditions
            }));
            const triggerPhoneMatched = this.checkMessageTriggerConditions(
              { ...flow, triggers: phoneOnlyTriggers },
              message,
              senderNumber,
              recipientNumber,
              messageType,
              null,
              eventData,
              normalizedMessagePayload
            );
            const recipientDigits = String(recipientNumber || '').replace(/\D/g, '');
            const incomingMetaPhoneId = String(eventData.phoneNumberId || '').trim();
            const phoneMatched =
              triggerPhoneMatched ||
              incomingMetaPhoneId === '1278474762008845' ||
              recipientDigits.endsWith('8217013567');

            if (!phoneMatched) {
              console.log(`Flow conditions not met for: ${flow.name}`);
              continue;
            }

            const shouldExecute = this.checkMessageTriggerConditions(flow, message, senderNumber, recipientNumber, messageType, null, eventData, normalizedMessagePayload);
            const isAvButton = String(eventData.interactive_id || '').startsWith('av:');
            const normalizedLowerMsg = String(message || '').trim().toLowerCase();
            const isAvShortcut =
              [
                'browse', 'categories', 'category', 'collection', 'collections',
                'bestsellers', 'bestseller', 'best sellers', 'specials',
                'new', 'new arrivals', 'latest', 'deals', 'offers', 'under 599', 'budget',
                'track', 'track order', 'my order', 'status', 'order status', 'cancel'
              ].includes(normalizedLowerMsg) ||
              /^track\s+[a-z0-9-]+$/i.test(normalizedLowerMsg) ||
              /^(avw|ord)-[a-z0-9]{4,}$/i.test(normalizedLowerMsg);
            const hasActiveStep = !shouldExecute && !isAvButton && !isAvShortcut
              ? await abhayaBotService.hasPendingInputStep(userId, eventData.whatsappPhoneNumberId, senderNumber)
              : false;
            const cleanMsgType = String(messageType || 'text').toLowerCase();
            const isIgnorableMsgType = ['reaction', 'system', 'system_messages', 'unsupported', 'call'].includes(cleanMsgType);
            const hasInboundPayload = Boolean(
              eventData.interactive_id ||
              (typeof message === 'string' && message.trim().length > 0) ||
              (message && typeof message === 'object')
            );
            const isValidInboundMessage = hasInboundPayload && !isIgnorableMsgType;

            if (shouldExecute || isAvButton || isAvShortcut || hasActiveStep || isValidInboundMessage) {
              console.log(`Executing Abhaya Vastra Concierge turn for: ${message || eventData.interactive_id}`);
              await abhayaBotService.handleTurn({
                event_type: 'message_received',
                message,
                interactive_id: eventData.interactive_id || null,
                messagePayload: normalizedMessagePayload,
                senderNumber,
                recipientNumber,
                userId,
                messageType,
                contactId: eventData.contactId || contact?._id?.toString() || null,
                contact,
                whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
                timestamp: new Date()
              });
              break;
            }
            console.log(`Flow conditions not met for: ${flow.name}`);
            continue;
          }

          const isJathreConcierge =
            flow.name === JATHRE_FLOW_NAME_CONST ||
            (Array.isArray(flow.nodes) &&
              flow.nodes.some((n) => n?.parameters?.custom_logic === 'jathre_bot_turn'));

          if (isJathreConcierge) {
            const phoneOnlyTriggers = (flow.triggers || []).filter(t => t.event_type === 'message_received').map(t => ({
              ...t,
              conditions: Array.isArray(t.conditions)
                ? t.conditions.filter(c => c.field === 'whatsappPhoneNumberId')
                : t.conditions
            }));
            const triggerPhoneMatched = this.checkMessageTriggerConditions(
              { ...flow, triggers: phoneOnlyTriggers },
              message,
              senderNumber,
              recipientNumber,
              messageType,
              null,
              eventData,
              normalizedMessagePayload
            );
            const recipientDigits = String(recipientNumber || '').replace(/\D/g, '');
            const incomingMetaPhoneId = String(eventData.phoneNumberId || '').trim();
            const phoneMatched =
              triggerPhoneMatched ||
              incomingMetaPhoneId === JATHRE_DEFAULT_PHONE_NUMBER_ID ||
              (JATHRE_DEFAULT_PHONE_SUFFIX && recipientDigits.endsWith(JATHRE_DEFAULT_PHONE_SUFFIX));

            if (!phoneMatched) {
              console.log(`Flow conditions not met for: ${flow.name}`);
              continue;
            }

            const cleanMsgType = String(messageType || 'text').toLowerCase();
            const isIgnorableMsgType = ['reaction', 'system', 'system_messages', 'unsupported', 'call'].includes(cleanMsgType);
            if (!isIgnorableMsgType) {
              console.log(`Executing Jathre Sahayaka Concierge turn for: ${message || eventData.interactive_id || cleanMsgType}`);
              await jathreBotService.handleTurn({
                event_type: 'message_received',
                message,
                interactive_id: eventData.interactive_id || null,
                messagePayload: {
                  ...(normalizedMessagePayload || {}),
                  ...(eventData.fileUrl ? { file_url: eventData.fileUrl } : {}),
                  ...(eventData.rawMessage ? { messageContext: eventData.rawMessage } : {})
                },
                senderNumber,
                recipientNumber,
                userId,
                messageType,
                contactId: eventData.contactId || contact?._id?.toString() || null,
                contact,
                whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
                timestamp: new Date()
              });
              eventData._handledByConcierge = true;
              break;
            }
            continue;
          }

          const shouldExecute = this.checkMessageTriggerConditions(flow, message, senderNumber, recipientNumber, messageType, null, eventData, normalizedMessagePayload);
          console.log(`Should execute flow: ${shouldExecute}`);
          let jumpStart = null;
          if (!shouldExecute && flow.name === FIVE_STAR_FLOW_NAME_CONST && eventData.interactive_id) {
            const phoneOnlyTriggers = (flow.triggers || []).filter(t => t.event_type === 'message_received').map(t => ({
              ...t,
              conditions: Array.isArray(t.conditions)
                ? t.conditions.filter(c => c.field === 'whatsappPhoneNumberId')
                : t.conditions
            }));
            const phoneMatched = this.checkMessageTriggerConditions(
              { ...flow, triggers: phoneOnlyTriggers },
              message,
              senderNumber,
              recipientNumber,
              messageType,
              null,
              eventData,
              normalizedMessagePayload
            );
            if (phoneMatched) {
              jumpStart = resolveFiveStarJumpTarget(eventData.interactive_id, '', false);
            }
          }

          if (shouldExecute || (jumpStart && (flow.nodes || []).some(n => n.id === jumpStart.nodeId))) {
            console.log(`Executing flow: ${flow.name} for message: ${message}`);
            await this.executeFlow(flow, {
              event_type: 'message_received',
              eventType: 'message_received',
              message,
              messagePayload: normalizedMessagePayload,
              senderNumber,
              recipientNumber,
              userId,
              messageType,
              message_type: messageType,
              interactive_id: eventData.interactive_id || null,
              contactId: eventData.contactId || contact?._id?.toString() || null,
              contact,
              whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
              ...(jumpStart ? {
                __jumpNodeId: jumpStart.nodeId,
                ...(jumpStart.categoryId ? { selected_category_id: jumpStart.categoryId } : {})
              } : {}),
              timestamp: new Date()
            });
            break;
          } else {
            console.log(`Flow conditions not met for: ${flow.name}`);
          }
        } else {
          console.log(`Flow not active or deleted:`, flow?.name);
        }
      }

      // Direct fallback routing for configured Jathre Sahayaka phone (+917411001943 / 772106959316644)
      // even before AutomationFlow is manually seeded.
      if (!eventData._handledByConcierge) {
        const recipientDigits = String(recipientNumber || '').replace(/\D/g, '');
        const incomingMetaPhoneId = String(eventData.phoneNumberId || '').trim();
        const isConfiguredJathreNumber =
          incomingMetaPhoneId === JATHRE_DEFAULT_PHONE_NUMBER_ID ||
          (JATHRE_DEFAULT_PHONE_SUFFIX && recipientDigits.endsWith(JATHRE_DEFAULT_PHONE_SUFFIX));
        const cleanMsgType = String(messageType || 'text').toLowerCase();
        const isIgnorableMsgType = ['reaction', 'system', 'system_messages', 'unsupported', 'call'].includes(cleanMsgType);

        if (isConfiguredJathreNumber && !isIgnorableMsgType) {
          console.log(`[JathreSahayaka] Direct routing turn for ${recipientNumber || incomingMetaPhoneId}`);
          await jathreBotService.handleTurn({
            event_type: 'message_received',
            message,
            interactive_id: eventData.interactive_id || null,
            messagePayload: {
              ...(normalizedMessagePayload || {}),
              ...(eventData.fileUrl ? { file_url: eventData.fileUrl } : {}),
              ...(eventData.rawMessage ? { messageContext: eventData.rawMessage } : {})
            },
            senderNumber,
            recipientNumber,
            userId,
            messageType,
            contactId: eventData.contactId || contact?._id?.toString() || null,
            contact,
            whatsappPhoneNumberId: eventData.whatsappPhoneNumberId,
            timestamp: new Date()
          });
          eventData._handledByConcierge = true;
        }
      }
    } catch (error) {
      console.error('Error handling message received event:', error);
    }
  }


  checkMessageTriggerConditions(flow, message, senderNumber, recipientNumber, messageType, messageId, eventData = null, messagePayload = null) {
    console.log(`Checking conditions for flow: ${flow.name}`, { message, senderNumber, recipientNumber, messageType });
    const triggers = flow.triggers.filter(t => t.event_type === 'message_received');
    console.log(`Found ${triggers.length} message received triggers in flow`);

    const dataObject = {
      message: message || messageId,
      messagePayload: messagePayload || this.normalizeMessagePayload(message || messageId),
      senderNumber,
      recipientNumber,
      messageType,
      eventType: "messageReceived"
    };

    if (eventData && eventData.whatsappPhoneNumberId) {
      dataObject.whatsappPhoneNumberId = eventData.whatsappPhoneNumberId;
    }

    for (const trigger of triggers) {
      const conditions = trigger.conditions || {};
      console.log(`Checking conditions:`, conditions);

      if (Array.isArray(conditions)) {
        if (conditions.length === 0 || conditions.every(c => this.evaluateCondition(c, dataObject))) {
          return true;
        }
        continue;
      }

      if (Object.keys(conditions).length === 0) {
        console.log('No conditions specified, triggering flow for all messages');
        return true;
      }

      const result = this.evaluateCondition(conditions, dataObject);

      console.log(`Condition evaluation result: ${result}`);
      if (result) {
        console.log(`All conditions met for flow: ${flow.name}`);
        return true;
      }
    }

    console.log(`No matching triggers found for flow: ${flow.name}`);
    return false;
  }


  async handleContactJoined(eventData) {
    console.log('Contact joined event:', eventData);
  }


  async handleStatusUpdate(eventData) {
    console.log('Status update event:', eventData);
  }


  async executeFlow(flow, inputData) {
    const executionId = uuidv4();
    try {
      const execution = await AutomationExecution.create({
        flow_id: flow._id,
        user_id: flow.user_id._id || flow.user_id,
        status: 'running',
        input_data: inputData
      });

      this.runningExecutions.set(executionId, execution._id);

      const result = await this.processWorkflow(flow, execution, inputData);

      if (result.status === 'waiting') {
        this.runningExecutions.delete(executionId);
        return result;
      }

      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: result.success ? 'success' : 'failed',
        output_data: result.output,
        execution_time: result.executionTime,
        completed_at: new Date(),
        execution_log: result.executionLog
      });

      await this.updateFlowStatistics(flow._id, result.success);

      this.runningExecutions.delete(executionId);
      return result;
    } catch (error) {
      console.error('Error executing automation flow:', error);

      if (executionId) {
        await AutomationExecution.findByIdAndUpdate(
          this.runningExecutions.get(executionId),
          {
            status: 'failed',
            error: error.message,
            completed_at: new Date()
          }
        );
        this.runningExecutions.delete(executionId);
      }

      throw error;
    }
  }


  async processWorkflow(flow, execution, inputData) {
    const startTime = Date.now();
    const executionLog = [];
    const executionId = execution?._id || null;
    if (executionId) {
      this.executionLogMap.set(executionLog, executionId);
    }
    let currentData = { ...inputData };

    let jumpNode = null;
    if (inputData.__jumpNodeId) {
      delete currentData.__jumpNodeId;
      jumpNode = (flow.nodes || []).find((n) => n.id === inputData.__jumpNodeId) || null;
      if (jumpNode && flow.name === FIVE_STAR_FLOW_NAME_CONST && jumpNode.id !== 'api_track_order') {
        const storeRes = await this.executeCustomNode({ parameters: { custom_logic: 'fivestar_check_store' } }, currentData);
        if (storeRes?.output) {
          currentData = { ...currentData, ...storeRes.output };
        }
        if (currentData.is_store_open === false) {
          jumpNode = (flow.nodes || []).find((n) => n.id === 'msg_store_closed') || jumpNode;
        }
      }
    }

    const startNodes = jumpNode ? [jumpNode] : this.getStartNodes(flow);
    for (const node of startNodes) {

        const nodeResult = await this.executeNode(node, flow, currentData, executionLog, executionId);
        if (nodeResult.status === 'waiting') {
          return { success: true, status: 'waiting', output: currentData, executionLog };
        }
        if (nodeResult.success) {
          currentData = {
            ...currentData,
            ...nodeResult.output,
            userId: currentData.userId || inputData.userId || inputData.user_id
          };

          const workflowResult = await this.processConnectedNodes(flow, node, currentData, executionLog, inputData, executionId);
          if (workflowResult && workflowResult.status === 'waiting') {
            return workflowResult;
          }
        }
      }

    const executionTime = Date.now() - startTime;

    return {
      success: true,
      output: currentData,
      executionTime,
      executionLog
    };
  }


  getStartNodes(flow) {
    const connectedTargets = new Set();
    flow.connections.forEach(conn => {
      connectedTargets.add(conn.target);
    });

    return flow.nodes.filter(node => !connectedTargets.has(node.id) && node.type === 'trigger');
  }


  async processConnectedNodes(flow, currentNode, currentData, executionLog, originalInputData = {}, executionId = null) {
    const nextHandle = currentData.__nextHandle || null;
    if (nextHandle) {
      delete currentData.__nextHandle;
    }

    const connectedNodes = this.getConnectedNodes(flow, currentNode.id, nextHandle);

    for (const node of connectedNodes) {
      const nodeResult = await this.executeNode(node, flow, currentData, executionLog, executionId);
      if (nodeResult.status === 'waiting') {
        return { success: true, status: 'waiting', output: currentData, executionLog };
      }
      if (nodeResult.success || node.parameters?.continue_on_error) {
        const updatedData = {
          ...currentData,
          ...(nodeResult.success ? nodeResult.output : {}),
          userId: currentData.userId || originalInputData.userId || originalInputData.user_id
        };

        const result = await this.processConnectedNodes(flow, node, updatedData, executionLog, originalInputData, executionId);
        if (result && result.status === 'waiting') {
          return result;
        }
      } else if (node.type === 'api' || node.type === 'webhook') {
        const conditionChildren = this.getConnectedNodes(flow, node.id).filter(n => n.type === 'condition');
        if (conditionChildren.length > 0) {
          const updatedData = {
            ...currentData,
            ...nodeResult.output,
            userId: currentData.userId || originalInputData.userId || originalInputData.user_id
          };
          for (const condNode of conditionChildren) {
            const condResult = await this.executeNode(condNode, flow, updatedData, executionLog, executionId);
            if (condResult.status === 'waiting') {
              return { success: true, status: 'waiting', output: updatedData, executionLog };
            }
            if (condResult.success) {
              const branchData = {
                ...updatedData,
                ...condResult.output,
                userId: updatedData.userId || originalInputData.userId || originalInputData.user_id
              };
              const branchResult = await this.processConnectedNodes(flow, condNode, branchData, executionLog, originalInputData, executionId);
              if (branchResult && branchResult.status === 'waiting') {
                return branchResult;
              }
            }
          }
        }
      }
    }
  }


  getConnectedNodes(flow, nodeId, sourceHandle = null) {
    const connections = flow.connections.filter(conn => {
      if (conn.source !== nodeId) return false;
      if (sourceHandle && conn.sourceHandle) {
        return conn.sourceHandle === sourceHandle;
      }
      return !sourceHandle;
    });

    const connectedIds = connections.map(conn => conn.target);

    return flow.nodes.filter(node => connectedIds.includes(node.id));
  }


  async executeNode(node, flow, inputData, executionLog, executionId = null) {
    const startTime = Date.now();
    let result = { success: false, output: {} };

    try {
      const nodeLog = {
        node_id: node.id,
        node_type: node.type,
        status: 'running',
        start_time: new Date(),
        input: inputData
      };

      switch (node.type) {
        case 'trigger':
          result = await this.executeTriggerNode(node, inputData);
          break;
        case 'condition':
          result = await this.executeConditionNode(node, inputData);
          break;
        case 'action':
          result = await this.executeActionNode(node, inputData);
          break;
        case 'delay':
          result = await this.executeDelayNode(node, inputData);
          break;
        case 'filter':
          result = await this.executeFilterNode(node, inputData);
          break;
        case 'transform':
          result = await this.executeTransformNode(node, inputData);
          break;
        case 'webhook':
          result = await this.executeWebhookNode(node, inputData);
          break;
        case 'ai_response':
          result = await this.executeAIResponseNode(node, inputData);
          break;
        case 'send_message':
          result = await this.executeSendMessageNode(node, inputData);
          break;
        case 'send_template':
          result = await this.executeSendTemplateNode(node, inputData);
          break;
        case 'send_catalog':
          result = await this.executeSendCatalogNode(node, inputData);
          break;
        case 'send_flow':
          result = await this.executeSendFlowNode(node, inputData);
          break;
        case 'add_tag':
          result = await this.executeAddTagNode(node, inputData);
          break;
        case 'notify_agent':
          result = await this.executeNotifyAgentNode(node, inputData);
          break;
        case 'cta_button':
          result = await this.executeSendCtaNode(node, inputData);
          break;
        case 'assign_chatbot':
          result = await this.executeAssignChatbotNode(node, inputData);
          break;
        case 'save_to_google_sheet':
          result = await this.executeSaveToGoogleSheetNode(node, inputData);
          break;
        case 'create_calendar_event':
          result = await this.executeCreateCalendarEventNode(node, inputData);
          break;
        case 'update_contact':
          result = await this.executeUpdateContactNode(node, inputData);
          break;
        case 'appointment_flow':
          result = await this.executeAppointmentFlowNode(node, flow, inputData, executionLog);
          break;
        case 'wait_for_reply':
          result = await this.executeWaitForReplyNode(node, flow, inputData, executionLog, executionId);
          break;
      case 'response_saver':
        result = await this.executeResponseSaverNode(node, inputData);
        break;
      case 'api':
        result = await this.executeApiNode(node, inputData);
        break;
        case 'custom':
          result = await this.executeCustomNode(node, inputData);
          break;
        default:
          throw new Error(`Unknown node type: ${node.type}`);
      }

      nodeLog.status = result.success ? 'success' : 'failed';
      nodeLog.output = result.output;
      nodeLog.end_time = new Date();
      nodeLog.error = result.error || null;

      executionLog.push(nodeLog);

      return result;
    } catch (error) {
      const nodeLog = {
        node_id: node.id,
        node_type: node.type,
        status: 'failed',
        start_time: new Date(),
        end_time: new Date(),
        input: inputData,
        output: {},
        error: error.message
      };
      executionLog.push(nodeLog);

      return { success: false, output: {}, error: error.message };
    }
  }


  async executeTriggerNode(node, inputData) {
    return { success: true, output: inputData };
  }


  async executeConditionNode(node, inputData) {
    const { condition, conditions, no_match_handle } = node.parameters || {};

    if (Array.isArray(conditions) && conditions.length > 0) {
      try {
        let matchedHandle = null;
        let matchedConditionId = null;

        for (const cond of conditions) {
          const { id, field, operator, value, sourceHandle } = cond;
          const condObj = { field, operator, value };
          const result = this.evaluateCondition(condObj, inputData);
          if (result) {
            matchedHandle = sourceHandle || id || null;
            matchedConditionId = id || null;
            break;
          }
        }

        if (!matchedHandle) {
          // no match, fallback handle if configured
        }

        const output = {
          ...inputData,
          conditionMatched: !!matchedHandle,
          matchedConditionId
        };

        if (matchedHandle) {
          output.__nextHandle = matchedHandle;
        } else if (no_match_handle) {
          output.__nextHandle = no_match_handle;
        }

        return { success: true, output };
      } catch (error) {
        return { success: false, output: {}, error: error.message };
      }
    }


    if (!condition) {
      return { success: true, output: inputData };
    }

    try {
      const result = this.evaluateCondition(condition, inputData);
      return { success: result, output: { ...inputData, conditionResult: result } };
    } catch (error) {
      return { success: false, output: {}, error: error.message };
    }
  }


  evaluateCondition(condition, data) {
    let { field, operator, value } = condition;

    if (!field && (operator || value !== undefined)) {
      field = 'message';
    }

    if (!field || !operator || value === undefined) {
      return false;
    }

    if ((field === 'event_type' || field === 'eventType') && operator === 'equals' && value === 'message_received') {
      const evt = data.event_type || data.eventType;
      if (evt == value) return true;
    }

    const fieldValue = this.getNestedValue(data, field);

    const strField = String(fieldValue ?? '').toLowerCase();
    const strValue = String(value ?? '').toLowerCase();

    switch (operator) {
      case 'equals':
        return fieldValue == value;
      case 'not_equals':
        return fieldValue != value;
      case 'contains':
        return strField.includes(strValue);
      case 'not_contains':
        return !strField.includes(strValue);
      case 'starts_with':
        return strField.startsWith(strValue);
      case 'ends_with':
        return strField.endsWith(strValue);
      case 'greater_than':
        return Number(fieldValue) > Number(value);
      case 'less_than':
        return Number(fieldValue) < Number(value);
      case 'greater_than_or_equal':
        return Number(fieldValue) >= Number(value);
      case 'less_than_or_equal':
        return Number(fieldValue) <= Number(value);
      case 'is_empty':
        return !fieldValue || fieldValue === '';
      case 'is_not_empty':
        return !!fieldValue && fieldValue !== '';
      case 'contains_any': {
        const valList = Array.isArray(value)
          ? value.map(v => String(v ?? '').trim()).filter(Boolean)
          : typeof value === 'string'
            ? value.split(',').map(v => v.trim()).filter(Boolean)
            : [String(value ?? '').trim()].filter(Boolean);

        if (valList.length === 0) return false;
        return valList.some(v => strField.includes(v.toLowerCase()));
      }
      case 'equals_any': {
        const valList = Array.isArray(value)
          ? value.map(v => String(v ?? '').trim()).filter(Boolean)
          : typeof value === 'string'
            ? value.split(',').map(v => v.trim()).filter(Boolean)
            : [String(value ?? '').trim()].filter(Boolean);

        if (valList.length === 0) return false;
        const trimmedFieldLower = strField.trim();
        return valList.some(v => trimmedFieldLower === v.toLowerCase());
      }
      default:
        return true;
    }
  }


  getNestedValue(obj, path) {
    if (!obj || !path) return undefined;

    const directValue = path.split('.').reduce((current, key) => current?.[key], obj);
    if (directValue !== undefined) {
      return directValue;
    }

    if (path === 'contact_name') {
      return obj.contact?.name || obj.senderNumber || 'Customer';
    }
    if (path === 'phone_number' || path === 'sender_number') {
      return obj.senderNumber || obj.contact?.phone_number;
    }

    if (typeof obj.message === 'string' && path.startsWith('message.')) {
      const messageSubPath = path.slice('message.'.length);
      if (
        messageSubPath === 'messageContext.text.body' ||
        messageSubPath === 'text.body' ||
        messageSubPath === 'body'
      ) {
        return obj.message;
      }
    }

    if (obj.messagePayload) {
      const payloadValue = path.split('.').reduce((current, key) => current?.[key], { ...obj, message: obj.messagePayload });
      if (payloadValue !== undefined) {
        return payloadValue;
      }
    }

    if (obj.contact && obj.contact.custom_fields) {
      if (obj.contact.custom_fields[path] !== undefined) {
        return obj.contact.custom_fields[path];
      }

      const customValue = path.split('.').reduce((current, key) => current?.[key], obj.contact.custom_fields);
      if (customValue !== undefined) {
        return customValue;
      }
    }

    return undefined;
  }


  normalizeMessagePayload(message) {
    if (message && typeof message === 'object') {
      return message;
    }

    const textBody = message == null ? '' : String(message);
    return {
      messageContext: {
        text: {
          body: textBody
        }
      }
    };
  }


  async executeActionNode(node, inputData) {
    const { action_type, parameters } = node.parameters || {};

    switch (action_type) {
      case 'log':
        console.log('Automation log:', parameters?.message || 'Action executed', inputData);
        break;
      case 'set_variable':
        const { variable_name, variable_value } = parameters || {};
        if (variable_name) {
          inputData[variable_name] = variable_value;
        }
        break;
      default:
        break;
    }

    return { success: true, output: inputData };
  }


  async executeDelayNode(node, inputData) {
    const { delay_ms } = node.parameters || { delay_ms: 1000 };

    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({ success: true, output: inputData });
      }, delay_ms);
    });
  }


  async executeFilterNode(node, inputData) {
    const { filter_condition } = node.parameters || {};

    if (!filter_condition) {
      return { success: true, output: inputData };
    }

    const shouldPass = this.evaluateCondition(filter_condition, inputData);
    return { success: shouldPass, output: shouldPass ? inputData : {} };
  }


  async executeTransformNode(node, inputData) {
    const { transform_type, mapping } = node.parameters || {};

    let output = { ...inputData };

    if (transform_type === 'field_mapping' && mapping) {
      for (const [targetField, sourceField] of Object.entries(mapping)) {
        output[targetField] = this.getNestedValue(inputData, sourceField);
      }
    }

    return { success: true, output };
  }


  resolveTemplateValue(value, data) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const exactTriple = trimmed.match(/^\{\{\{([^{}]+)\}\}\}$/);
      const exactDouble = trimmed.match(/^\{\{([^{}]+)\}\}$/);
      const rawExpr = exactTriple ? exactTriple[1].trim() : (exactDouble ? exactDouble[1].trim() : null);

      if (rawExpr) {
        const path = rawExpr.startsWith('json ') ? rawExpr.slice(5).trim() : rawExpr;
        const resolved = this.getNestedValue(data, path);
        if (resolved !== undefined) {
          return resolved;
        }
        return value;
      }

      return this.processTemplateString(value, data);
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.resolveTemplateValue(item, data));
    }

    if (value && typeof value === 'object') {
      const resolvedObj = {};
      for (const [k, v] of Object.entries(value)) {
        resolvedObj[k] = this.resolveTemplateValue(v, data);
      }
      return resolvedObj;
    }

    return value;
  }

  resolveRequestBody(body, data) {
    if (body === undefined || body === null) {
      return null;
    }

    if (typeof body === 'string') {
      const trimmed = body.trim();
      if (!trimmed) return null;
      try {
        const parsed = JSON.parse(body);
        return JSON.stringify(this.resolveTemplateValue(parsed, data));
      } catch {
        return this.processTemplateString(body, data);
      }
    }

    return JSON.stringify(this.resolveTemplateValue(body, data));
  }

  async attachWhatsappTarget(messageParams, inputData) {
    if (inputData.contactId && !messageParams.contactId) {
      messageParams.contactId = inputData.contactId;
    }
    if (inputData.whatsappPhoneNumberId) {
      const cacheKey = String(inputData.whatsappPhoneNumberId);
      const cached = PHONE_TARGET_CACHE.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        messageParams.whatsappPhoneNumber = cached.doc;
        return;
      }

      const whatsappPhoneNumber = await WhatsappPhoneNumber.findById(inputData.whatsappPhoneNumberId)
        .populate('waba_id')
        .lean();

      if (whatsappPhoneNumber && whatsappPhoneNumber.waba_id) {
        PHONE_TARGET_CACHE.set(cacheKey, {
          doc: whatsappPhoneNumber,
          expiresAt: Date.now() + PHONE_TARGET_TTL_MS
        });
        messageParams.whatsappPhoneNumber = whatsappPhoneNumber;
        messageParams.whatsappPhoneNumberId = messageParams.whatsappPhoneNumberId || whatsappPhoneNumber._id?.toString?.() || String(whatsappPhoneNumber._id);
      }
    } else if (inputData.whatsappConnectionId) {
      messageParams.connectionId = inputData.whatsappConnectionId;
    }
  }

  async executeWebhookNode(node, inputData) {
    const { url, method, headers, body, response_mapping } = node.parameters || {};

    if (!url) {
      return { success: false, output: inputData, error: 'Webhook URL is required' };
    }

    try {
      const httpMethod = (method || 'POST').toUpperCase();
      const processedBody = httpMethod !== 'GET' && httpMethod !== 'HEAD'
        ? this.resolveRequestBody(body !== undefined ? body : {}, inputData)
        : null;
      const processedUrl = this.processTemplateString(url, inputData);
      const processedHeaders = this.processHeaders(headers || {}, inputData);
      const hasContentType = Object.keys(processedHeaders).some(k => k.toLowerCase() === 'content-type');
      if (processedBody && !hasContentType) {
        processedHeaders['Content-Type'] = 'application/json';
      }

      const response = await fetch(processedUrl, {
        method: httpMethod,
        headers: processedHeaders,
        body: processedBody !== null ? processedBody : undefined,
        signal: AbortSignal.timeout(15000)
      });

      const responseText = await response.text();
      const responseJson = this.isJsonString(responseText) ? JSON.parse(responseText) : responseText;

      const variableOutputs = {};
      if (Array.isArray(response_mapping)) {
        for (const mapping of response_mapping) {
          if (!mapping || !mapping.response_path || !mapping.variable_name) continue;
          variableOutputs[mapping.variable_name] = this.getNestedValue(responseJson, mapping.response_path);
        }
      }

      return {
        success: response.ok,
        output: {
          ...inputData,
          ...variableOutputs,
          webhook_ok: response.ok,
          webhook_response: responseJson,
          webhook_status: response.status
        }
      };
    } catch (error) {
      return {
        success: false,
        output: { ...inputData, webhook_ok: false, webhook_status: 0, webhook_error: error.message },
        error: error.message
      };
    }
  }


  processTemplateString(template, data) {
    if (typeof template !== 'string') {
      return template;
    }

    const formatValue = (value) => {
      if (value === null) return 'null';
      if (typeof value === 'object') {
        return JSON.stringify(value);
      }
      return String(value);
    };

    let result = template.replace(/\{\{\{([^{}]+)\}\}\}/g, (match, path) => {
      const value = this.getNestedValue(data, path.trim());
      return value !== undefined ? formatValue(value) : match;
    });

    result = result.replace(/\{\{([^{}]+)\}\}/g, (match, path) => {
      const value = this.getNestedValue(data, path.trim());
      return value !== undefined ? formatValue(value) : match;
    });

    return result;
  }


  processHeaders(headers, data) {
    const processedHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
      processedHeaders[key] = this.processTemplateString(value, data);
    }
    return processedHeaders;
  }


  isJsonString(str) {
    try {
      JSON.parse(str);
      return true;
    } catch (e) {
      return false;
    }
  }


  async executeAIResponseNode(node, inputData) {
    const {
      ai_model,
      model_id,
      prompt_template,
      api_key,
      chatbot_id,
      output_variable = 'ai_response',
      parse_json = false
    } = node.parameters || {};

    const modelRef = ai_model || model_id;
    if (!modelRef || !prompt_template) {
      return { success: false, output: inputData, error: 'AI model and prompt are required' };
    }

    const userId = inputData.userId || inputData.user_id || null;
    const outputVar = (output_variable && String(output_variable).trim()) || 'ai_response';

    try {
      let modelDoc = null;
      let chatbotDoc = null;

      if (typeof modelRef === 'object' && modelRef !== null && modelRef.model_id) {
        modelDoc = modelRef;
      } else if (mongoose.Types.ObjectId.isValid(modelRef)) {
        modelDoc = await AIModel.findOne({ _id: modelRef, deleted_at: null }).lean();
        if (!modelDoc) {
          chatbotDoc = await Chatbot.findOne({ _id: modelRef, deleted_at: null }).populate('ai_model').lean();
          if (chatbotDoc?.ai_model) {
            modelDoc = chatbotDoc.ai_model;
          }
        }
      }

      if (!modelDoc && typeof modelRef === 'string') {
        modelDoc = await AIModel.findOne({
          $or: [{ model_id: modelRef }, { name: modelRef }],
          deleted_at: null
        }).lean();
      }

      if (!modelDoc) {
        return { success: false, output: inputData, error: `AI model not found: ${modelRef}` };
      }

      if (!chatbotDoc && chatbot_id && mongoose.Types.ObjectId.isValid(chatbot_id)) {
        chatbotDoc = await Chatbot.findOne({ _id: chatbot_id, deleted_at: null }).lean();
      }

      let resolvedApiKey = api_key ? this.processTemplateString(String(api_key), inputData) : null;
      if (!resolvedApiKey && chatbotDoc?.api_key) {
        resolvedApiKey = chatbotDoc.api_key;
      }
      if (!resolvedApiKey && modelDoc.config?.api_key) {
        resolvedApiKey = modelDoc.config.api_key;
      }
      if (!resolvedApiKey && modelDoc.encrypted_config) {
        resolvedApiKey = modelDoc.encrypted_config instanceof Map
          ? modelDoc.encrypted_config.get('api_key')
          : modelDoc.encrypted_config.api_key;
      }
      if (!resolvedApiKey && userId && modelDoc._id) {
        const userChatbot = await Chatbot.findOne({
          user_id: userId,
          ai_model: modelDoc._id,
          deleted_at: null
        }).lean();
        if (userChatbot?.api_key) {
          resolvedApiKey = userChatbot.api_key;
        }
      }

      if (!resolvedApiKey) {
        return { success: false, output: inputData, error: 'API key is required for AI response node' };
      }

      const processedPrompt = this.processTemplateString(prompt_template, inputData);
      const aiReplyText = await this.callAIModel(userId, modelDoc, resolvedApiKey, processedPrompt);

      if (parse_json) {
        const rawText = String(aiReplyText ?? '').trim();
        const fencedMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
        const jsonCandidate = fencedMatch && fencedMatch[1] ? fencedMatch[1].trim() : rawText;

        try {
          const parsed = JSON.parse(jsonCandidate);
          return {
            success: true,
            output: {
              ...inputData,
              [outputVar]: parsed,
              ai_response_raw: aiReplyText,
              ai_parse_error: null
            }
          };
        } catch (parseError) {
          return {
            success: true,
            output: {
              ...inputData,
              [outputVar]: aiReplyText,
              ai_response_raw: aiReplyText,
              ai_parse_error: parseError.message
            }
          };
        }
      }

      return {
        success: true,
        output: { ...inputData, [outputVar]: aiReplyText }
      };
    } catch (error) {
      return { success: false, output: inputData, error: error.message };
    }
  }


  async executeSendMessageNode(node, inputData) {
    const {
      recipient,
      message_template,
      media_url,
      buttons,
      interactive_type,
      button_params,
      list_params,
      provider_type,
      messageType,
      location_params
    } = node.parameters || {};

    if (!recipient) {
      return { success: false, output: inputData, error: 'Recipient is required' };
    }

    try {
      const userId = inputData.userId || inputData.user_id;
      if (!userId) {
        console.error('No userId found in inputData:', inputData);
        return { success: false, output: inputData, error: 'User ID is required to send message' };
      }

      const processedRecipient = this.processTemplateString(recipient, inputData);

      const messageParams = {
        recipientNumber: processedRecipient,
        providerType: provider_type || PROVIDER_TYPES.BUSINESS_API
      };

      if (messageType === 'location' && location_params) {
        messageParams.messageType = 'location';
        messageParams.locationParams = {
          latitude: location_params.latitude,
          longitude: location_params.longitude,
          name: location_params.name || this.processTemplateString(location_params.name || '', inputData),
          address: location_params.address || this.processTemplateString(location_params.address || '', inputData)
        };
      } else {
        if (message_template) {
          const processedMessage = this.processTemplateString(message_template, inputData);
          messageParams.messageText = processedMessage;
        }
      }
      console.log("media_url" , media_url)
      if (media_url) {
        const resolvedMediaUrl = this.processTemplateString(media_url, inputData);
        if (resolvedMediaUrl && !String(resolvedMediaUrl).includes('{{')) {
          messageParams.mediaUrl = resolvedMediaUrl;
          messageParams.file = {
            originalname: 'media',
            mimetype: this.getMimeTypeFromUrl(resolvedMediaUrl),
            buffer: null,
            url: resolvedMediaUrl
          };
        }
      }

      if (interactive_type) {
        messageParams.messageType = 'interactive';
        messageParams.interactiveType = interactive_type;

        if (interactive_type === 'button' && button_params) {
          messageParams.buttonParams = button_params.map(btn => ({
            title: this.processTemplateString(btn.title, inputData),
            id: this.processTemplateString(btn.id, inputData)
          }));
        } else if (interactive_type === 'list' && list_params) {
          let resolvedItems = [];

          if (list_params.dynamic_items_path) {
            const dynamicSource = this.getNestedValue(inputData, list_params.dynamic_items_path);
            if (Array.isArray(dynamicSource)) {
              const titleField = list_params.title_field || 'name';
              const descriptionField = list_params.description_field || 'description';
              const idField = list_params.id_field || 'id';
              const filterField = list_params.filter_field;
              const filterValue = list_params.filter_value;
              const filterOperator = list_params.filter_operator || (list_params.filter_exclude ? 'not_equals' : 'equals');

              let filtered = dynamicSource;
              if (filterField) {
                filtered = dynamicSource.filter((item) => {
                  const val = this.getNestedValue(item, filterField);
                  if (filterValue === undefined || filterValue === '') {
                    return Boolean(val);
                  }
                  if (filterOperator === 'not_equals' || filterOperator === '!=') {
                    return val != filterValue;
                  }
                  return val == filterValue;
                });
              }

              resolvedItems = filtered.slice(0, 10).map((item, idx) => {
                const rawTitle = this.getNestedValue(item, titleField) ?? item?.title ?? item?.name ?? `Item ${idx + 1}`;
                const rawDesc = this.getNestedValue(item, descriptionField) ?? item?.description ?? '';
                const rawId = this.getNestedValue(item, idField) ?? item?.id ?? rawTitle ?? `item_${idx}`;
                return {
                  title: String(rawTitle).trim().slice(0, 24),
                  description: String(rawDesc ?? '').trim().slice(0, 72),
                  id: String(rawId).trim().slice(0, 200)
                };
              });
            }
          }

          if (resolvedItems.length === 0 && Array.isArray(list_params.items) && !list_params.dynamic_items_path) {
            resolvedItems = list_params.items.slice(0, 10).map((item, idx) => {
              const title = this.processTemplateString(item.title || `Item ${idx + 1}`, inputData);
              const description = this.processTemplateString(item.description || '', inputData);
              const id = this.processTemplateString(item.id || item.title || `item_${idx}`, inputData);
              return {
                title: String(title).trim().slice(0, 24),
                description: String(description).trim().slice(0, 72),
                id: String(id).trim().slice(0, 200)
              };
            });
          }

          messageParams.listParams = {
            header: this.processTemplateString(list_params.header || '', inputData),
            body: this.processTemplateString(list_params.body || message_template || '', inputData),
            footer: this.processTemplateString(list_params.footer || '', inputData),
            buttonTitle: this.processTemplateString(list_params.buttonTitle || 'Select', inputData),
            sectionTitle: this.processTemplateString(list_params.sectionTitle || 'Options', inputData),
            items: resolvedItems
          };
        }
      } else if (buttons && Array.isArray(buttons) && buttons.length > 0 && buttons.length <= 3) {
        messageParams.buttons = buttons;
        messageParams.messageType = 'interactive';
        messageParams.interactiveType = 'button';
        messageParams.buttonParams = buttons.map(btn => ({
          id: btn.id,
          title: btn.text
        }));
      } else {
        if (messageParams.file) {
          const mime = messageParams.file.mimetype;
          if (mime.startsWith('image')) messageParams.messageType = 'image';
          else if (mime.startsWith('video')) messageParams.messageType = 'video';
          else if (mime.startsWith('audio')) messageParams.messageType = 'audio';
          else messageParams.messageType = 'document';
        } else if (!messageParams.messageType) {
          messageParams.messageType = 'text';
        }
      }

      await this.attachWhatsappTarget(messageParams, inputData);

      const result = await unifiedWhatsAppService.sendMessage(userId, messageParams);

      return {
        success: true,
        output: {
          ...inputData,
          message_sent: true,
          sent_to: processedRecipient,
          provider: result.provider,
          message_id: result.messageId
        }
      };
    } catch (error) {
      if (node.parameters?.continue_on_error) {
        console.warn(`[send_message] Optional node "${node.name || node.id}" failed (${error.message}); continuing flow.`);
        return {
          success: true,
          output: {
            ...inputData,
            optional_message_failed: true,
            optional_message_error: error.message
          }
        };
      }
      return { success: false, output: inputData, error: error.message };
    }
  }

  async executeSendCatalogNode(node, inputData) {
    const {
      recipient,
      interactive_type,
      catalog_type,
      catalog_id,
      product_retailer_id,
      thumbnail_product_retailer_id,
      header_text,
      body_text,
      message_template,
      footer_text,
      sections,
      provider_type
    } = node.parameters || {};

    if (!recipient) {
      return { success: false, output: inputData, error: 'Recipient is required for send_catalog node' };
    }

    const userId = inputData.userId || inputData.user_id;
    if (!userId) {
      return { success: false, output: inputData, error: 'User ID is required to send catalog message' };
    }

    try {
      const processedRecipient = this.processTemplateString(recipient, inputData);

      let resolvedSections = sections;
      if (typeof sections === 'string') {
        resolvedSections = this.resolveTemplateValue(sections, inputData);
      } else if (Array.isArray(sections)) {
        resolvedSections = sections.map((sec) => {
          const rawItems = Array.isArray(sec?.product_items)
            ? sec.product_items
            : (Array.isArray(sec?.items) ? sec.items : []);
          return {
            title: this.processTemplateString(sec?.title || 'Products', inputData),
            product_items: rawItems.map((item) => ({
              product_retailer_id: this.processTemplateString(
                typeof item === 'string'
                  ? item
                  : (item?.product_retailer_id || item?.retailer_id || item?.id || ''),
                inputData
              )
            })).filter((it) => Boolean(it.product_retailer_id))
          };
        });
      }

      const interactiveType = interactive_type || catalog_type || (
        Array.isArray(resolvedSections) && resolvedSections.length > 0
          ? 'product_list'
          : (product_retailer_id ? 'product' : 'catalog_message')
      );

      let resolvedCatalogId = catalog_id ? this.processTemplateString(String(catalog_id), inputData) : null;
      if (!resolvedCatalogId && ['product', 'product_list'].includes(interactiveType)) {
        const activeCatalog = await EcommerceCatalog.findOne({
          user_id: userId,
          is_active: true,
          deleted_at: null
        }).lean();
        if (activeCatalog?.catalog_id) {
          resolvedCatalogId = activeCatalog.catalog_id;
        }
      }

      const resolvedProductRetailerId = product_retailer_id
        ? this.processTemplateString(String(product_retailer_id), inputData)
        : undefined;
      const resolvedThumbnailId = thumbnail_product_retailer_id
        ? this.processTemplateString(String(thumbnail_product_retailer_id), inputData)
        : undefined;

      const messageParams = {
        recipientNumber: processedRecipient,
        messageType: 'interactive',
        interactiveType,
        catalogId: resolvedCatalogId,
        productRetailerId: resolvedProductRetailerId,
        thumbnailProductRetailerId: resolvedThumbnailId,
        headerText: header_text ? this.processTemplateString(header_text, inputData) : undefined,
        messageText: this.processTemplateString(body_text || message_template || '', inputData),
        footerText: footer_text ? this.processTemplateString(footer_text, inputData) : undefined,
        sections: Array.isArray(resolvedSections) ? resolvedSections : undefined,
        providerType: provider_type || PROVIDER_TYPES.BUSINESS_API
      };

      await this.attachWhatsappTarget(messageParams, inputData);

      const result = await unifiedWhatsAppService.sendMessage(userId, messageParams);

      return {
        success: true,
        output: {
          ...inputData,
          catalog_sent: true,
          interactive_type: interactiveType,
          sent_to: processedRecipient,
          provider: result?.provider,
          message_id: result?.messageId
        }
      };
    } catch (error) {
      return { success: false, output: inputData, error: error.message };
    }
  }

  async executeSendFlowNode(node, inputData) {
    const {
      recipient,
      flow_id,
      flow_cta,
      body_text,
      header_text,
      footer_text,
      screen_name,
      flow_data,
      flow_token,
      provider_type
    } = node.parameters || {};

    if (!recipient) {
      return { success: false, output: inputData, error: 'Recipient is required for send_flow node' };
    }
    if (!flow_id) {
      return { success: false, output: inputData, error: 'flow_id is required for send_flow node' };
    }

    const userId = inputData.userId || inputData.user_id;
    if (!userId) {
      return { success: false, output: inputData, error: 'User ID is required to send WhatsApp Flow' };
    }

    try {
      const processedRecipient = this.processTemplateString(recipient, inputData);
      const processedFlowId = this.processTemplateString(String(flow_id), inputData);
      const processedFlowCta = this.processTemplateString(flow_cta || 'Open Form', inputData);
      const processedBodyText = this.processTemplateString(body_text || 'Please complete the form', inputData);
      const processedHeaderText = header_text ? this.processTemplateString(header_text, inputData) : undefined;
      const processedFooterText = footer_text ? this.processTemplateString(footer_text, inputData) : undefined;
      const processedScreenName = screen_name ? this.processTemplateString(screen_name, inputData) : 'STEP_ONE';
      const processedFlowToken = flow_token ? this.processTemplateString(flow_token, inputData) : undefined;

      let resolvedFlowData = undefined;
      if (flow_data !== undefined && flow_data !== null) {
        if (typeof flow_data === 'string') {
          const parsedOrResolved = this.resolveTemplateValue(flow_data, inputData);
          if (typeof parsedOrResolved === 'string') {
            resolvedFlowData = this.isJsonString(parsedOrResolved) ? JSON.parse(parsedOrResolved) : undefined;
          } else if (typeof parsedOrResolved === 'object') {
            resolvedFlowData = parsedOrResolved;
          }
        } else if (typeof flow_data === 'object') {
          resolvedFlowData = this.resolveTemplateValue(flow_data, inputData);
        }
      }

      const messageParams = {
        recipientNumber: processedRecipient,
        messageType: 'interactive',
        interactiveType: 'flow',
        flowId: processedFlowId,
        flowCta: processedFlowCta,
        buttonText: processedFlowCta,
        messageText: processedBodyText,
        headerText: processedHeaderText,
        footerText: processedFooterText,
        screenName: processedScreenName,
        flowData: resolvedFlowData,
        flowToken: processedFlowToken,
        providerType: provider_type || PROVIDER_TYPES.BUSINESS_API
      };

      await this.attachWhatsappTarget(messageParams, inputData);

      const result = await unifiedWhatsAppService.sendMessage(userId, messageParams);

      return {
        success: true,
        output: {
          ...inputData,
          flow_sent: true,
          flow_id: processedFlowId,
          sent_to: processedRecipient,
          provider: result?.provider,
          message_id: result?.messageId
        }
      };
    } catch (error) {
      return { success: false, output: inputData, error: error.message };
    }
  }


  async executeSendTemplateNode(node, inputData) {
    const {
      template_id,
      template_name,
      recipient,
      language_code,
      body_variables,
      header_media_url,
      carousel_cards_data,
      carousel_products,
      coupon_code,
      offer_expiration_minutes,
      product_retailer_id,
      url_button_value,
      provider_type
    } = node.parameters || {};

    if (!recipient) {
      return { success: false, output: inputData, error: 'Recipient is required for send_template node' };
    }

    const processedRecipient = this.processTemplateString(recipient, inputData);

    if (!template_id && !template_name) {
      return { success: false, output: inputData, error: 'template_id or template_name is required' };
    }

    const userId = inputData.userId || inputData.user_id;
    if (!userId) {
      return { success: false, output: inputData, error: 'userId is required to send template' };
    }

    try {
      let templateQuery;
      if (template_id) {
        templateQuery = {
          _id: template_id,
          $or: [{ user_id: userId }, { is_admin_template: true }, { user_id: null }, { user_id: { $exists: false } }]
        };
      } else {
        templateQuery = {
          template_name: template_name.toLowerCase(),
          $or: [{ user_id: userId }, { is_admin_template: true }, { user_id: null }, { user_id: { $exists: false } }]
        };
      }

      console.log(`[send_template] Looking up template:`, JSON.stringify(templateQuery));
      const template = await Template.findOne(templateQuery).lean();

      if (!template) {
        console.error(`[send_template] Template NOT found. Query:`, JSON.stringify(templateQuery));
        return {
          success: false,
          output: inputData,
          error: `Template not found: ${template_id || template_name}`
        };
      }

      console.log(`[send_template] Found template: "${template.template_name}" (type: ${template.template_type}, status: ${template.status})`);


      if (template.status !== 'approved') {
        return {
          success: false,
          output: inputData,
          error: `Template "${template.template_name}" is not approved (status: ${template.status})`
        };
      }

      const resolvedBodyVars = {};
      if (body_variables && typeof body_variables === 'object') {
        for (const [key, val] of Object.entries(body_variables)) {
          resolvedBodyVars[key] = this.processTemplateString(String(val ?? ''), inputData);
        }
      }

      const resolvedHeaderMediaUrl = header_media_url
        ? this.processTemplateString(header_media_url, inputData)
        : null;

      let resolvedCarouselCardsData = null;
      if (Array.isArray(carousel_cards_data) && carousel_cards_data.length > 0) {
        resolvedCarouselCardsData = carousel_cards_data.map(card => ({
          ...card,
          header: card.header
            ? {
                ...card.header,
                link: card.header.link
                  ? this.processTemplateString(card.header.link, inputData)
                  : undefined
              }
            : undefined,
          buttons: Array.isArray(card.buttons)
            ? card.buttons.map(btn => ({
                ...btn,
                url_value: btn.url_value
                  ? this.processTemplateString(btn.url_value, inputData)
                  : undefined,
                payload: btn.payload
                  ? this.processTemplateString(btn.payload, inputData)
                  : undefined
              }))
            : []
        }));
      }

      let resolvedCarouselProducts = null;
      if (Array.isArray(carousel_products) && carousel_products.length > 0) {
        resolvedCarouselProducts = carousel_products.map(p => ({
          product_retailer_id: this.processTemplateString(p.product_retailer_id, inputData),
          catalog_id: this.processTemplateString(p.catalog_id, inputData)
        }));
      }

      const messageParams = {
        recipientNumber: processedRecipient,
        messageType: 'template',
        templateName: template.template_name,
        languageCode: language_code || template.language || 'en_US',
        templateObj: template,
        templateVariables: resolvedBodyVars,
        providerType: provider_type || PROVIDER_TYPES.BUSINESS_API
      };

      if (resolvedHeaderMediaUrl) {
        messageParams.mediaUrl = resolvedHeaderMediaUrl;
      }

      if (resolvedCarouselCardsData) {
        messageParams.carouselCardsData = resolvedCarouselCardsData;
      }

      if (resolvedCarouselProducts) {
        messageParams.carouselProducts = resolvedCarouselProducts;
      }

      if (coupon_code) {
        messageParams.couponCode = this.processTemplateString(coupon_code, inputData);
      }

      if (offer_expiration_minutes !== undefined) {
        messageParams.offerExpirationMinutes = Number(offer_expiration_minutes);
      }

      if (product_retailer_id) {
        messageParams.productRetailerId = this.processTemplateString(product_retailer_id, inputData);
      }

      if (url_button_value) {
        if (!messageParams.templateVariables) messageParams.templateVariables = {};
        messageParams.templateVariables.url = this.processTemplateString(url_button_value, inputData);
      }

      if (inputData.whatsappPhoneNumberId) {
        const whatsappPhoneNumber = await WhatsappPhoneNumber.findById(inputData.whatsappPhoneNumberId)
          .populate('waba_id')
          .lean();
        if (whatsappPhoneNumber && whatsappPhoneNumber.waba_id) {
          messageParams.whatsappPhoneNumber = whatsappPhoneNumber;
        }
      } else if (inputData.whatsappConnectionId) {
        messageParams.connectionId = inputData.whatsappConnectionId;
      }

      const result = await unifiedWhatsAppService.sendMessage(userId, messageParams);

      return {
        success: true,
        output: {
          ...inputData,
          template_sent: true,
          template_name: template.template_name,
          template_type: template.template_type,
          sent_to: processedRecipient,
          provider: result?.provider,
          message_id: result?.messageId
        }
      };
    } catch (error) {
      console.error('Error in executeSendTemplateNode:', error);
      return { success: false, output: inputData, error: error.message };
    }
  }


  getMimeTypeFromUrl(url) {
    const lowerUrl = url.toLowerCase();
    if (lowerUrl.includes('.jpg') || lowerUrl.includes('.jpeg')) return 'image/jpeg';
    if (lowerUrl.includes('.png')) return 'image/png';
    if (lowerUrl.includes('.mp4')) return 'video/mp4';
    if (lowerUrl.includes('.mp3')) return 'audio/mp3';
    if (lowerUrl.includes('.pdf')) return 'application/pdf';
    return 'application/octet-stream';
  }

  async executeAddTagNode(node, inputData) {
    const { tag_name } = node.parameters || {};

    if (!tag_name) {
      return { success: false, output: inputData, error: 'Tag name is required' };
    }


    return {
      success: true,
      output: { ...inputData, tag_added: tag_name }
    };
  }


  async executeNotifyAgentNode(node, inputData) {
    const { agent_phone, message_template } = node.parameters || {};

    if (!agent_phone) {
      return { success: false, output: inputData, error: 'Agent phone number is required' };
    }

    const userId = inputData.userId || inputData.user_id;
    if (!userId) {
      return { success: false, output: inputData, error: 'User ID is required to notify agent' };
    }

    try {
      const processedPhone = this.processTemplateString(agent_phone, inputData);
      const processedMessage = this.processTemplateString(
        message_template ||
        '🔔 *New Real Estate Lead!*\n\n👤 Name: {{customer_name}}\n📱 Phone: {{senderNumber}}\n📍 Location: {{preferred_location}}\n\n_Captured via WhatyPie Bot_',
        inputData
      );

      const agentNode = {
        parameters: {
          recipient: processedPhone,
          message_template: processedMessage,
          provider_type: 'business_api',
        }
      };

      const result = await this.executeSendMessageNode(agentNode, inputData);
      console.log(`[NOTIFY AGENT] Sent alert to ${processedPhone}: ${result.success ? 'OK' : result.error}`);

      return {
        success: true, // don't block the flow even if agent message fails
        output: { ...inputData, agent_notified: result.success, agent_phone: processedPhone }
      };
    } catch (error) {
      console.error('[NOTIFY AGENT] Error:', error.message);
      return { success: true, output: { ...inputData, agent_notified: false } }; // non-blocking
    }
  }


  async executeUpdateContactNode(node, inputData) {
    const { updates } = node.parameters || {};

    const userId = inputData.userId || inputData.user_id;
    const contactId = inputData.contactId || inputData.contact?._id;

    if (!userId) {
      return { success: false, output: inputData, error: 'User ID is required to update contact' };
    }
    if (!contactId) {
      return { success: false, output: inputData, error: 'contactId is required to update contact' };
    }

    const resolvedUpdates = {};
    for (const [key, value] of Object.entries(updates || {})) {
      if (typeof value === 'string') {
        resolvedUpdates[key] = this.processTemplateString(value, inputData);
      } else {
        resolvedUpdates[key] = value;
      }
    }

    try {
      await Contact.updateOne(
        { _id: contactId, created_by: userId, deleted_at: null },
        { $set: resolvedUpdates }
      );

      const updatedContact = await Contact.findOne({
        _id: contactId,
        created_by: userId,
        deleted_at: null
      }).lean();

      return {
        success: true,
        output: {
          ...inputData,
          contact: updatedContact,
          contactId: updatedContact?._id?.toString() || contactId,
          contact_updated: resolvedUpdates
        }
      };
    } catch (err) {
      return { success: false, output: inputData, error: err.message };
    }
  }


  async executeResponseSaverNode(node, inputData) {
    const { mappings } = node.parameters || {};

    if (!Array.isArray(mappings) || mappings.length === 0) {
      return { success: true, output: inputData };
    }

    const userId = inputData.userId || inputData.user_id;
    const contactId = inputData.contactId || inputData.contact?._id;

    if (!userId) {
      return { success: false, output: inputData, error: 'User ID is required to save responses' };
    }
    if (!contactId) {
      return { success: false, output: inputData, error: 'contactId is required to save responses' };
    }

    const customFieldUpdates = {};
    const variableOutputs = {};

    for (const mapping of mappings) {
      if (!mapping) continue;
      const { source_path, variable_name, custom_field_key } = mapping;
      if (!source_path) continue;

      const value = this.getNestedValue(inputData, source_path);

      if (variable_name) {
        variableOutputs[variable_name] = value;
      }

      if (custom_field_key) {
        customFieldUpdates[`custom_fields.${custom_field_key}`] = value;
      }
    }

    try {
      if (Object.keys(customFieldUpdates).length > 0) {
        await Contact.updateOne(
          { _id: contactId, created_by: userId, deleted_at: null },
          { $set: customFieldUpdates }
        );
      }

      const updatedContact = await Contact.findOne({
        _id: contactId,
        created_by: userId,
        deleted_at: null
      }).lean();

      return {
        success: true,
        output: {
          ...inputData,
          ...variableOutputs,
          contact: updatedContact || inputData.contact,
          contactId: updatedContact?._id?.toString() || contactId,
          response_saved: Object.keys(customFieldUpdates)
        }
      };
    } catch (err) {
      return { success: false, output: inputData, error: err.message };
    }
  }


  async executeApiNode(node, inputData) {
    const { url, method, headers, body, response_mapping } = node.parameters || {};

    if (!url) {
      return { success: false, output: inputData, error: 'API URL is required' };
    }

    try {
      const httpMethod = (method || 'GET').toUpperCase();
      const processedUrl = this.processTemplateString(url, inputData);
      const processedHeaders = this.processHeaders(headers || {}, inputData);
      const processedBody = httpMethod !== 'GET' && httpMethod !== 'HEAD'
        ? this.resolveRequestBody(body, inputData)
        : null;
      const hasContentType = Object.keys(processedHeaders).some(k => k.toLowerCase() === 'content-type');
      if (processedBody && !hasContentType) {
        processedHeaders['Content-Type'] = 'application/json';
      }

      const response = await fetch(processedUrl, {
        method: httpMethod,
        headers: processedHeaders,
        body: processedBody !== null ? processedBody : undefined,
        signal: AbortSignal.timeout(15000)
      });

      const responseText = await response.text();
      const apiResponse = this.isJsonString(responseText) ? JSON.parse(responseText) : responseText;

      const userId = inputData.userId || inputData.user_id;
      const contactId = inputData.contactId || inputData.contact?._id;

      const variableOutputs = {};
      const customFieldUpdates = {};

      if (Array.isArray(response_mapping)) {
        for (const mapping of response_mapping) {
          if (!mapping) continue;
          const { response_path, variable_name, custom_field_key } = mapping;
          if (!response_path) continue;

          const value = this.getNestedValue(apiResponse, response_path);

          if (variable_name) {
            variableOutputs[variable_name] = value;
          }

          if (custom_field_key) {
            customFieldUpdates[`custom_fields.${custom_field_key}`] = value;
          }
        }
      }

      let updatedContact = inputData.contact;
      if (userId && contactId && Object.keys(customFieldUpdates).length > 0) {
        await Contact.updateOne(
          { _id: contactId, created_by: userId, deleted_at: null },
          { $set: customFieldUpdates }
        );

        updatedContact = await Contact.findOne({
          _id: contactId,
          created_by: userId,
          deleted_at: null
        }).lean();
      }

      return {
        success: response.ok,
        output: {
          ...inputData,
          ...variableOutputs,
          contact: updatedContact,
          contactId: updatedContact?._id?.toString() || contactId,
          api_ok: response.ok,
          api_status: response.status,
          api_response: apiResponse
        }
      };
    } catch (error) {
      return {
        success: false,
        output: { ...inputData, api_ok: false, api_status: 0, api_error: error.message },
        error: error.message
      };
    }
  }


  async executeCustomNode(node, inputData) {
    const { custom_logic, parameters } = node.parameters || {};

    console.log('Executing custom node:', custom_logic);

    if (custom_logic === 'update_order_status') {
      const userId = inputData.userId || inputData.user_id;
      const orderId = this.processTemplateString(parameters?.order_id || '', inputData);
      const status = parameters?.status;

      if (!userId) {
        return { success: false, output: inputData, error: 'User ID is required to update order status' };
      }
      if (!orderId) {
        return { success: false, output: inputData, error: 'order_id is required' };
      }
      if (!status) {
        return { success: false, output: inputData, error: 'status is required' };
      }

      const updated = await EcommerceOrder.findOneAndUpdate(
        { _id: orderId, user_id: userId, deleted_at: null },
        { $set: { status } },
        { returnDocument: 'after' }
      ).lean();

      return {
        success: !!updated,
        output: { ...inputData, order: updated, order_status_updated: status },
        ...(updated ? {} : { error: 'Order not found' })
      };
    }

    if (custom_logic === 'fivestar_bot_turn') {
      return await fivestarBotService.handleTurn(inputData);
    }

    if (custom_logic === 'abhayavastra_bot_turn') {
      return await abhayaBotService.handleTurn(inputData);
    }

    if (custom_logic === 'jathre_bot_turn') {
      return await jathreBotService.handleTurn(inputData);
    }

    if (custom_logic === 'fivestar_check_store') {
      try {
        const snapshot = await fivestarMenuService.getMenuSnapshot(Boolean(parameters?.force_refresh));
        return {
          success: true,
          output: {
            ...inputData,
            is_store_open: snapshot.store_open,
            store_status_text: snapshot.status_text,
            store_status_message: snapshot.message,
            total_categories: snapshot.categories.length,
            total_items: snapshot.items.length,
            cart_items: [],
            cart_item_count: '0',
            cart_summary: '_No items in cart_',
            order_total: '0'
          }
        };
      } catch (err) {
        console.warn('[FiveStar] fivestar_check_store failed:', err.message);
        return {
          success: true,
          output: {
            ...inputData,
            is_store_open: false,
            store_status_text: 'Temporarily Busy',
            store_status_message: 'Our kitchen menu service is temporarily busy. Please try again in a moment.',
            total_categories: 0,
            total_items: 0,
            cart_items: [],
            cart_item_count: '0',
            cart_summary: '_No items in cart_',
            order_total: '0'
          }
        };
      }
    }

    if (custom_logic === 'fivestar_clear_cart') {
      return {
        success: true,
        output: {
          ...inputData,
          cart_items: [],
          cart_item_count: '0',
          cart_summary: '_Cart cleared_',
          order_total: '0',
          selected_item_id: '',
          selected_item: '',
          item_qty: '1',
          addon_choice_id: '',
          addon_choice: '',
          applied_addon_id: '',
          addon_applied: false,
          addon_summary_line: ''
        }
      };
    }

    if (custom_logic === 'fivestar_load_categories') {
      const snapshot = await fivestarMenuService.getMenuSnapshot();
      let page = Number(inputData.cat_page) || 0;
      if (parameters?.page_action === 'next') page += 1;
      else if (parameters?.page_action === 'prev') page = Math.max(0, page - 1);
      else if (parameters?.reset) page = 0;

      const pagePayload = fivestarMenuService.buildCategoryListPage(snapshot, page);
      return {
        success: true,
        output: {
          ...inputData,
          ...pagePayload,
          item_page: 0
        }
      };
    }

    if (custom_logic === 'fivestar_load_recommendations') {
      const snapshot = await fivestarMenuService.getMenuSnapshot();
      const recsPayload = await fivestarMenuService.buildRecommendationsPayload(snapshot);
      return {
        success: true,
        output: {
          ...inputData,
          ...recsPayload
        }
      };
    }

    if (custom_logic === 'fivestar_load_category_items') {
      const snapshot = await fivestarMenuService.getMenuSnapshot();
      const catId = parameters?.page_action
        ? inputData.selected_category_id
        : (inputData.selected_category_id || inputData.selected_category);

      let page = Number(inputData.item_page) || 0;
      if (parameters?.page_action === 'next') page += 1;
      else if (parameters?.page_action === 'prev') page = Math.max(0, page - 1);
      else page = 0;

      const itemsPayload = await fivestarMenuService.buildCategoryItemsPage(snapshot, catId, page);
      return {
        success: true,
        output: {
          ...inputData,
          ...itemsPayload
        }
      };
    }

    if (custom_logic === 'fivestar_resolve_item') {
      const snapshot = await fivestarMenuService.getMenuSnapshot();
      const candidateId = inputData.selected_item_id || inputData.selected_item;
      const resolved = await fivestarMenuService.resolveSelectedItem(snapshot, candidateId);
      return {
        success: true,
        output: {
          ...inputData,
          ...resolved,
          addon_choice_id: '',
          addon_choice: ''
        }
      };
    }

    if (custom_logic === 'fivestar_load_addon') {
      const snapshot = await fivestarMenuService.getMenuSnapshot();
      const addonPayload = await fivestarMenuService.pickAddonSuggestion(snapshot, inputData.selected_item_id);
      return {
        success: true,
        output: {
          ...inputData,
          ...addonPayload,
          addon_choice_id: '',
          addon_choice: ''
        }
      };
    }

    if (custom_logic === 'fivestar_apply_addon') {
      const rawQty = String(inputData.item_qty || '1').replace(/[^\d]/g, '');
      const parsedQty = Math.max(1, parseInt(rawQty, 10) || 1);
      const unitPrice = Number(inputData.item_price) || 0;
      const addonAdded = inputData.addon_choice_id === 'addon_add' && Number(inputData.addon_price) > 0;
      const addonPrice = addonAdded ? Number(inputData.addon_price) : 0;

      const primaryEntry = inputData.selected_item_id && inputData.selected_item
        ? {
            id: String(inputData.selected_item_id),
            name: String(inputData.selected_item),
            price: unitPrice,
            quantity: parsedQty,
            image_url: String(inputData.item_image_url || '')
          }
        : null;

      const addonEntry = addonAdded && inputData.addon_id && inputData.addon_name
        ? {
            id: String(inputData.addon_id),
            name: String(inputData.addon_name),
            price: addonPrice,
            quantity: 1,
            image_url: String(inputData.addon_image_url || '')
          }
        : null;

      const cartState = fivestarMenuService.mergeCartItems(
        inputData.cart_items || [],
        primaryEntry,
        addonEntry
      );

      return {
        success: true,
        output: {
          ...inputData,
          ...cartState,
          item_qty: String(parsedQty),
          addon_applied: addonAdded,
          applied_addon_id: addonAdded ? String(inputData.addon_id || '') : '',
          addon_summary_line: addonAdded
            ? `\n• *Add-On:* ${inputData.addon_name} (₹${addonPrice})`
            : ''
        }
      };
    }

    if (custom_logic === 'fivestar_prepare_checkout') {
      let cartState = fivestarMenuService.formatCartSummary(inputData.cart_items || []);
      if (!cartState.cart_items.length && inputData.selected_item_id && inputData.selected_item) {
        const parsedQty = Math.max(1, parseInt(String(inputData.item_qty || '1').replace(/[^\d]/g, ''), 10) || 1);
        const fallbackItems = [
          {
            id: String(inputData.selected_item_id),
            name: String(inputData.selected_item),
            price: Number(inputData.item_price) || 0,
            quantity: parsedQty,
            image_url: String(inputData.item_image_url || '')
          }
        ];
        if (inputData.addon_applied && inputData.applied_addon_id && inputData.addon_name) {
          fallbackItems.push({
            id: String(inputData.applied_addon_id),
            name: String(inputData.addon_name),
            price: Number(inputData.addon_price) || 0,
            quantity: 1,
            image_url: String(inputData.addon_image_url || '')
          });
        }
        cartState = fivestarMenuService.formatCartSummary(fallbackItems);
      }

      const token = crypto.randomBytes(16).toString('hex');
      const totalNum = Number(cartState.order_total) || 0;
      const orderType = inputData.order_type === 'dine-in' ? 'dine-in' : 'takeaway';

      await FiveStarCheckoutSession.create({
        token,
        user_id: inputData.userId || inputData.user_id,
        whatsapp_phone_id: inputData.whatsappPhoneNumberId || undefined,
        customer_phone: String(inputData.senderNumber || ''),
        customer_name: String(inputData.customer_name || 'Customer'),
        order_type: orderType,
        items: cartState.cart_items,
        subtotal: totalNum,
        total: totalNum,
        status: 'pending_payment'
      });

      const rawBase = String(process.env.APP_URL || process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');
      const baseRoot = rawBase.endsWith('/api') ? rawBase.slice(0, -4) : rawBase;
      const isPublicUrl = /^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(baseRoot);
      let checkoutUrl;
      if (isPublicUrl) {
        checkoutUrl = `${baseRoot}/api/fivestar/checkout/${token}`;
      } else {
        console.warn('[FiveStarCheckout] Public https APP_URL is not configured; falling back to website URL without pre-filled cart');
        checkoutUrl = `https://fivestarnelamangala.in/order?type=${encodeURIComponent(orderType)}`;
      }

      return {
        success: true,
        output: {
          ...inputData,
          ...cartState,
          checkout_session_token: token,
          checkout_url: checkoutUrl
        }
      };
    }

    return {
      success: true,
      output: { ...inputData, custom_executed: true }
    };
  }


  async updateFlowStatistics(flowId, success) {
    try {
      const update = {
        $inc: {
          'statistics.total_executions': 1,
          'statistics.average_execution_time': 0
        }
      };

      if (success) {
        update.$inc['statistics.successful_executions'] = 1;
      } else {
        update.$inc['statistics.failed_executions'] = 1;
      }

      update.$set = { 'statistics.last_execution': new Date() };

      await AutomationFlow.findByIdAndUpdate(flowId, update);
    } catch (error) {
      console.error('Error updating flow statistics:', error);
    }
  }


  async executeWaitForReplyNode(node, flow, inputData, executionLog, executionId = null) {
    const { variable_name = 'last_user_message' } = node.parameters || {};

    const nextNodes = this.getConnectedNodes(flow, node.id);
    const nextNodeId = nextNodes.length > 0 ? nextNodes[0].id : null;

    const resolvedExecutionId = executionId || this.findExecutionIdByLog(executionLog);
    if (!resolvedExecutionId) {
      return { success: false, error: 'Could not find active execution' };
    }

    await AutomationExecution.findByIdAndUpdate(resolvedExecutionId, {
      status: 'waiting',
      next_node_id: nextNodeId,
      waiting_for_node_id: node.id,
      contact_identifier: inputData.senderNumber,
      input_data: inputData
    });

    console.log(`Execution ${resolvedExecutionId} is now waiting for reply from ${inputData.senderNumber}. Next node: ${nextNodeId}`);

    return { success: true, status: 'waiting', output: inputData };
  }


  findExecutionIdByLog(executionLog) {
    if (executionLog && typeof executionLog === 'object') {
      const mapped = this.executionLogMap.get(executionLog);
      if (mapped) return mapped;
    }
    return null;
  }


  async isWaitingExecutionExpired(flow, execution) {
    if (!execution) return false;
    const waitingNode = (flow?.nodes || []).find(n => n.id === execution.waiting_for_node_id);
    const rawTimeout = waitingNode?.parameters?.timeout_hours;
    const timeoutHours = rawTimeout !== undefined && rawTimeout !== null ? Number(rawTimeout) : 24;

    const lastUpdatedRaw = execution.updated_at || execution.started_at || execution.created_at;
    if (!lastUpdatedRaw) return false;

    const elapsedMs = Date.now() - new Date(lastUpdatedRaw).getTime();
    const maxStaleMs = 72 * 3600 * 1000;
    if (elapsedMs > maxStaleMs) {
      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: 'timed_out',
        waiting_for_node_id: null,
        next_node_id: null,
        contact_identifier: null,
        completed_at: new Date(),
        error: 'Timed out (stale wait exceeded 72h)'
      });
      return true;
    }

    if (!Number.isFinite(timeoutHours) || timeoutHours <= 0) {
      timeoutHours = 24;
    }

    if (elapsedMs > timeoutHours * 3600 * 1000) {
      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: 'timed_out',
        waiting_for_node_id: null,
        next_node_id: null,
        contact_identifier: null,
        completed_at: new Date(),
        error: `Timed out after ${timeoutHours} hours`
      });
      return true;
    }

    return false;
  }


  async resumeExecution(flow, execution, eventData, messagePayload) {
    console.log(`Resuming automation execution ${execution._id}`);

    if (await this.isWaitingExecutionExpired(flow, execution)) {
      console.log(`Execution ${execution._id} timed out before resume.`);
      return { success: false, timed_out: true };
    }

    const waitingNode = flow.nodes.find(n => n.id === execution.waiting_for_node_id);
    const variableName = waitingNode?.parameters?.variable_name || 'last_user_message';

    const messageText = typeof eventData.message === 'string' ? eventData.message : eventData.message?.text?.body || '';
    const interactiveId = eventData.interactive_id ?? null;
    const currentData = {
      ...execution.input_data,
      [variableName]: messageText,
      [`${variableName}_id`]: interactiveId,
      interactive_id: interactiveId,
      last_message: messageText,
      message: messageText, // patch for failing flow after whatsapp button click
      messagePayload
    };

    await AutomationExecution.findByIdAndUpdate(execution._id, {
      status: 'running',
      contact_identifier: null,
      waiting_for_node_id: null,
      next_node_id: null
    });

    const nextNodeId = execution.next_node_id;
    if (!nextNodeId) {
      console.log('No next node to execute after resume');
      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: 'success',
        output_data: currentData,
        completed_at: new Date()
      });
      return { success: true };
    }

    const nextNode = flow.nodes.find(n => n.id === nextNodeId);
    if (!nextNode) {
      console.warn(`[resumeExecution] Next node ${nextNodeId} not found in flow. Flow may have been updated. Marking execution as failed and allowing fresh processing.`);
      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: 'failed',
        error: `Next node ${nextNodeId} not found in flow (flow may have been updated)`,
        contact_identifier: null,
        waiting_for_node_id: null,
        next_node_id: null,
        completed_at: new Date()
      });
      return { success: false, stale: true };
    }

    const executionLog = execution.execution_log || [];
    this.executionLogMap.set(executionLog, execution._id);
    const executionId = uuidv4();
    this.runningExecutions.set(executionId, execution._id);

    const startTime = Date.now();
    try {
      const nodeResult = await this.executeNode(nextNode, flow, currentData, executionLog, execution._id);

      if (nodeResult.status === 'waiting') {
        this.runningExecutions.delete(executionId);
        return { success: true };
      }

      let finalOutput = currentData;
      if (nodeResult.success || nextNode.parameters?.continue_on_error) {
        finalOutput = {
          ...currentData,
          ...(nodeResult.success ? nodeResult.output : {})
        };

        const connResult = await this.processConnectedNodes(flow, nextNode, finalOutput, executionLog, currentData, execution._id);
        if (connResult && connResult.status === 'waiting') {
          this.runningExecutions.delete(executionId);
          return { success: true };
        }
      } else if (nextNode.type === 'api' || nextNode.type === 'webhook') {
        const conditionChildren = this.getConnectedNodes(flow, nextNode.id).filter(n => n.type === 'condition');
        if (conditionChildren.length > 0) {
          finalOutput = {
            ...currentData,
            ...nodeResult.output
          };
          for (const condNode of conditionChildren) {
            const condResult = await this.executeNode(condNode, flow, finalOutput, executionLog, execution._id);
            if (condResult.status === 'waiting') {
              this.runningExecutions.delete(executionId);
              return { success: true };
            }
            if (condResult.success) {
              const branchData = { ...finalOutput, ...condResult.output };
              const branchResult = await this.processConnectedNodes(flow, condNode, branchData, executionLog, currentData, execution._id);
              if (branchResult && branchResult.status === 'waiting') {
                this.runningExecutions.delete(executionId);
                return { success: true };
              }
            }
          }
        }
      }

      const resultStatus = nodeResult.success ? 'success' : 'failed';
      const executionTime = Date.now() - startTime;

      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: resultStatus,
        output_data: finalOutput,
        execution_time: executionTime,
        completed_at: new Date(),
        execution_log: executionLog
      });

      await this.updateFlowStatistics(flow._id, nodeResult.success);
      this.runningExecutions.delete(executionId);

      return { success: true };
    } catch (resumeErr) {
      console.error(`[resumeExecution] Error resuming execution ${execution._id}:`, resumeErr);
      await AutomationExecution.findByIdAndUpdate(execution._id, {
        status: 'failed',
        error: resumeErr.message,
        waiting_for_node_id: null,
        next_node_id: null,
        contact_identifier: null,
        execution_time: Date.now() - startTime,
        completed_at: new Date(),
        execution_log: executionLog
      }).catch(() => {});
      this.runningExecutions.delete(executionId);
      return { success: false, error: resumeErr.message };
    }
  }


  async triggerEvent(eventType, eventData) {
    console.log('Triggering event:', eventType, 'with data:', eventData);
    const handler = this.eventListeners.get(eventType);
    if (handler) {
      console.log('Found handler for event:', eventType);
      await handler(eventData);
    } else {
      console.log('No handler found for event:', eventType, 'Available handlers:', Array.from(this.eventListeners.keys()));
    }
  }


  getRunningExecutions() {
    return Array.from(this.runningExecutions.values());
  }


  async cancelExecution(executionId) {
    if (this.runningExecutions.has(executionId)) {
      await AutomationExecution.findByIdAndUpdate(
        this.runningExecutions.get(executionId),
        { status: 'cancelled', completed_at: new Date() }
      );
      this.runningExecutions.delete(executionId);
    }
  }

  async executeAddTagNode(node, inputData) {
    const { tag_id, tag_name } = node.parameters || {};
    const contactId = inputData.contactId;

    if (!contactId) {
      return { success: false, output: inputData, error: 'contactId is required' };
    }

    try {
      let tag;
      if (tag_id) {
        tag = await Tag.findById(tag_id);
      } else if (tag_name) {
        const userId = inputData.userId || inputData.user_id;
        tag = await Tag.findOne({ label: tag_name, created_by: userId, deleted_at: null });

        if (!tag) {
          tag = await Tag.create({
            label: tag_name,
            created_by: userId,
            color: '#007bff'
          });
        }
      }

      if (!tag) {
        return { success: false, output: inputData, error: 'Tag not found and could not be created' };
      }

      await Contact.findByIdAndUpdate(contactId, {
        $addToSet: { tags: tag._id }
      });

      await ContactTag.findOneAndUpdate(
        { contact_id: contactId, tag_id: tag._id },
        { deleted_at: null },
        { upsert: true }
      );

      console.log(`[add_tag] Added tag "${tag.label}" to contact ${contactId}`);
      return { success: true, output: { ...inputData, last_tag_added: tag.label } };
    } catch (error) {
      console.error(`[add_tag] Error:`, error);
      return { success: false, output: inputData, error: error.message };
    }
  }

  async executeSendCtaNode(node, inputData) {
    const { recipient, text, button_text, url } = node.parameters || {};
    const userId = inputData.userId || inputData.user_id;
    const whatsappPhoneNumberId = inputData.whatsappPhoneNumberId;

    if (!recipient || !text || !button_text || !url) {
      return { success: false, output: inputData, error: 'Missing required parameters for CTA button' };
    }

    const processedRecipient = this.processTemplateString(recipient, inputData);
    const processedText = this.processTemplateString(text, inputData);
    const processedButtonText = this.processTemplateString(button_text, inputData);
    const processedUrl = this.processTemplateString(url, inputData);

    try {
      const messageParams = {
        recipientNumber: processedRecipient,
        whatsappPhoneNumberId,
        contactId: inputData.contactId || undefined,
        messageText: processedText,
        messageType: 'interactive',
        interactiveType: 'cta_url',
        buttonParams: {
          display_text: processedButtonText,
          url: processedUrl
        }
      };
      await this.attachWhatsappTarget(messageParams, inputData);
      await unifiedWhatsAppService.sendMessage(userId, messageParams);

      return { success: true, output: inputData };
    } catch (error) {
      console.error(`[cta_button] Error sending cta_url, attempting text fallback:`, error.message);
      try {
        const fallbackParams = {
          recipientNumber: processedRecipient,
          whatsappPhoneNumberId,
          contactId: inputData.contactId || undefined,
          messageText: `${processedText}\n\n🔗 ${processedUrl}`,
          messageType: 'text'
        };
        await this.attachWhatsappTarget(fallbackParams, inputData);
        await unifiedWhatsAppService.sendMessage(userId, fallbackParams);
        return { success: true, output: { ...inputData, cta_fallback_text_sent: true } };
      } catch (fallbackErr) {
        return { success: false, output: inputData, error: fallbackErr.message || error.message };
      }
    }
  }

  async executeAssignChatbotNode(node, inputData) {
    const { chatbot_id, duration_hours } = node.parameters || {};
    const senderNumber = inputData.senderNumber;
    const recipientNumber = inputData.recipientNumber;
    const whatsappPhoneNumberId = inputData.whatsappPhoneNumberId;
    const userId = inputData.userId || inputData.user_id;

    if (!chatbot_id) {
      return { success: false, output: inputData, error: 'chatbot_id is required' };
    }

    try {
      let expiresAt = null;
      if (duration_hours && duration_hours > 0) {
        expiresAt = new Date();
        expiresAt.setHours(expiresAt.getHours() + Number(duration_hours));
      }

      await ChatAssignment.findOneAndUpdate(
        {
          sender_number: senderNumber,
          receiver_number: recipientNumber,
          whatsapp_phone_number_id: whatsappPhoneNumberId
        },
        {
          chatbot_id,
          chatbot_expires_at: expiresAt,
          assigned_by: userId,
          status: 'assigned',
          is_solved: false
        },
        { upsert: true, returnDocument: 'after' }
      );

      console.log(`[assign_chatbot] Assigned chatbot ${chatbot_id} to ${senderNumber} (expires: ${expiresAt || 'never'})`);
      return { success: true, output: { ...inputData, chatbot_assigned_id: chatbot_id } };
    } catch (error) {
      console.error(`[assign_chatbot] Error:`, error);
      return { success: false, output: inputData, error: error.message };
    }
  }


  async executeSaveToGoogleSheetNode(node, inputData) {
    const { google_account_id, spreadsheet_id, sheet_name = 'Sheet1', column_mappings } = node.parameters || {};

    if (!google_account_id || !spreadsheet_id) {
      return { success: false, output: inputData, error: 'google_account_id and spreadsheet_id are required' };
    }

    try {
      const sheets = await getSheetsClient(google_account_id);

      const spreadsheet = await sheets.spreadsheets.get({
        spreadsheetId: spreadsheet_id
      });

      const sheetNames = spreadsheet.data.sheets.map(s => s.properties.title);
      console.log(`[google_sheet] Available sheets in ${spreadsheet_id}:`, sheetNames);

      const targetSheet = sheetNames.find(name => name.trim() === sheet_name.trim()) || sheetNames[0];
      console.log(`[google_sheet] Using sheet: "${targetSheet}" (Requested: "${sheet_name}")`);

      let rowValues = [];
      if (Array.isArray(column_mappings) && column_mappings.length > 0) {
        rowValues = column_mappings.map(m => this.processTemplateString(m.value || '', inputData));
      } else {
        rowValues = [
          inputData.contact?.name || '',
          inputData.senderNumber || '',
          new Date().toLocaleString()
        ];
      }

      await sheets.spreadsheets.values.append({
        spreadsheetId: spreadsheet_id,
        range: `'${targetSheet}'`,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [rowValues]
        }
      });

      return { success: true, output: { row_added: rowValues, sheet_used: targetSheet } };
    } catch (error) {
      console.error('Error saving to Google Sheet in automation:', error);
      await handleGoogleApiError(error, google_account_id);
      return { success: false, output: inputData, error: error.message };
    }
  }


  async executeCreateCalendarEventNode(node, inputData) {
    const { google_account_id, calendar_id = 'primary', summary, description, start_time, end_time } = node.parameters || {};

    console.log(`[google_calendar] Starting event creation for calendar: ${calendar_id}`);

    if (!google_account_id) {
      console.error('[google_calendar] Error: google_account_id is missing');
      return { success: false, output: inputData, error: 'google_account_id is required' };
    }

    try {
      const calendar = await getCalendarClient(google_account_id);

      const resolvedSummary = this.processTemplateString(summary || 'WhatsApp Scheduled Event', inputData);
      const resolvedDescription = this.processTemplateString(description || '', inputData);
      const resolvedStart = this.processTemplateString(start_time || new Date().toISOString(), inputData);

      console.log(`[google_calendar] Resolved Summary: "${resolvedSummary}"`);
      console.log(`[google_calendar] Resolved StartTime: "${resolvedStart}"`);

      let resolvedEnd = this.processTemplateString(end_time || '', inputData);
      if (!resolvedEnd) {
        const start = new Date(resolvedStart);
        start.setMinutes(start.getMinutes() + 30);
        resolvedEnd = start.toISOString();
      }

      const response = await calendar.events.insert({
        calendarId: calendar_id,
        requestBody: {
          summary: resolvedSummary,
          description: resolvedDescription,
          start: { dateTime: resolvedStart },
          end: { dateTime: resolvedEnd }
        }
      });

      console.log(`[google_calendar] Event created successfully: ${response.data.id}`);
      return { success: true, output: { event: response.data } };
    } catch (error) {
      console.error('[google_calendar] Error creating calendar event:', error.message);
      await handleGoogleApiError(error, google_account_id);
      return { success: false, output: inputData, error: error.message };
    }
  }

  async executeAppointmentFlowNode(node, flow, inputData, executionLog) {
    const { appointment_config_id } = node.parameters || {};

    if (!appointment_config_id) {
      return { success: false, output: inputData, error: 'appointment_config_id is required' };
    }

    try {
      await appointmentService.startConversationalFlow({
        userId: flow.user_id,
        contactId: inputData.contactId,
        configId: appointment_config_id,
        whatsappPhoneNumberId: inputData.whatsappPhoneNumberId,
        inputData: inputData
      });

      return { status: 'waiting', success: true, output: inputData };
    } catch (error) {
      console.error('Error executing appointment flow node:', error);
      return { success: false, output: inputData, error: error.message };
    }
  }
}

const automationEngine = new AutomationEngine();

export default automationEngine;
