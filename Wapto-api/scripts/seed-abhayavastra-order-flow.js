import 'dotenv/config';
import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import {
  connectDB,
  AutomationFlow,
  AutomationExecution,
  WhatsappPhoneNumber
} from '../models/index.js';
import automationCache from '../utils/automation-cache.js';

export const ABHAYA_VASTRA_FLOW_NAME = 'Abhaya Vastra WhatsApp Order Booking (No-AI)';
export const ABHAYA_DEFAULT_PHONE_NUMBER_ID = '1278474762008845';
export const ABHAYA_DEFAULT_PHONE = '918217013567';
export const ABHAYA_DEFAULT_EMAIL = 'abhayavastra@gmail.com';

function conn(id, source, target, sourceHandle = 'src', targetHandle = 'tgt') {
  return { id, source, target, sourceHandle, targetHandle };
}

export function buildAbhayaVastraOrderFlow(phoneDoc) {
  if (!phoneDoc || !phoneDoc._id || !phoneDoc.user_id) {
    throw new Error('Valid WhatsappPhoneNumber document with _id and user_id is required');
  }

  const phoneMongoId = phoneDoc._id.toString();
  const userId = phoneDoc.user_id?._id ? phoneDoc.user_id._id : phoneDoc.user_id;

  const nodes = [
    {
      id: 'trigger_greeting',
      type: 'trigger',
      name: 'Greeting / Shop Trigger',
      position: { x: 80, y: 200 },
      parameters: {
        event_type: 'message_received',
        triggerType: 'on exact match',
        keywords: ['hi', 'hello', 'hlo', 'hii', 'hey', 'shop', 'order', 'menu', 'catalog', 'start', 'restart']
      }
    },
    {
      id: 'filter_abhaya_phone',
      type: 'filter',
      name: 'Abhaya Vastra Phone Guard',
      position: { x: 340, y: 200 },
      parameters: {
        label: 'Abhaya Vastra Phone Filter',
        description: `Restricts flow strictly to phone ${phoneDoc.display_phone_number || phoneMongoId}`,
        filter_condition: {
          field: 'whatsappPhoneNumberId',
          operator: 'equals',
          value: phoneMongoId
        }
      }
    },
    {
      id: 'custom_abhaya_concierge',
      type: 'custom',
      name: 'Abhaya Vastra Concierge (No-AI)',
      position: { x: 620, y: 200 },
      parameters: {
        label: 'Abhaya Vastra Deterministic Concierge',
        description:
          'Single-turn stateful WhatsApp e-commerce concierge with live catalog, converted product photos, color/size variant picker, multi-item bag, address capture, Razorpay checkout & Shiprocket order tracking.',
        custom_logic: 'abhayavastra_bot_turn',
        parameters: {}
      }
    }
  ];

  const connections = [
    conn('e_trig_filter', 'trigger_greeting', 'filter_abhaya_phone'),
    conn('e_filter_concierge', 'filter_abhaya_phone', 'custom_abhaya_concierge')
  ];

  return {
    name: ABHAYA_VASTRA_FLOW_NAME,
    description:
      'Deterministic single-turn WhatsApp shopping concierge for Abhaya Vastra (live catalog, WebP->JPEG photos, color & size variants, bestsellers & new arrivals, accessory cross-sell, Razorpay checkout & live order tracking).',
    user_id: userId,
    is_active: true,
    deleted_at: null,
    triggers: [
      {
        event_type: 'message_received',
        conditions: [
          {
            field: 'whatsappPhoneNumberId',
            operator: 'equals',
            value: phoneMongoId
          },
          {
            field: 'message',
            operator: 'equals_any',
            value: 'hi, hello, hlo, hii, hey, shop, order, menu, catalog, start, restart'
          }
        ]
      }
    ],
    nodes,
    connections,
    settings: {
      execution_timeout: 50000,
      max_executions: 1000,
      error_handling: 'stop',
      retry_attempts: 3
    }
  };
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      const val = token.slice(eqIndex + 1);
      args[key] = val;
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function normalizeDigits(val) {
  return String(val || '').replace(/\D/g, '');
}

export function resolveAbhayaPhone(phoneDocs, args = {}) {
  const docs = Array.isArray(phoneDocs) ? phoneDocs : [];

  if (args['phone-number-id']) {
    const targetId = String(args['phone-number-id']).trim();
    return docs.filter((p) => String(p.phone_number_id || '').trim() === targetId);
  }

  if (args.phone) {
    const raw = String(args.phone).trim();
    const digits = normalizeDigits(raw);
    return docs.filter((p) => {
      const display = String(p.display_phone_number || '').trim();
      const displayDigits = normalizeDigits(display);
      if (display === raw) return true;
      if (!digits) return false;
      return displayDigits === digits || (digits.length >= 10 && displayDigits.endsWith(digits));
    });
  }

  if (args.email) {
    const emailLower = String(args.email).trim().toLowerCase();
    return docs.filter((p) => String(p.user_id?.email || '').trim().toLowerCase() === emailLower);
  }

  const exactMatches = docs.filter((p) => {
    const digits = normalizeDigits(p.display_phone_number);
    return (
      String(p.phone_number_id || '').trim() === ABHAYA_DEFAULT_PHONE_NUMBER_ID ||
      digits.endsWith('8217013567')
    );
  });
  if (exactMatches.length > 0) {
    return exactMatches;
  }

  return docs.filter((p) => {
    const emailLower = String(p.user_id?.email || '').trim().toLowerCase();
    const verified = String(p.verified_name || '');
    return emailLower === ABHAYA_DEFAULT_EMAIL || /abhaya\s*vastra/i.test(verified);
  });
}

function printAvailablePhones(phoneDocs) {
  console.error('\nAvailable WhatsappPhoneNumber records:');
  if (!phoneDocs.length) {
    console.error('  (none found)');
    return;
  }
  for (const p of phoneDocs) {
    console.error(
      `  - _id=${p._id} | phone_number_id=${p.phone_number_id} | display_phone_number=${p.display_phone_number} | verified_name=${p.verified_name || '(none)'} | user_email=${p.user_id?.email || '(none)'}`
    );
  }
  console.error('\nRe-run with an explicit selector, e.g.:');
  console.error(`  node scripts/seed-abhayavastra-order-flow.js --phone-number-id=${ABHAYA_DEFAULT_PHONE_NUMBER_ID}`);
  console.error(`  node scripts/seed-abhayavastra-order-flow.js --phone=${ABHAYA_DEFAULT_PHONE}`);
  console.error(`  node scripts/seed-abhayavastra-order-flow.js --email=${ABHAYA_DEFAULT_EMAIL}\n`);
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  await connectDB();

  try {
    const allPhones = await WhatsappPhoneNumber.find({ deleted_at: null })
      .populate('user_id', 'name email')
      .lean();

    const matches = resolveAbhayaPhone(allPhones, args);

    if (matches.length !== 1) {
      console.error(
        `[seed-abhayavastra-order-flow] Expected exactly 1 matching WhatsappPhoneNumber, found ${matches.length}. Aborting without database changes.`
      );
      printAvailablePhones(allPhones);
      process.exitCode = 1;
      return;
    }

    const phoneDoc = matches[0];
    const userId = phoneDoc.user_id?._id || phoneDoc.user_id;
    const flowPayload = buildAbhayaVastraOrderFlow(phoneDoc);

    let existingFlow = await AutomationFlow.findOne({
      user_id: userId,
      name: ABHAYA_VASTRA_FLOW_NAME,
      deleted_at: null
    });

    let action;
    if (existingFlow) {
      existingFlow.description = flowPayload.description;
      existingFlow.is_active = true;
      existingFlow.deleted_at = null;
      existingFlow.triggers = flowPayload.triggers;
      existingFlow.nodes = flowPayload.nodes;
      existingFlow.connections = flowPayload.connections;
      existingFlow.settings = flowPayload.settings;
      await existingFlow.save();
      action = 'updated';
    } else {
      existingFlow = await AutomationFlow.create(flowPayload);
      action = 'created';
    }

    const cleared = await AutomationExecution.updateMany(
      {
        status: 'waiting',
        $or: [
          { flow_id: existingFlow._id },
          { user_id: userId, 'input_data.whatsappPhoneNumberId': phoneDoc._id.toString() }
        ]
      },
      {
        $set: {
          status: 'cancelled',
          completed_at: new Date(),
          error_message: 'Replaced by Abhaya Vastra single-turn concierge flow'
        }
      }
    );

    automationCache.clearUserCache(userId.toString());
    automationCache.deleteFlow(existingFlow._id.toString());

    console.log(`[seed-abhayavastra-order-flow] ${action.toUpperCase()} flow successfully!`);
    console.log(`  flow_id:            ${existingFlow._id}`);
    console.log(`  flow_name:          ${existingFlow.name}`);
    console.log(`  user_id:            ${userId} (${phoneDoc.user_id?.email || 'no-email'})`);
    console.log(`  phone_mongo_id:     ${phoneDoc._id}`);
    console.log(`  phone_number_id:    ${phoneDoc.phone_number_id}`);
    console.log(`  display_phone:      ${phoneDoc.display_phone_number}`);
    console.log(`  cancelled_waiting:  ${cleared?.modifiedCount ?? 0}`);
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectRun =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  main().catch((err) => {
    console.error('[seed-abhayavastra-order-flow] Failed:', err);
    process.exit(1);
  });
}
