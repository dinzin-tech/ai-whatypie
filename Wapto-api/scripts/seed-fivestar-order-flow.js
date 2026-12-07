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

export const FIVE_STAR_FLOW_NAME = 'Five Star WhatsApp Order Booking (No-AI)';

function conn(id, source, target, sourceHandle = 'src', targetHandle = 'tgt') {
  return { id, source, target, sourceHandle, targetHandle };
}

export function buildFiveStarOrderFlow(phoneDoc) {
  if (!phoneDoc || !phoneDoc._id || !phoneDoc.user_id) {
    throw new Error('Valid WhatsappPhoneNumber document with _id and user_id is required');
  }

  const phoneMongoId = phoneDoc._id.toString();
  const userId = phoneDoc.user_id?._id ? phoneDoc.user_id._id : phoneDoc.user_id;

  const nodes = [
    {
      id: 'trigger_greeting',
      type: 'trigger',
      name: 'Greeting / Order Trigger',
      position: { x: 80, y: 200 },
      parameters: {
        event_type: 'message_received',
        triggerType: 'on exact match',
        keywords: ['hi', 'hello', 'hlo', 'hii', 'hey', 'order', 'menu', 'start', 'restart']
      }
    },
    {
      id: 'filter_fivestar_phone',
      type: 'filter',
      name: 'Five Star Phone Guard',
      position: { x: 340, y: 200 },
      parameters: {
        label: 'Five Star Phone Filter',
        description: `Restricts flow strictly to phone ${phoneDoc.display_phone_number || phoneMongoId}`,
        filter_condition: {
          field: 'whatsappPhoneNumberId',
          operator: 'equals',
          value: phoneMongoId
        }
      }
    },
    {
      id: 'custom_fivestar_concierge',
      type: 'custom',
      name: 'Five Star Order Concierge (No-AI)',
      position: { x: 620, y: 200 },
      parameters: {
        label: 'Five Star Deterministic Concierge',
        description:
          'Single-turn stateful handler with full paginated menu, photos, recommendations, multi-item cart, and payment-gated Razorpay checkout.',
        custom_logic: 'fivestar_bot_turn',
        parameters: {}
      }
    }
  ];

  const connections = [
    conn('e_trig_filter', 'trigger_greeting', 'filter_fivestar_phone'),
    conn('e_filter_concierge', 'filter_fivestar_phone', 'custom_fivestar_concierge')
  ];

  return {
    name: FIVE_STAR_FLOW_NAME,
    description:
      'Deterministic single-turn WhatsApp ordering concierge for Five Star Chicken (all categories & items, converted item photos, Chef specials & add-on recommendations, multi-item cart, payment-gated Razorpay checkout & visual menu).',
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
            value: 'hi, hello, hlo, hii, hey, order, menu, start, restart'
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

export function resolveFiveStarPhone(phoneDocs, args = {}) {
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

  const exactFiveStarMatches = docs.filter((p) => {
    const digits = normalizeDigits(p.display_phone_number);
    return (
      String(p.phone_number_id || '').trim() === '1415694178296038' ||
      digits.endsWith('9886426278')
    );
  });
  if (exactFiveStarMatches.length > 0) {
    return exactFiveStarMatches;
  }

  return docs.filter((p) => {
    const digits = normalizeDigits(p.display_phone_number);
    const verified = String(p.verified_name || '');
    return (
      digits.endsWith('9886438778') ||
      /five\s*star/i.test(verified)
    );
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
  console.error('  node scripts/seed-fivestar-order-flow.js --phone-number-id=1415694178296038');
  console.error('  node scripts/seed-fivestar-order-flow.js --phone=919886426278');
  console.error('  node scripts/seed-fivestar-order-flow.js --email=<ACCOUNT_EMAIL>\n');
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  await connectDB();

  try {
    const allPhones = await WhatsappPhoneNumber.find({ deleted_at: null })
      .populate('user_id', 'name email')
      .lean();

    const matches = resolveFiveStarPhone(allPhones, args);

    if (matches.length !== 1) {
      console.error(
        `[seed-fivestar-order-flow] Expected exactly 1 matching WhatsappPhoneNumber, found ${matches.length}. Aborting without database changes.`
      );
      printAvailablePhones(allPhones);
      process.exitCode = 1;
      return;
    }

    const phoneDoc = matches[0];
    const userId = phoneDoc.user_id?._id || phoneDoc.user_id;
    const flowPayload = buildFiveStarOrderFlow(phoneDoc);

    let existingFlow = await AutomationFlow.findOne({
      user_id: userId,
      name: FIVE_STAR_FLOW_NAME,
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

    // Clear any legacy waiting AutomationExecutions from the old multi-node flow so they never intercept messages
    const cleared = await AutomationExecution.updateMany(
      { flow_id: existingFlow._id, status: 'waiting' },
      {
        $set: {
          status: 'cancelled',
          waiting_for_node_id: null,
          next_node_id: null,
          contact_identifier: null,
          completed_at: new Date(),
          error: 'Cleared on concierge flow upgrade'
        }
      }
    );

    automationCache.invalidateFlowCache(existingFlow._id.toString(), userId.toString());
    automationCache.clearUserCache(userId.toString());

    console.log(
      `[seed-fivestar-order-flow] Successfully ${action} "${FIVE_STAR_FLOW_NAME}"`
    );
    console.log(
      JSON.stringify(
        {
          action,
          flow_id: existingFlow._id.toString(),
          user_id: userId.toString(),
          user_email: phoneDoc.user_id?.email || null,
          whatsapp_phone_mongo_id: phoneDoc._id.toString(),
          phone_number_id: phoneDoc.phone_number_id,
          display_phone_number: phoneDoc.display_phone_number,
          verified_name: phoneDoc.verified_name || null,
          nodes_count: existingFlow.nodes.length,
          connections_count: existingFlow.connections.length,
          cleared_legacy_waiting_executions: cleared?.modifiedCount ?? 0
        },
        null,
        2
      )
    );
  } finally {
    await mongoose.disconnect();
  }
}

const isEntryScript =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryScript) {
  main().catch((err) => {
    console.error('[seed-fivestar-order-flow] Fatal error:', err);
    process.exit(1);
  });
}
