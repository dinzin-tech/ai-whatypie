import 'dotenv/config';
import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import {
  connectDB,
  AutomationFlow,
  AutomationExecution,
  WhatsappPhoneNumber,
  JathreConfig,
  JathreVolunteer,
  JathreLocation
} from '../models/index.js';
import automationCache from '../utils/automation-cache.js';

export const JATHRE_FLOW_NAME = 'Jathre Sahayaka – Visitor Assistance (Bilingual)';
export const JATHRE_DEFAULT_PHONE_NUMBER_ID = process.env.JATHRE_PHONE_NUMBER_ID || '772106959316644';
export const JATHRE_DEFAULT_PHONE = process.env.JATHRE_PHONE_NUMBER || '917411001943';

function conn(id, source, target, sourceHandle = 'src', targetHandle = 'tgt') {
  return { id, source, target, sourceHandle, targetHandle };
}

export function buildJathreSahayakaFlow(phoneDoc) {
  if (!phoneDoc || !phoneDoc._id || !phoneDoc.user_id) {
    throw new Error('Valid WhatsappPhoneNumber document with _id and user_id is required');
  }

  const phoneMongoId = phoneDoc._id.toString();
  const userId = phoneDoc.user_id?._id ? phoneDoc.user_id._id : phoneDoc.user_id;

  const nodes = [
    {
      id: 'trigger_jathre_entry',
      type: 'trigger',
      name: 'Jathre Visitor Message Trigger',
      position: { x: 80, y: 200 },
      parameters: {
        event_type: 'message_received',
        triggerType: 'any',
        keywords: ['hi', 'hello', 'help', 'jathre', 'namaskara', 'ನಮಸ್ಕಾರ', 'ಸಹಾಯ']
      }
    },
    {
      id: 'filter_jathre_phone',
      type: 'filter',
      name: 'Jathre Phone Guard',
      position: { x: 340, y: 200 },
      parameters: {
        label: 'Jathre WhatsApp Number Filter',
        description: `Routes messages for ${phoneDoc.display_phone_number || phoneMongoId}`,
        filter_condition: {
          field: 'whatsappPhoneNumberId',
          operator: 'equals',
          value: phoneMongoId
        }
      }
    },
    {
      id: 'custom_jathre_bot',
      type: 'custom',
      name: 'Jathre Sahayaka Bilingual Concierge',
      position: { x: 640, y: 200 },
      parameters: {
        label: 'Jathre Sahayaka State Machine',
        description:
          'Bilingual (Kannada/English) visitor assistance: complaints, Lost & Found, CRITICAL Missing Person escalation, medical liaison, verified locations, parking, ticket tracking, and volunteer handover.',
        custom_logic: 'jathre_bot_turn',
        parameters: {}
      }
    }
  ];

  const connections = [
    conn('e_trig_filter', 'trigger_jathre_entry', 'filter_jathre_phone'),
    conn('e_filter_jathre', 'filter_jathre_phone', 'custom_jathre_bot')
  ];

  return {
    name: JATHRE_FLOW_NAME,
    description:
      'Complete WhatsApp visitor assistance flow for Nelamangala Kadlekai Jathre (Kannada & English).',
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
          }
        ]
      }
    ],
    nodes,
    connections,
    settings: {
      execution_timeout: 50000,
      max_executions: 5000,
      error_handling: 'stop',
      retry_attempts: 2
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
      args[token.slice(2, eqIndex)] = token.slice(eqIndex + 1);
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

export function resolveJathrePhone(phoneDocs, args = {}) {
  const docs = Array.isArray(phoneDocs) ? phoneDocs : [];

  if (args['phone-number-id']) {
    const targetId = String(args['phone-number-id']).trim();
    return docs.filter((p) => String(p.phone_number_id || '').trim() === targetId);
  }

  if (args.phone) {
    const raw = String(args.phone).trim();
    const digits = normalizeDigits(raw);
    return docs.filter((p) => {
      const displayDigits = normalizeDigits(p.display_phone_number);
      return String(p.display_phone_number || '').trim() === raw ||
        (digits && (displayDigits === digits || (digits.length >= 10 && displayDigits.endsWith(digits))));
    });
  }

  if (args.email) {
    const emailLower = String(args.email).trim().toLowerCase();
    return docs.filter((p) => String(p.user_id?.email || '').trim().toLowerCase() === emailLower);
  }

  const defaultSuffix = normalizeDigits(JATHRE_DEFAULT_PHONE).slice(-10);
  const exactMatches = docs.filter((p) => {
    const digits = normalizeDigits(p.display_phone_number);
    return (
      String(p.phone_number_id || '').trim() === JATHRE_DEFAULT_PHONE_NUMBER_ID ||
      (defaultSuffix && digits.endsWith(defaultSuffix))
    );
  });
  return exactMatches;
}

async function seedDevelopmentData(userId) {
  if (process.env.NODE_ENV === 'production') {
    console.warn('[SeedJathre] Skipping dev sample seed in production.');
    return;
  }

  const sampleVolunteers = [
    { volunteer_id: 'VOL-001', name: 'Raghavendra K', phone: '919900000001', team: 'Operations Manager', role: 'Operations Manager' },
    { volunteer_id: 'VOL-002', name: 'Lakshmi N', phone: '919900000002', team: 'Emergency Response Liaison', role: 'Emergency Liaison' },
    { volunteer_id: 'VOL-003', name: 'Mahesh S', phone: '919900000003', team: 'Medical Liaison', role: 'Medical Liaison' },
    { volunteer_id: 'VOL-004', name: 'Anitha R', phone: '919900000004', team: 'Sanitation Team', role: 'Team Lead' },
    { volunteer_id: 'VOL-005', name: 'Prakash B', phone: '919900000005', team: 'Lost & Found Team', role: 'Volunteer' },
    { volunteer_id: 'VOL-006', name: 'Divya M', phone: '919900000006', team: 'General Support Team', role: 'Volunteer' },
    { volunteer_id: 'VOL-007', name: 'Charan V', phone: '919900000007', team: 'Community Admin', role: 'Community Admin' }
  ];

  for (const v of sampleVolunteers) {
    await JathreVolunteer.findOneAndUpdate(
      { user_id: userId, volunteer_id: v.volunteer_id },
      { $setOnInsert: { ...v, user_id: userId, availability: 'available', active: true } },
      { upsert: true }
    );
  }

  const sampleLocations = [
    {
      name: 'Main Helpdesk Counter (Unverified Draft)',
      name_kn: 'ಮುಖ್ಯ ಸಹಾಯ ಕೇಂದ್ರ (ಪರಿಶೀಲಿಸದ ಕರಡು)',
      category: 'helpdesk',
      description: 'Organizer confirmation pending before publishing to visitors.',
      landmark: 'Nelamangala Town Center',
      latitude: 13.0998,
      longitude: 77.3924,
      verified: false
    }
  ];

  for (const loc of sampleLocations) {
    await JathreLocation.findOneAndUpdate(
      { user_id: userId, name: loc.name },
      { $setOnInsert: { ...loc, user_id: userId } },
      { upsert: true }
    );
  }
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const devSeed = Boolean(args['dev-seed']);
  await connectDB();

  try {
    const allPhones = await WhatsappPhoneNumber.find({ deleted_at: null })
      .populate('user_id', 'name email')
      .lean();

    const matches = resolveJathrePhone(allPhones, args);
    if (matches.length !== 1) {
      console.error(
        `[seed-jathre-flow] Expected exactly 1 matching WhatsappPhoneNumber (target phone_number_id=${JATHRE_DEFAULT_PHONE_NUMBER_ID}, phone=+${JATHRE_DEFAULT_PHONE}), found ${matches.length}.`
      );
      for (const p of allPhones) {
        console.error(`  - _id=${p._id} | phone_number_id=${p.phone_number_id} | display=${p.display_phone_number} | email=${p.user_id?.email || '(none)'}`);
      }
      process.exitCode = 1;
      return;
    }

    const phoneDoc = matches[0];
    const userId = phoneDoc.user_id?._id || phoneDoc.user_id;
    const flowPayload = buildJathreSahayakaFlow(phoneDoc);

    const flow = await AutomationFlow.findOneAndUpdate(
      { user_id: userId, name: JATHRE_FLOW_NAME, deleted_at: null },
      { $set: flowPayload },
      { upsert: true, returnDocument: 'after' }
    ).lean();

    await JathreConfig.findOneAndUpdate(
      { user_id: userId },
      {
        $set: {
          whatsapp_phone_number_id: phoneDoc._id,
          configured_whatsapp_number: phoneDoc.display_phone_number || `+${JATHRE_DEFAULT_PHONE}`,
          is_active: true
        }
      },
      { upsert: true }
    );

    await AutomationExecution.updateMany(
      {
        status: 'waiting',
        user_id: userId,
        'input_data.whatsappPhoneNumberId': phoneDoc._id.toString()
      },
      {
        $set: {
          status: 'cancelled',
          completed_at: new Date(),
          error: 'Replaced by Jathre Sahayaka bilingual concierge flow'
        }
      }
    );

    if (devSeed) {
      await seedDevelopmentData(userId);
    }

    automationCache.clearUserCache(String(userId));
    if (flow?._id) {
      automationCache.deleteFlow(flow._id.toString());
    }
    console.log(`[seed-jathre-flow] Bound Jathre Sahayaka flow ${flow?._id} to ${phoneDoc.display_phone_number} (phone_number_id=${phoneDoc.phone_number_id})`);
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('[seed-jathre-flow] Failed:', err);
    process.exit(1);
  });
}
