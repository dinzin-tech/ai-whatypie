import assert from 'node:assert';
import test from 'node:test';

process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jathre_test_jwt_secret';

const {
  Contact,
  Message,
  WhatsappPhoneNumber,
  User,
  WabaConfiguration,
  ChatAssignment,
  ChatNote,
  Tag,
  ContactTag,
  WorkingHours,
  MessageBot,
  AutomationFlow,
  JathreIncident,
  JathreIncidentLog,
  JathreVolunteer,
  JathreLocation,
  JathreBotSession,
  JathreConfig,
  JathreCounter,
  CustomField
} = await import('../models/index.js');

const { default: jathreBotService } = await import('../services/jathre-bot.service.js');
const { default: jathreTicketService } = await import('../services/jathre-ticket.service.js');
const { default: jathreConfigService } = await import('../services/jathre-config.service.js');
const { default: unifiedWhatsAppService } = await import('../services/whatsapp/unified-whatsapp.service.js');
const { handleIncomingMessage } = await import('../controllers/whatsapp-webhook.controller.js');
const { getIncidentDetail, listIncidents, upsertLocation, getIncidentMapPoints, upsertAccessAccount, checkStorageBucket } = await import('../controllers/jathre.controller.js');
const { Role, Team, Setting } = await import('../models/index.js');
const { getPublicInit, getPublicLocations, createPublicIncident, checkPublicTicketStatus } = await import('../controllers/jathre-public.controller.js');
const { getWorkspaces } = await import('../controllers/workspace.controller.js');
const { Workspace, WhatsappWaba } = await import('../models/index.js');
const { resolveDepartment } = await import('../services/jathre-ticket.service.js');
const { default: AWSStorage } = await import('../utils/aws-storage.js');
const { buildJathreSahayakaFlow, resolveJathrePhone } = await import('../scripts/seed-jathre-flow.js');
const { default: automationEngine } = await import('../utils/automation-engine.js');
const { default: automationCache } = await import('../utils/automation-cache.js');
const { AutomationExecution } = await import('../models/index.js');
const { MISSING_PERSON_MANDATORY_NOTICE, AI_UNAVAILABLE_MESSAGE, MAIN_MENU_LIST_ITEMS, PROBLEM_CATEGORIES, LOCATION_CATEGORIES } = await import('../services/jathre-i18n.service.js');
const { parseIncomingMessage } = await import('../utils/whatsapp-message-handler.js');
const { enqueueOutboundRetry, __clearInProcessRetryTimersForTests, __closeOutboundQueueForTests } = await import('../queues/whatsapp-outbound-queue.js');
const BusinessAPIProvider = (await import('../services/whatsapp/providers/business-api.provider.js')).default;
const BaileysProvider = (await import('../services/whatsapp/providers/baileys.provider.js')).default;

function stubMethod(target, key, impl) {
  const original = target[key];
  target[key] = impl;
  return () => {
    target[key] = original;
  };
}

function makeQueryMock(result) {
  const query = {
    select() { return query; },
    populate() { return query; },
    sort() { return query; },
    skip() { return query; },
    limit() { return query; },
    lean() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); }
  };
  return query;
}

function makeInMemoryHarness() {
  const state = {
    sessions: new Map(),
    contacts: new Map(),
    incidents: [],
    logs: [],
    volunteers: [],
    locations: [],
    chatNotes: [],
    chatAssignments: [],
    messagesSent: [],
    counterSeq: 0,
    configs: new Map()
  };

  const userId = '507f1f77bcf86cd799439801';
  const phoneMongoId = '507f1f77bcf86cd799439802';
  const phoneDoc = {
    _id: phoneMongoId,
    user_id: userId,
    phone_number_id: 'pn_jathre_1',
    display_phone_number: '919999999999',
    verified_name: 'Jathre Sahayaka Helpdesk',
    is_active: true,
    waba_id: {
      _id: '507f1f77bcf86cd799439803',
      access_token: 'tok_jathre_test',
      provider: 'business_api',
      is_active: true,
      webhook_subscription_status: 'subscribed'
    }
  };

  const restores = [];

  restores.push(stubMethod(WhatsappPhoneNumber, 'findById', () => makeQueryMock(phoneDoc)));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock(phoneDoc)));

  restores.push(stubMethod(CustomField, 'findOneAndUpdate', async () => ({ name: 'language' })));

  restores.push(stubMethod(JathreConfig, 'findOne', (q) => {
    const cfg = state.configs.get(String(q?.user_id || userId)) || {
      _id: 'cfg_1',
      user_id: userId,
      whatsapp_phone_number_id: phoneMongoId,
      configured_whatsapp_number: '919999999999',
      connection_tested: false,
      retention_days: 7,
      ai_enabled: false,
      save: async function () {
        state.configs.set(String(this.user_id), this);
        return this;
      }
    };
    return makeQueryMock(cfg);
  }));
  restores.push(stubMethod(JathreConfig, 'create', async (doc) => {
    const cfg = {
      _id: 'cfg_1',
      ...doc,
      save: async function () {
        state.configs.set(String(this.user_id), this);
        return this;
      }
    };
    state.configs.set(String(doc.user_id), cfg);
    return cfg;
  }));

  restores.push(stubMethod(JathreCounter, 'findOneAndUpdate', async () => {
    state.counterSeq += 1;
    return { _id: 'JSH-20261223', seq: state.counterSeq };
  }));

  const makeContactObj = (phone, id) => {
    const obj = {
      _id: id,
      phone_number: phone,
      name: phone,
      custom_fields: new Map(),
      metadata: {},
      markModified() {},
      save: async function () {
        state.contacts.set(String(this._id), this);
        return this;
      }
    };
    state.contacts.set(String(id), obj);
    return obj;
  };

  restores.push(stubMethod(Contact, 'findById', (id) => makeQueryMock(state.contacts.get(String(id)) || null)));

  restores.push(stubMethod(JathreBotSession, 'findOne', (q) => {
    const doc = state.sessions.get(q.session_key) || null;
    return makeQueryMock(doc);
  }));
  restores.push(stubMethod(JathreBotSession, 'create', async (doc) => {
    const obj = {
      ...doc,
      save: async function () {
        state.sessions.set(this.session_key, this);
        return this;
      }
    };
    state.sessions.set(doc.session_key, obj);
    return obj;
  }));

  restores.push(stubMethod(JathreVolunteer, 'findOne', (q) => {
    const matches = state.volunteers
      .filter((v) =>
        String(v.user_id) === String(q.user_id) &&
        (!q.team || v.team === q.team) &&
        (q.active === undefined || v.active === q.active) &&
        (!q.availability || v.availability === q.availability) &&
        !v.deleted_at
      )
      .sort((a, b) => (a.assigned_ticket_count || 0) - (b.assigned_ticket_count || 0));
    return makeQueryMock(matches[0] || null);
  }));
  restores.push(stubMethod(JathreVolunteer, 'find', (q) => {
    const teams = q.team?.$in || (q.team ? [q.team] : null);
    const matches = state.volunteers.filter((v) =>
      String(v.user_id) === String(q.user_id) &&
      (!teams || teams.includes(v.team)) &&
      (q.active === undefined || v.active === q.active) &&
      !v.deleted_at
    );
    return makeQueryMock(matches);
  }));
  restores.push(stubMethod(JathreVolunteer, 'updateOne', async (q, update) => {
    const v = state.volunteers.find((item) => String(item._id) === String(q._id));
    if (v && update?.$inc?.assigned_ticket_count) {
      v.assigned_ticket_count = (v.assigned_ticket_count || 0) + update.$inc.assigned_ticket_count;
    }
    if (v && update?.$set?.last_assigned_at) {
      v.last_assigned_at = update.$set.last_assigned_at;
    }
    return { modifiedCount: v ? 1 : 0 };
  }));

  restores.push(stubMethod(JathreIncident, 'findOne', (q) => {
    const match = state.incidents.find((inc) => {
      if (q.ticket_id && inc.ticket_id !== q.ticket_id) return false;
      if (q._id && String(inc._id) !== String(q._id)) return false;
      if (q.duplicate_hash && inc.duplicate_hash !== q.duplicate_hash) return false;
      if (q.user_id && String(inc.user_id) !== String(q.user_id)) return false;
      return !inc.deleted_at;
    });
    return makeQueryMock(match || null);
  }));
  restores.push(stubMethod(JathreIncident, 'create', async (doc) => {
    const created = {
      _id: `inc_${state.incidents.length + 1}`,
      created_at: new Date(),
      updated_at: new Date(),
      internal_notes: [],
      ...doc,
      save: async function () {
        this.updated_at = new Date();
        return this;
      }
    };
    state.incidents.push(created);
    return created;
  }));

  restores.push(stubMethod(JathreIncidentLog, 'create', async (doc) => {
    const log = { _id: `log_${state.logs.length + 1}`, ...doc };
    state.logs.push(log);
    return log;
  }));
  restores.push(stubMethod(JathreIncidentLog, 'find', (q) => {
    const rows = state.logs.filter((l) => String(l.incident_id) === String(q.incident_id));
    return makeQueryMock(rows);
  }));

  restores.push(stubMethod(JathreLocation, 'find', (q) => {
    const rows = state.locations.filter((loc) =>
      String(loc.user_id) === String(q.user_id) &&
      (!q.category || loc.category === q.category) &&
      (q.verified === undefined || loc.verified === q.verified) &&
      !loc.deleted_at
    );
    return makeQueryMock(rows);
  }));

  restores.push(stubMethod(ChatNote, 'create', async (doc) => {
    state.chatNotes.push(doc);
    return doc;
  }));
  restores.push(stubMethod(Tag, 'findOne', async () => ({ _id: 'tag_1', label: 'JATHRE' })));
  restores.push(stubMethod(ContactTag, 'findOneAndUpdate', async () => ({})));
  restores.push(stubMethod(ChatAssignment, 'findOneAndUpdate', async (q, u) => {
    state.chatAssignments.push({ q, u });
    return {};
  }));
  restores.push(stubMethod(Contact, 'updateOne', async () => ({})));

  restores.push(stubMethod(unifiedWhatsAppService, 'sendMessage', async (_u, params) => {
    state.messagesSent.push(params);
    return { success: true, messageId: `out_${state.messagesSent.length}` };
  }));

  const sendVisitorTurn = async ({ phone, contactId, message = '', interactiveId = null, messagePayload = null }) => {
    const contact = state.contacts.get(String(contactId)) || makeContactObj(phone, contactId);
    return jathreBotService.handleTurn({
      event_type: 'message_received',
      message,
      interactive_id: interactiveId,
      messagePayload,
      senderNumber: phone,
      recipientNumber: phoneDoc.display_phone_number,
      userId,
      contactId: contact._id,
      contact,
      whatsappPhoneNumberId: phoneMongoId
    });
  };

  const cleanup = () => {
    jathreBotService.clearCaches();
    restores.reverse().forEach((fn) => fn());
  };

  return { state, userId, phoneMongoId, phoneDoc, makeContactObj, sendVisitorTurn, cleanup };
}

test('Cases 1-7: HI entry, Kannada & English language persistence, Garbage & Water reports with photo and GPS location', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  h.state.volunteers.push({
    _id: 'vol_san_1',
    volunteer_id: 'VOL-004',
    user_id: h.userId,
    name: 'Anitha R',
    phone: '919900000004',
    team: 'Sanitation Team',
    role: 'Team Lead',
    availability: 'available',
    active: true,
    assigned_ticket_count: 0
  });

  // Case 1: Visitor sends HI
  const r1 = await h.sendVisitorTurn({ phone: '919800000001', contactId: 'c_1', message: 'HI' });
  assert.strictEqual(r1.action, 'welcome_language_prompt');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('Welcome to Nelamangala Kadlekai Jathre'));

  // Case 2: Visitor selects Kannada (1) and it is stored in contact.custom_fields['language']
  const r2 = await h.sendVisitorTurn({ phone: '919800000001', contactId: 'c_1', message: '1' });
  assert.strictEqual(r2.action, 'language_selected');
  assert.strictEqual(r2.language, 'kn');
  assert.strictEqual(h.state.contacts.get('c_1').custom_fields.get('language'), 'Kannada');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('ನಿಮಗೆ ಯಾವ ಸಹಾಯ ಬೇಕಾಗಿದೆ?'));

  // Case 3: Another visitor sends HI and selects English (2)
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: 'HI' });
  const r3 = await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '2' });
  assert.strictEqual(r3.language, 'en');
  assert.strictEqual(h.state.contacts.get('c_2').custom_fields.get('language'), 'English');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('How can we help you today?'));

  // Subsequent conversation remembers language automatically
  const rRemember = await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: 'HELLO' });
  assert.strictEqual(rRemember.action, 'main_menu');

  // Case 4, 6, 7: Visitor reports Garbage + GPS Location + Photo upload
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '1' }); // Report a Problem
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '1' }); // Garbage / Cleanliness
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: 'Overflowing bin near food stalls' });
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: 'Food Stall Lane 2' });
  // Case 7: Share GPS location
  await h.sendVisitorTurn({
    phone: '919800000002',
    contactId: 'c_2',
    messagePayload: { messageContext: { type: 'location', location: { latitude: 13.1012, longitude: 77.3915 } } }
  });
  // Case 6: Upload photograph
  await h.sendVisitorTurn({
    phone: '919800000002',
    contactId: 'c_2',
    messagePayload: { file_url: '/uploads/whatsapp/image/garbage.jpg' }
  });
  // Immediate danger -> No
  const rGarbage = await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '2' });
  assert.strictEqual(rGarbage.action, 'prob_created');
  const garbageTicket = h.state.incidents.find((i) => i.ticket_id === rGarbage.ticket_id);
  assert.ok(garbageTicket);
  assert.match(garbageTicket.ticket_id, /^JSH-\d{8}-\d{4}$/);
  assert.strictEqual(garbageTicket.category, 'SANITATION');
  assert.strictEqual(garbageTicket.assigned_team, 'Sanitation Team');
  assert.strictEqual(garbageTicket.latitude, 13.1012);
  assert.strictEqual(garbageTicket.longitude, 77.3915);
  assert.strictEqual(garbageTicket.photo_url, '/uploads/whatsapp/image/garbage.jpg');
  assert.strictEqual(garbageTicket.status, 'ASSIGNED');

  // Case 5: Visitor reports Drinking Water shortage
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '1' });
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '2' }); // Drinking Water
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: 'Water tanker empty' });
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: 'North Gate' });
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', interactiveId: 'js:prob:skip_gps' });
  await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', interactiveId: 'js:prob:skip_photo' });
  const rWater = await h.sendVisitorTurn({ phone: '919800000002', contactId: 'c_2', message: '2' });
  const waterTicket = h.state.incidents.find((i) => i.ticket_id === rWater.ticket_id);
  assert.strictEqual(waterTicket.category, 'DRINKING_WATER');
  assert.strictEqual(waterTicket.assigned_team, 'Sanitation Team');
});

test('Cases 8 & 9: Lost & Found belongings workflows', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  h.state.volunteers.push({
    _id: 'vol_lf_1',
    volunteer_id: 'VOL-005',
    user_id: h.userId,
    name: 'Prakash B',
    phone: '919900000005',
    team: 'Lost & Found Team',
    availability: 'available',
    active: true,
    assigned_ticket_count: 0
  });

  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '2' });

  // Case 8: Lost belongings
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '1' }); // Lost
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Leather Backpack' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Bag' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Black' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Has water bottle in side pocket' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Near Temple Steps' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '2:30 PM' });
  const rLost = await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', interactiveId: 'js:lf:skip_contact' });
  assert.strictEqual(rLost.action, 'lf_created');
  const lostTicket = h.state.incidents.find((i) => i.ticket_id === rLost.ticket_id);
  assert.strictEqual(lostTicket.category, 'LOST_ITEM');
  assert.strictEqual(lostTicket.assigned_team, 'Lost & Found Team');

  // Case 9: Found belongings
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '2' }); // Found
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Silver Keychain' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Set of 3 house keys' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Parking Area B' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', interactiveId: 'js:lf:skip_photo' });
  await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: '1' }); // Handed over: Yes
  const rFound = await h.sendVisitorTurn({ phone: '919800000003', contactId: 'c_3', message: 'Helpdesk Booth 1' });
  const foundTicket = h.state.incidents.find((i) => i.ticket_id === rFound.ticket_id);
  assert.strictEqual(foundTicket.category, 'FOUND_ITEM');
  assert.strictEqual(foundTicket.metadata.handed_over, true);
  assert.strictEqual(foundTicket.metadata.handover_location, 'Helpdesk Booth 1');
});

test('Cases 10 & 18: Missing child CRITICAL priority, immediate escalation, 112 notice, and audit trail', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  h.state.volunteers.push(
    { _id: 'v_ops', volunteer_id: 'VOL-001', user_id: h.userId, name: 'Ops Mgr', phone: '919900000001', team: 'Operations Manager', availability: 'available', active: true },
    { _id: 'v_emg', volunteer_id: 'VOL-002', user_id: h.userId, name: 'Emerg Liaison', phone: '919900000002', team: 'Emergency Response Liaison', availability: 'available', active: true }
  );

  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: '2' }); // English

  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: '3' }); // Missing Person / Child
  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: 'Aarav' });
  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: '6 years' });
  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: 'Blue T-shirt and shorts' });
  await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: 'Near Toy Stalls' });
  const rMp = await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: '919800000004' });

  assert.strictEqual(rMp.action, 'mp_escalated');
  const mpTicket = h.state.incidents.find((i) => i.ticket_id === rMp.ticket_id);
  assert.strictEqual(mpTicket.priority, 'CRITICAL');
  assert.strictEqual(mpTicket.status, 'ESCALATED');
  assert.strictEqual(mpTicket.is_restricted, true);
  assert.strictEqual(mpTicket.assigned_team, 'Emergency Response Liaison');

  const lastBotMsg = h.state.messagesSent.at(-1).messageText;
  assert.ok(lastBotMsg.includes(MISSING_PERSON_MANDATORY_NOTICE));
  assert.ok(lastBotMsg.includes('112'));

  // Verify responder notification & audit trail logged
  const notifLog = h.state.logs.find((l) => l.ticket_id === mpTicket.ticket_id && l.action === 'RESPONDER_NOTIFICATION');
  assert.ok(notifLog);
  assert.ok(notifLog.metadata.notified_teams.includes('Operations Manager'));
  assert.ok(notifLog.metadata.notified_teams.includes('Emergency Response Liaison'));

  // AI/Bot must stay paused during critical human handover
  const msgCountBefore = h.state.messagesSent.length;
  const rAfter = await h.sendVisitorTurn({ phone: '919800000004', contactId: 'c_4', message: 'Any update?' });
  assert.strictEqual(rAfter.action, 'human_handover_paused');
  assert.strictEqual(h.state.messagesSent.length, msgCountBefore);
});

test('Case 11: Medical assistance emergency escalation + 112 notice', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  h.state.volunteers.push({
    _id: 'v_med',
    volunteer_id: 'VOL-003',
    user_id: h.userId,
    name: 'Mahesh S',
    phone: '919900000003',
    team: 'Medical Liaison',
    availability: 'available',
    active: true
  });

  await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: '5' }); // Medical
  await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: 'Person fainted' });
  await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: 'East Exit' });
  await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: 'Opposite Bus Stand' });
  const rMed = await h.sendVisitorTurn({ phone: '919800000005', contactId: 'c_5', message: '1' }); // Emergency Yes

  assert.strictEqual(rMed.action, 'med_escalated');
  const ticket = h.state.incidents.find((i) => i.ticket_id === rMed.ticket_id);
  assert.strictEqual(ticket.category, 'MEDICAL');
  assert.strictEqual(ticket.priority, 'CRITICAL');
  assert.strictEqual(ticket.status, 'ESCALATED');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('112'));
});

test('Case 12: Parking information (verified only vs unverified handover)', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: '2' });

  // Unverified parking only -> must NOT show unverified parking; transfers to General Support Team
  h.state.locations.push({
    _id: 'loc_unver',
    user_id: h.userId,
    name: 'Unverified Lot',
    category: 'parking',
    verified: false
  });

  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: '6' });
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: '2' }); // Car
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: 'Main Road' });
  const rUnver = await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: 'Where to park?' });
  assert.strictEqual(rUnver.action, 'park_unverified_handover');

  // Return to menu and test with verified parking
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: 'MENU' });
  h.state.locations.push({
    _id: 'loc_ver',
    user_id: h.userId,
    name: 'Town Ground Parking',
    category: 'parking',
    landmark: 'BH Road',
    latitude: 13.099,
    longitude: 77.392,
    verified: true
  });
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: '6' });
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: 'BH Road' });
  const rVer = await h.sendVisitorTurn({ phone: '919800000006', contactId: 'c_6', message: 'Car parking' });
  assert.strictEqual(rVer.action, 'park_displayed');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('Town Ground Parking'));
  assert.ok(!h.state.messagesSent.at(-1).messageText.includes('Unverified Lot'));
});

test('Cases 13 & 14: Ticket status check (own ticket, other visitor ticket isolation, invalid ticket ID)', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  h.state.incidents.push({
    _id: 'inc_own',
    ticket_id: 'JSH-20261223-0042',
    user_id: h.userId,
    whatsapp_number: '919800000007',
    category: 'SANITATION',
    status: 'IN_PROGRESS',
    public_resolution_message: 'Cleaning crew dispatched',
    created_at: new Date(),
    updated_at: new Date()
  });

  await h.sendVisitorTurn({ phone: '919800000007', contactId: 'c_7', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000007', contactId: 'c_7', message: '2' });

  // Case 14: Invalid ticket ID
  await h.sendVisitorTurn({ phone: '919800000007', contactId: 'c_7', message: '8' });
  const rInvalid = await h.sendVisitorTurn({ phone: '919800000007', contactId: 'c_7', message: 'INVALID-123' });
  assert.strictEqual(rInvalid.action, 'status_invalid_format');

  // Case 13a: Owner checks valid ticket
  const rValid = await h.sendVisitorTurn({ phone: '919800000007', contactId: 'c_7', message: 'JSH-20261223-0042' });
  assert.strictEqual(rValid.action, 'status_displayed');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('Cleaning crew dispatched'));

  // Case 13b: Different visitor tries to check c_7's ticket — must NOT reveal details!
  await h.sendVisitorTurn({ phone: '919800000099', contactId: 'c_99', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000099', contactId: 'c_99', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000099', contactId: 'c_99', message: '8' });
  const rOther = await h.sendVisitorTurn({ phone: '919800000099', contactId: 'c_99', message: 'JSH-20261223-0042' });
  assert.strictEqual(rOther.action, 'status_not_found_or_unauthorized');
  assert.ok(!h.state.messagesSent.at(-1).messageText.includes('Cleaning crew dispatched'));
});

test('Cases 15 & 16: Human volunteer handover, AI restriction, and No Volunteer Available escalation', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  // Add only an unavailable volunteer for Sanitation Team -> Case 16
  h.state.volunteers.push({
    _id: 'vol_busy',
    volunteer_id: 'VOL-010',
    user_id: h.userId,
    name: 'Busy Volunteer',
    phone: '919900000010',
    team: 'Sanitation Team',
    availability: 'busy',
    active: true
  });

  const ticketRes = await jathreTicketService.createIncident({
    userId: h.userId,
    whatsappNumber: '919800000008',
    category: 'SANITATION',
    description: 'Bin full'
  });
  assert.strictEqual(ticketRes.assignedVolunteer, null);
  assert.strictEqual(ticketRes.opsAlertRequired, true);
  assert.ok(h.state.logs.some((l) => l.action === 'RESPONDER_NOTIFICATION' && l.metadata.notified_teams.includes('Operations Manager')));

  // Case 15: Visitor types HUMAN -> handover + ChatNote + paused AI
  await h.sendVisitorTurn({ phone: '919800000008', contactId: 'c_8', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000008', contactId: 'c_8', message: '2' });
  const rHuman = await h.sendVisitorTurn({ phone: '919800000008', contactId: 'c_8', message: 'HUMAN' });
  assert.strictEqual(rHuman.action, 'human_handover');
  assert.ok(h.state.chatNotes.some((n) => n.note.includes('Jathre Sahayaka Human Handover')));

  // Unverified AI query on fresh visitor returns exact unavailable message
  await h.sendVisitorTurn({ phone: '919800000011', contactId: 'c_11', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000011', contactId: 'c_11', message: '2' });
  const rUnknown = await h.sendVisitorTurn({ phone: '919800000011', contactId: 'c_11', message: 'What is the secret VIP pass?' });
  assert.strictEqual(rUnknown.action, 'unverified_fallback');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes(AI_UNAVAILABLE_MESSAGE));
});

test('Case 17: Duplicate webhook is received and safely ignored via wa_message_id idempotency', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((fn) => fn()));

  let createCount = 0;
  const fakePhone = {
    _id: '507f1f77bcf86cd799439011',
    user_id: '507f1f77bcf86cd799439012',
    phone_number_id: 'pn_dup_1',
    display_phone_number: '919999999999',
    waba_id: { _id: 'w_1', access_token: 'tok' }
  };

  let storedMsg = null;
  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock(fakePhone)));
  restores.push(stubMethod(Message, 'findOne', () => makeQueryMock(storedMsg)));
  restores.push(stubMethod(Message, 'create', async (doc) => {
    createCount += 1;
    storedMsg = { _id: 'm_1', ...doc };
    return storedMsg;
  }));
  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock({ _id: 'c_dup', phone_number: '919811111111', metadata: {} })));
  restores.push(stubMethod(Contact, 'updateOne', async () => ({})));
  restores.push(stubMethod(User, 'findById', () => makeQueryMock(null)));
  restores.push(stubMethod(WabaConfiguration, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(ChatAssignment, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(WorkingHours, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(MessageBot, 'find', () => makeQueryMock([])));
  restores.push(stubMethod(AutomationFlow, 'find', () => makeQueryMock([])));

  const webhookReq = {
    body: {
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: 'pn_dup_1' },
            messages: [{
              id: 'wamid.duplicate_test_001',
              from: '919811111111',
              timestamp: '1766475000',
              type: 'text',
              text: { body: 'HI' }
            }]
          }
        }]
      }]
    }
  };

  await handleIncomingMessage(webhookReq, null, null, null, { deferDownstream: false });
  await handleIncomingMessage(webhookReq, null, null, null, { deferDownstream: false });

  assert.strictEqual(createCount, 1);
});

test('Case 19: Unauthorized agent attempts to access restricted MISSING_PERSON ticket -> 403 + audit log', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((fn) => fn()));

  const logs = [];
  const restrictedIncident = {
    _id: '507f1f77bcf86cd799439901',
    ticket_id: 'JSH-20261223-0009',
    user_id: '507f1f77bcf86cd799439801',
    category: 'MISSING_PERSON',
    priority: 'CRITICAL',
    status: 'ESCALATED',
    is_restricted: true,
    assigned_user_id: '507f1f77bcf86cd799439888'
  };

  restores.push(stubMethod(JathreIncident, 'findOne', () => makeQueryMock(restrictedIncident)));
  restores.push(stubMethod(JathreIncidentLog, 'create', async (doc) => {
    logs.push(doc);
    return doc;
  }));

  let responseStatus = 200;
  let responseBody = null;
  const req = {
    params: { id: '507f1f77bcf86cd799439901' },
    user: { id: '507f1f77bcf86cd799439777', owner_id: '507f1f77bcf86cd799439801', role: 'agent', name: 'Regular Volunteer' }
  };
  const res = {
    status(code) {
      responseStatus = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    }
  };

  await getIncidentDetail(req, res);
  assert.strictEqual(responseStatus, 403);
  assert.strictEqual(responseBody.success, false);
  assert.ok(logs.some((l) => l.action === 'UNAUTHORIZED_ACCESS_DENIED'));
});

test('Case 20: WhatsApp connection becomes unavailable -> health check reports unavailable & QR generation blocked', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((fn) => fn()));

  const cfgDoc = {
    user_id: '507f1f77bcf86cd799439801',
    whatsapp_phone_number_id: '507f1f77bcf86cd799439802',
    configured_whatsapp_number: '919999999999',
    connection_tested: true,
    save: async () => cfgDoc
  };

  restores.push(stubMethod(JathreConfig, 'findOne', async () => cfgDoc));
  restores.push(stubMethod(CustomField, 'findOneAndUpdate', async () => ({})));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock({
    _id: '507f1f77bcf86cd799439802',
    display_phone_number: '919999999999',
    is_active: false, // connection went down
    waba_id: { is_active: false, access_token: null }
  })));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findById', () => makeQueryMock({
    _id: '507f1f77bcf86cd799439802',
    display_phone_number: '919999999999'
  })));

  const health = await jathreConfigService.checkWhatsAppHealth('507f1f77bcf86cd799439801', { probeGraph: false });
  assert.strictEqual(health.status, 'unavailable');
  assert.strictEqual(health.connected, false);
  assert.strictEqual(health.canGenerateQr, false);

  const qr = await jathreConfigService.generateVisitorQrPayload('507f1f77bcf86cd799439801');
  assert.strictEqual(qr.ready, false);
  assert.strictEqual(qr.qrDataUrl, null);
});

test('Flow builder seed structure & target number +917411001943 (772106959316644) routing', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach((fn) => fn()));

  const targetPhone = {
    _id: '507f1f77bcf86cd799439802',
    user_id: '507f1f77bcf86cd799439801',
    phone_number_id: '772106959316644',
    display_phone_number: '+917411001943'
  };
  const otherPhone = {
    _id: '507f1f77bcf86cd799439999',
    user_id: '507f1f77bcf86cd799439801',
    phone_number_id: '111111111111111',
    display_phone_number: '+919000000000'
  };

  assert.strictEqual(resolveJathrePhone([otherPhone, targetPhone]).length, 1);
  assert.strictEqual(resolveJathrePhone([otherPhone, targetPhone])[0].phone_number_id, '772106959316644');

  const flow = buildJathreSahayakaFlow(targetPhone);
  assert.strictEqual(flow.is_active, true);
  assert.ok(flow.nodes.some((n) => n.parameters?.custom_logic === 'jathre_bot_turn'));

  // Verify direct webhook event for 772106959316644 / +917411001943 routes straight to jathreBotService even without seeded flow
  let routedEvent = null;
  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(automationCache, 'getUserActiveFlows', async () => []));
  restores.push(stubMethod(AutomationExecution, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(jathreBotService, 'handleTurn', async (payload) => {
    routedEvent = payload;
    return { handled: true };
  }));

  const eventData = {
    message: 'HI',
    senderNumber: '919800000055',
    recipientNumber: '+917411001943',
    messageType: 'text',
    userId: '507f1f77bcf86cd799439801',
    whatsappPhoneNumberId: '507f1f77bcf86cd799439802',
    phoneNumberId: '772106959316644'
  };
  await automationEngine.handleMessageReceived(eventData);
  assert.ok(routedEvent);
  assert.strictEqual(routedEvent.recipientNumber, '+917411001943');
  assert.strictEqual(eventData._handledByConcierge, true);
});

test('Department routing & isolation: Police vs Nagarasabha/BBMP vs Admin + Map updates reflect in WhatsApp queries', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  // Verify deterministic department classification
  assert.strictEqual(resolveDepartment('MISSING_PERSON'), 'POLICE');
  assert.strictEqual(resolveDepartment('LOST_ITEM'), 'POLICE');
  assert.strictEqual(resolveDepartment('FOUND_ITEM'), 'POLICE');
  assert.strictEqual(resolveDepartment('VIOLENCE'), 'POLICE');
  assert.strictEqual(resolveDepartment('POLICE_ISSUE'), 'POLICE');
  assert.strictEqual(resolveDepartment('SANITATION'), 'BBMP');
  assert.strictEqual(resolveDepartment('DRINKING_WATER'), 'BBMP');
  assert.strictEqual(resolveDepartment('TOILET'), 'BBMP');
  assert.strictEqual(resolveDepartment('ELECTRICITY'), 'BBMP');
  assert.strictEqual(resolveDepartment('ROAD_ACCESS'), 'BBMP');

  // Create one Police ticket (Violence via WhatsApp) and one BBMP ticket (Garbage)
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', message: 'There is a fight near stage' });
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', message: 'Two groups fighting near stage' });
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', message: 'Main Stage' });
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', interactiveId: 'js:prob:skip_gps' });
  await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', interactiveId: 'js:prob:skip_photo' });
  const rViolence = await h.sendVisitorTurn({ phone: '919800000077', contactId: 'c_dept1', message: '1' });
  const violenceTicket = h.state.incidents.find((i) => i.ticket_id === rViolence.ticket_id);
  assert.strictEqual(violenceTicket.category, 'VIOLENCE');
  assert.strictEqual(violenceTicket.department, 'POLICE');

  await jathreTicketService.createIncident({
    userId: h.userId,
    whatsappNumber: '919800000078',
    category: 'SANITATION',
    description: 'Garbage pile near east road'
  });

  // Stub JathreIncident.find / countDocuments for controller listIncidents check
  const origFind = JathreIncident.find;
  const origCount = JathreIncident.countDocuments;
  t.after(() => {
    JathreIncident.find = origFind;
    JathreIncident.countDocuments = origCount;
  });
  JathreIncident.find = (q) => {
    const rows = h.state.incidents.filter((inc) => {
      if (q.$or) {
        const matchesOr = q.$or.some((branch) => {
          if (branch.department) return inc.department === branch.department;
          if (branch.category?.$in) return branch.category.$in.includes(inc.category);
          return false;
        });
        if (!matchesOr) return false;
      }
      return true;
    });
    return makeQueryMock(rows);
  };
  JathreIncident.countDocuments = async () => h.state.incidents.length;

  const callList = async (reqUser, query = {}) => {
    let body = null;
    await listIncidents(
      { user: reqUser, query },
      { status() { return this; }, json(b) { body = b; return this; } }
    );
    return body;
  };

  const adminAll = await callList({ id: h.userId, owner_id: h.userId, role: 'user' });
  assert.strictEqual(adminAll.data.length, 2);

  const policeOnly = await callList({ id: 'u_pol', owner_id: h.userId, role: 'agent', role_key: 'police' });
  assert.strictEqual(policeOnly.data.length, 1);
  assert.strictEqual(policeOnly.data[0].department, 'POLICE');

  const bbmpOnly = await callList({ id: 'u_bbmp', owner_id: h.userId, role: 'agent', role_key: 'bbmp' });
  assert.strictEqual(bbmpOnly.data.length, 1);
  assert.strictEqual(bbmpOnly.data[0].department, 'BBMP');

  // Admin adds a verified Toilet Point on the map -> visitor WhatsApp Location query immediately shows it!
  const origLocCreate = JathreLocation.create;
  t.after(() => { JathreLocation.create = origLocCreate; });
  JathreLocation.create = async (doc) => {
    const created = { _id: `loc_${h.state.locations.length + 1}`, ...doc };
    h.state.locations.push(created);
    return created;
  };

  let savedLocBody = null;
  await upsertLocation(
    {
      params: {},
      user: { id: h.userId, owner_id: h.userId, role: 'user', name: 'Admin' },
      body: {
        name: 'East Gate Public Toilet',
        category: 'toilets',
        landmark: 'Near East Entry Arch',
        latitude: 13.1005,
        longitude: 77.3931,
        verified: true
      }
    },
    { status() { return this; }, json(b) { savedLocBody = b; return this; } }
  );
  assert.strictEqual(savedLocBody.success, true);

  await h.sendVisitorTurn({ phone: '919800000079', contactId: 'c_loc1', message: 'HI' });
  await h.sendVisitorTurn({ phone: '919800000079', contactId: 'c_loc1', message: '2' });
  await h.sendVisitorTurn({ phone: '919800000079', contactId: 'c_loc1', message: '4' }); // Location & Directions
  const rLoc = await h.sendVisitorTurn({ phone: '919800000079', contactId: 'c_loc1', message: '4' }); // Toilets
  assert.strictEqual(rLoc.action, 'loc_displayed');
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('East Gate Public Toilet'));
  assert.ok(h.state.messagesSent.at(-1).messageText.includes('13.1005,77.3931'));
});

test('Button/trigger reliability & map pins across Admin, Police, and BBMP + storage bucket config', async (t) => {
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  // 1. Stale waitingExecution in another flow must NOT block Jathre Sahayaka phone 772106959316644
  const origExecFindOne = AutomationExecution.findOne;
  const origGetFlows = automationCache.getUserActiveFlows;
  const origContactFindOne = Contact.findOne;
  t.after(() => {
    AutomationExecution.findOne = origExecFindOne;
    automationCache.getUserActiveFlows = origGetFlows;
    Contact.findOne = origContactFindOne;
  });

  AutomationExecution.findOne = () => makeQueryMock({ _id: 'stale_exec', status: 'waiting', input_data: { whatsappPhoneNumberId: h.phoneMongoId } });
  automationCache.getUserActiveFlows = async () => [];
  const cBtn = h.makeContactObj('919800000088', 'c_btn');
  Contact.findOne = () => makeQueryMock(cBtn);

  const evt = {
    message: 'HI',
    senderNumber: '919800000088',
    recipientNumber: '+917411001943',
    messageType: 'text',
    userId: h.userId,
    whatsappPhoneNumberId: h.phoneMongoId,
    phoneNumberId: '772106959316644',
    contactId: 'c_btn'
  };
  await automationEngine.handleMessageReceived(evt);
  assert.strictEqual(evt._handledByConcierge, true);

  // 2. Clicking old menu/location interactive buttons while mid-flow or after handover still works!
  await h.sendVisitorTurn({ phone: '919800000088', contactId: 'c_btn', interactiveId: 'js:lang:en' });
  await h.sendVisitorTurn({ phone: '919800000088', contactId: 'c_btn', interactiveId: 'js:menu:1' }); // mid-flow prob_category
  // Now visitor taps an older Main Menu button js:menu:7 instead of picking a problem category:
  const rJump = await h.sendVisitorTurn({ phone: '919800000088', contactId: 'c_btn', interactiveId: 'js:menu:7' });
  assert.strictEqual(rJump.action, 'enter_general');

  // Even after human handover, tapping js:menu:1 re-engages the bot cleanly:
  await h.sendVisitorTurn({ phone: '919800000088', contactId: 'c_btn', message: 'HUMAN' });
  const rReenter = await h.sendVisitorTurn({ phone: '919800000088', contactId: 'c_btn', interactiveId: 'js:menu:1' });
  assert.strictEqual(rReenter.action, 'enter_problem_flow');

  // 3. VIOLENCE & SANITATION tickets with GPS show on Admin, Police, and BBMP maps
  h.state.incidents.push(
    {
      _id: 'map_pol_1',
      ticket_id: 'JSH-20261223-0101',
      user_id: h.userId,
      category: 'VIOLENCE',
      department: 'POLICE',
      priority: 'CRITICAL',
      status: 'ESCALATED',
      location_text: 'Main Gate',
      latitude: 13.1001,
      longitude: 77.3921,
      is_restricted: true,
      deleted_at: null
    },
    {
      _id: 'map_bbmp_1',
      ticket_id: 'JSH-20261223-0102',
      user_id: h.userId,
      category: 'SANITATION',
      department: 'BBMP',
      priority: 'MEDIUM',
      status: 'NEW',
      location_text: 'Food Court',
      latitude: 13.1002,
      longitude: 77.3922,
      is_restricted: false,
      deleted_at: null
    }
  );

  const origIncFind = JathreIncident.find;
  t.after(() => { JathreIncident.find = origIncFind; });
  JathreIncident.find = (q) => {
    const rows = h.state.incidents.filter((inc) => {
      if (inc.latitude == null || inc.longitude == null) return false;
      if (q.is_restricted === false && inc.is_restricted) return false;
      if (q.$or) {
        return q.$or.some((b) => (b.department ? inc.department === b.department : false));
      }
      return true;
    });
    return makeQueryMock(rows);
  };

  const callMap = async (reqUser) => {
    let body = null;
    await getIncidentMapPoints(
      { user: reqUser, query: {} },
      { status() { return this; }, json(b) { body = b; return this; } }
    );
    return body.data.incidents;
  };

  const adminPins = await callMap({ id: h.userId, owner_id: h.userId, role: 'user' });
  assert.strictEqual(adminPins.length, 2);

  const policePins = await callMap({ id: 'u_p', owner_id: h.userId, role: 'agent', role_key: 'police' });
  assert.strictEqual(policePins.length, 1);
  assert.strictEqual(policePins[0].ticket_id, 'JSH-20261223-0101');

  const bbmpPins = await callMap({ id: 'u_b', owner_id: h.userId, role: 'agent', role_key: 'bbmp' });
  assert.strictEqual(bbmpPins.length, 1);
  assert.strictEqual(bbmpPins[0].ticket_id, 'JSH-20261223-0102');

  // 4. Verify GCS & S3 storage helper URL construction
  const gcsStore = new AWSStorage({ gcsBucket: 'jathre-media-bucket' });
  assert.strictEqual(gcsStore.isConfigured(), true);
  assert.strictEqual(gcsStore.buildPublicUrl('uploads/whatsapp/image/test.jpg'), 'https://storage.googleapis.com/jathre-media-bucket/uploads/whatsapp/image/test.jpg');
});

test('All Jathre nodes, interactive limits, non-text guards, Redis-offline retry, and webhook suppression', async (t) => {
  // 1. Validate WhatsApp Cloud API interactive character limits on ALL Kannada & English menus
  for (const langKey of ['en', 'kn']) {
    for (const item of MAIN_MENU_LIST_ITEMS[langKey]) {
      assert.ok(item.title.length <= 24, `Main menu ${langKey} title too long (${item.title.length}): ${item.title}`);
      assert.ok((item.description || '').length <= 72, `Main menu ${langKey} description too long`);
    }
  }
  for (const cat of PROBLEM_CATEGORIES) {
    assert.ok(`${cat.num}. ${cat.listEn || cat.en}`.length <= 24, `Problem EN title > 24: ${cat.listEn || cat.en}`);
    assert.ok(`${cat.num}. ${cat.kn}`.length <= 24, `Problem KN title > 24: ${cat.kn}`);
  }
  for (const loc of LOCATION_CATEGORIES) {
    assert.ok(`${loc.num}. ${loc.listEn || loc.en}`.length <= 24, `Location EN title > 24: ${loc.listEn || loc.en}`);
    assert.ok(`${loc.num}. ${loc.kn}`.length <= 24, `Location KN title > 24: ${loc.kn}`);
  }

  // Verify buildInteractiveObject omits empty row descriptions
  const provider = new BusinessAPIProvider();
  const builtList = provider.buildInteractiveObject({
    interactiveType: 'list',
    messageText: 'Choose option',
    listParams: {
      header: 'Header',
      buttonTitle: 'Choose',
      sectionTitle: 'Options',
      items: [{ id: 'a', title: '1. Option A', description: '' }]
    }
  });
  assert.strictEqual('description' in builtList.action.sections[0].rows[0], false);

  // 2. Verify parseIncomingMessage extracts button & sticker safely
  const parsedBtn = parseIncomingMessage({
    type: 'button',
    button: { text: 'Yes', payload: 'js:prob:danger_yes' }
  });
  assert.strictEqual(parsedBtn.interactiveId, 'js:prob:danger_yes');
  assert.strictEqual(parsedBtn.content, 'Yes');

  const parsedSticker = parseIncomingMessage({
    type: 'sticker',
    sticker: { id: 'stk_1', mime_type: 'image/webp' }
  });
  assert.strictEqual(parsedSticker.fileType, 'sticker');
  assert.strictEqual(parsedSticker.content, null);

  // 3. Verify enqueueOutboundRetry does NOT hang when Redis is down
  t.after(async () => {
    await __closeOutboundQueueForTests();
  });
  const startMs = Date.now();
  const queuedJob = await enqueueOutboundRetry({
    messageId: '65f000000000000000000001',
    phoneNumberId: '772106959316644',
    payload: { messaging_product: 'whatsapp', to: '919800000099', type: 'text', text: { body: 'hi' } },
    delayMs: 5000
  });
  const elapsedMs = Date.now() - startMs;
  __clearInProcessRetryTimersForTests();
  assert.ok(queuedJob.id, 'Should return in-process fallback job id when Redis is offline');
  assert.ok(elapsedMs < 2500, `enqueueOutboundRetry must not deadlock when Redis is offline (took ${elapsedMs}ms)`);

  // 4. End-to-end node verification across Kannada, Location pins, Non-text guards, Violence shortcut, and Recovery
  const h = makeInMemoryHarness();
  t.after(h.cleanup);

  // 4a. Kannada full Found Item flow + non-text sticker rejection guard
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'ನಮಸ್ಕಾರ' });
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:lang:kn' });
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:menu:2' });
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:lf:found' });
  // Empty/sticker payload during lf_item_name must re-prompt instead of advancing with blank string
  const rBlankItem = await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: '[sticker message]', messageType: 'sticker' });
  assert.strictEqual(rBlankItem.action, 'lf_item_name_retry');
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'ಪರ್ಸ್' });
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'ಕಪ್ಪು ಬಣ್ಣದ ಚರ್ಮದ ಪರ್ಸ್' });
  // Share WhatsApp GPS Location pin at lf_location!
  await h.sendVisitorTurn({
    phone: '919800000091',
    contactId: 'c_kn1',
    messageType: 'location',
    message: JSON.stringify({ latitude: 13.0991, longitude: 77.3912, name: 'Bus Stand' }),
    rawMessage: { type: 'location', location: { latitude: 13.0991, longitude: 77.3912, name: 'Bus Stand' } }
  });
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:lf:skip_photo' });
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:lf:handover_yes' });
  const rFoundKn = await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'ಮುಖ್ಯ ಸಹಾಯ ಕೇಂದ್ರ' });
  assert.strictEqual(rFoundKn.action, 'lf_created');
  const foundInc = h.state.incidents.find((i) => i.ticket_id === rFoundKn.ticket_id);
  assert.strictEqual(foundInc.category, 'FOUND_ITEM');
  assert.strictEqual(foundInc.department, 'POLICE');
  assert.strictEqual(foundInc.latitude, 13.0991);

  // 4b. Violence shortcut sends ONLY ONE message (no double category-list + prompt burst)
  const sentBeforeViolence = h.state.messagesSent.length;
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:cmd:menu' });
  const sentBeforeText = h.state.messagesSent.length;
  const rViol = await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'fight near stage' });
  assert.strictEqual(rViol.action, 'violence_direct_entry');
  assert.strictEqual(h.state.messagesSent.length - sentBeforeText, 1);

  // 4c. Stale button double-tap guard during main_menu
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:cmd:menu' });
  const rStale = await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:prob:skip_gps' });
  assert.strictEqual(rStale.action, 'stale_interactive_ignored');

  // 4d. Parking shortcut via js:veh:* from main_menu
  const rParkBtn = await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', interactiveId: 'js:veh:car' });
  assert.strictEqual(rParkBtn.action, 'park_ask_location');
  await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'NH4 Toll Gate' });
  const rParkDone = await h.sendVisitorTurn({ phone: '919800000091', contactId: 'c_kn1', message: 'Need car parking' });
  assert.strictEqual(rParkDone.action, 'park_unverified_handover');

  // 4e. Unexpected runtime error in _executeTurn sends graceful recovery message instead of silent drop
  const origExecute = jathreBotService._executeTurn;
  try {
    jathreBotService._executeTurn = async (_evt, onReady) => {
      onReady(
        { userId: h.userId, whatsappPhoneNumberId: h.phoneMongoId, visitorPhone: '919800000099' },
        { step: 'prob_description', language: 'en', save: async () => {} }
      );
      throw new Error('Simulated DB glitch');
    };
    const errSentBefore = h.state.messagesSent.length;
    const rErr = await jathreBotService.handleTurn({
      message: 'hello',
      senderNumber: '919800000099',
      recipientNumber: '+917411001943',
      userId: h.userId,
      whatsappPhoneNumberId: h.phoneMongoId
    });
    assert.strictEqual(rErr.handled, false);
    assert.strictEqual(h.state.messagesSent.length, errSentBefore + 1);
    assert.ok(h.state.messagesSent.at(-1).messageText.includes('temporary issue'));
  } finally {
    jathreBotService._executeTurn = origExecute;
  }

  // 5. Full handleIncomingMessage webhook test: out_of_working_hours + welcome_message MUST NOT fire when Jathre handled it
  const sentBeforeWebhook = h.state.messagesSent.length;
  const origCfgFindOne = WabaConfiguration.findOne;
  const origWhHoursFindOne = WorkingHours.findOne;
  const origMsgFindOne = Message.findOne;
  const origMsgCreate = Message.create;
  const origContactFindOne = Contact.findOne;
  const origContactCreate = Contact.create;
  const origContactUpdateOne = Contact.updateOne;
  const origUserFindById = User.findById;
  const origChatAssignFindOne = ChatAssignment.findOne;
  const origMsgBotFind = MessageBot.find;
  const origGetFlows2 = automationCache.getUserActiveFlows;
  const origExecFindOne2 = AutomationExecution.findOne;
  const origPhoneFindOne2 = WhatsappPhoneNumber.findOne;
  const origPhoneFindById2 = WhatsappPhoneNumber.findById;
  t.after(() => {
    WabaConfiguration.findOne = origCfgFindOne;
    WorkingHours.findOne = origWhHoursFindOne;
    Message.findOne = origMsgFindOne;
    Message.create = origMsgCreate;
    Contact.findOne = origContactFindOne;
    Contact.create = origContactCreate;
    Contact.updateOne = origContactUpdateOne;
    User.findById = origUserFindById;
    ChatAssignment.findOne = origChatAssignFindOne;
    MessageBot.find = origMsgBotFind;
    automationCache.getUserActiveFlows = origGetFlows2;
    AutomationExecution.findOne = origExecFindOne2;
    WhatsappPhoneNumber.findOne = origPhoneFindOne2;
    WhatsappPhoneNumber.findById = origPhoneFindById2;
  });

  const jathrePhoneDoc = {
    ...h.phoneDoc,
    phone_number_id: '772106959316644',
    display_phone_number: '+917411001943'
  };
  const cWh = h.makeContactObj('919800000092', 'c_wh_1');
  WhatsappPhoneNumber.findOne = () => makeQueryMock(jathrePhoneDoc);
  WhatsappPhoneNumber.findById = () => makeQueryMock(jathrePhoneDoc);
  AutomationExecution.findOne = () => makeQueryMock(null);
  Message.findOne = () => makeQueryMock(null);
  Message.create = async (doc) => ({ _id: 'm_wh_1', ...doc });
  Contact.findOne = () => makeQueryMock(cWh);
  Contact.create = async (doc) => h.makeContactObj(doc.phone_number, 'c_wh_1');
  Contact.updateOne = async () => ({});
  User.findById = () => makeQueryMock(null);
  ChatAssignment.findOne = () => makeQueryMock(null);
  MessageBot.find = () => makeQueryMock([]);
  automationCache.getUserActiveFlows = async () => [];
  WabaConfiguration.findOne = () => makeQueryMock({
    waba_id: h.wabaId,
    out_of_working_hours: { type: 'text', id: 'ooh_1' },
    welcome_message: { type: 'text', id: 'wel_1' },
    fallback_message: { type: 'text', id: 'fb_1' }
  });
  WorkingHours.findOne = () => makeQueryMock({ enabled: false });

  await handleIncomingMessage({
    body: {
      entry: [{
        id: 'waba_test',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '772106959316644', display_phone_number: '917411001943' },
            contacts: [{ profile: { name: 'Webhook Tester' }, wa_id: '919800000092' }],
            messages: [{
              from: '919800000092',
              id: 'wamid.test_jathre_unique_001',
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'text',
              text: { body: 'HI' }
            }]
          }
        }]
      }]
    }
  }, null, null, null, { deferDownstream: false });

  const afterWebhookSent = h.state.messagesSent.slice(sentBeforeWebhook);
  assert.strictEqual(afterWebhookSent.length, 1, 'Webhook must produce exactly 1 Jathre reply without WabaConfiguration collision');
  assert.ok(afterWebhookSent[0].messageText.includes('Welcome to Nelamangala Kadlekai Jathre'));
  assert.ok(sentBeforeViolence >= 0);

  // 6. ensureConfig E11000 duplicate-key recovery & volunteer Workspace auto-assignment
  const origCfgCreate = JathreConfig.create;
  const origCfgFindOne2 = JathreConfig.findOne;
  try {
    let findCalls = 0;
    const fallbackCfg = { _id: 'cfg_dup_ok', user_id: h.userId, whatsapp_phone_number_id: h.phoneMongoId };
    JathreConfig.findOne = () => makeQueryMock((++findCalls === 1 ? null : fallbackCfg));
    JathreConfig.create = async () => {
      const err = new Error('E11000 duplicate key');
      err.code = 11000;
      throw err;
    };
    const recoveredCfg = await jathreConfigService.ensureConfig(h.userId);
    assert.strictEqual(recoveredCfg._id, 'cfg_dup_ok');
  } finally {
    JathreConfig.create = origCfgCreate;
    JathreConfig.findOne = origCfgFindOne2;
  }

  const origWsFind = Workspace.find;
  const origWsCreate = Workspace.create;
  const origWabaFind = WhatsappWaba.find;
  const origWabaUpdateMany = WhatsappWaba.updateMany;
  const origUserUpdateOne = User.updateOne;
  t.after(() => {
    Workspace.find = origWsFind;
    Workspace.create = origWsCreate;
    WhatsappWaba.find = origWabaFind;
    WhatsappWaba.updateMany = origWabaUpdateMany;
    User.updateOne = origUserUpdateOne;
  });
  const testWabaId = '507f1f77bcf86cd799439803';
  Workspace.find = () => makeQueryMock([]);
  Workspace.create = async (doc) => ({ _id: 'ws_auto_1', ...doc });
  WhatsappWaba.find = () => makeQueryMock([{ _id: testWabaId, connection_status: 'connected', provider: 'business_api', workspace_id: null }]);
  WhatsappWaba.updateMany = async () => ({});
  User.updateOne = async () => ({});

  let wsResBody = null;
  await getWorkspaces(
    { user: { _id: 'vol_u1', role: 'agent', role_key: 'jathre_volunteer', owner_id: null } },
    { status() { return this; }, json(b) { wsResBody = b; return this; } }
  );
  assert.strictEqual(wsResBody.success, true);
  assert.strictEqual(wsResBody.data.length, 1);
  assert.strictEqual(String(wsResBody.data[0].waba_id), testWabaId);

  // 7. WhatsApp Web / Numbered-Text Compatibility & Baileys Provider Support
  const baileys = new BaileysProvider();
  assert.strictEqual(
    baileys.getBaileysMessageType({ buttonsResponseMessage: { selectedButtonId: 'js:lang:kn', selectedDisplayText: 'ಕನ್ನಡ' } }),
    'interactive'
  );
  assert.strictEqual(
    baileys.getBaileysMessageContent({ listResponseMessage: { title: '1. Report a Problem' } }, 'interactive'),
    '1. Report a Problem'
  );

  // End-to-end pure numbered-text flow (works identically on WhatsApp Web, Baileys QR, and Mobile without clicking interactive popups!)
  const sentBeforeWeb = h.state.messagesSent.length;
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: 'Hey' });
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: '2' }); // English
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: '1' }); // Report a Problem
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: '2' }); // Drinking Water
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: 'Empty water tank near North Gate' });
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: 'North Gate' });
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: 'skip' });
  await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: 'skip' });
  const rWebTicket = await h.sendVisitorTurn({ phone: '919800000095', contactId: 'c_web1', message: '2' });
  assert.strictEqual(rWebTicket.action, 'prob_created');
  const webMsgs = h.state.messagesSent.slice(sentBeforeWeb);
  assert.strictEqual(webMsgs.length, 9);
  assert.ok(webMsgs.every((m) => m.messageType === 'text'), 'Numbered-text WhatsApp Web mode must send universal text messages');
  assert.ok(webMsgs[0].messageText.includes('1. Kannada'));
  assert.ok(webMsgs[1].messageText.includes('How can we help you today?'));
  assert.ok(webMsgs.at(-1).messageText.includes('Reply *0* or *MENU*'));

  // 8. WhatsApp "Hi" -> Public Website Portal link embedded & Public Visitor API endpoints
  const origPublicEnv = process.env.JATHRE_PUBLIC_URL;
  const origPhoneFind = WhatsappPhoneNumber.find;
  process.env.JATHRE_PUBLIC_URL = 'https://jathre.example.com';
  WhatsappPhoneNumber.find = () => makeQueryMock([h.phoneDoc]);
  t.after(() => {
    WhatsappPhoneNumber.find = origPhoneFind;
    if (origPublicEnv === undefined) delete process.env.JATHRE_PUBLIC_URL;
    else process.env.JATHRE_PUBLIC_URL = origPublicEnv;
  });

  await h.sendVisitorTurn({ phone: '919800000096', contactId: 'c_portal1', message: 'Hi' });
  const portalMsg = h.state.messagesSent.at(-1);
  assert.strictEqual(portalMsg.messageType, 'interactive');
  assert.strictEqual(portalMsg.interactiveType, 'cta_url');
  assert.strictEqual(portalMsg.footerText, 'Powered by WhatyPie');
  assert.ok(portalMsg.buttonParams?.display_text && portalMsg.buttonParams.display_text.length <= 20);
  const portalUrl = String(portalMsg.buttonParams?.url || '');
  assert.ok(portalUrl.includes('https://jathre.example.com/jathre?'));
  assert.ok(portalUrl.includes('p=919800000096'));
  assert.ok(portalUrl.includes('sig='));

  // Select Kannada and verify Kannada CTA URL button & footer
  await h.sendVisitorTurn({ phone: '919800000096', contactId: 'c_portal1', message: '1' });
  const knPortalMsg = h.state.messagesSent.at(-1);
  assert.strictEqual(knPortalMsg.interactiveType, 'cta_url');
  assert.strictEqual(knPortalMsg.footerText, 'Powered by WhatyPie');
  assert.ok(String(knPortalMsg.buttonParams?.url || '').includes('lang=kn'));
  assert.ok(knPortalMsg.buttonParams?.display_text && knPortalMsg.buttonParams.display_text.length <= 20);

  const urlMatch = portalUrl.match(/https:\/\/jathre\.example\.com\/jathre\?([^\s]+)/);
  assert.ok(urlMatch);
  const parsedQs = new URLSearchParams(urlMatch[1]);

  let initBody = null;
  await getPublicInit(
    { query: { p: parsedQs.get('p'), sig: parsedQs.get('sig') } },
    { status() { return this; }, json(b) { initBody = b; return this; } }
  );
  assert.strictEqual(initBody.success, true);
  assert.strictEqual(initBody.data.verified_phone, '919800000096');

  let pubCreateBody = null;
  await createPublicIncident(
    {
      body: {
        whatsapp_number: '919800000096',
        visitor_name: 'Web Visitor',
        language: 'en',
        category: 'SANITATION',
        description: 'Overflowing bin submitted from web portal',
        location_text: 'West Gate',
        latitude: 13.1011,
        longitude: 77.3944
      }
    },
    { status() { return this; }, json(b) { pubCreateBody = b; return this; } }
  );
  assert.strictEqual(pubCreateBody.success, true);
  assert.ok(pubCreateBody.data.ticket_id.startsWith('JSH-'));

  let statusOwnBody = null;
  await checkPublicTicketStatus(
    { query: { ticket_id: pubCreateBody.data.ticket_id, phone: '919800000096' } },
    { status() { return this; }, json(b) { statusOwnBody = b; return this; } }
  );
  assert.strictEqual(statusOwnBody.success, true);
  assert.strictEqual(statusOwnBody.data.category, 'SANITATION');

  let statusOtherCode = 0;
  await checkPublicTicketStatus(
    { query: { ticket_id: pubCreateBody.data.ticket_id, phone: '919999999999' } },
    { status(c) { statusOtherCode = c; return this; }, json() { return this; } }
  );
  assert.strictEqual(statusOtherCode, 404);

  // 9. Admin safety guard: cannot convert admin account (dinzinp@gmail.com) to VOLUNTEER,
  //    pure Kannada-only isolation check, & cloud storage smoke-test check
  const origRoleFindOne = Role.findOne;
  const origUserFindOne = User.findOne;
  const origTeamFindOne = Team.findOne;
  const origTeamCreate = Team.create;
  const origSettingFindOne = Setting.findOne;
  t.after(() => {
    Role.findOne = origRoleFindOne;
    User.findOne = origUserFindOne;
    Team.findOne = origTeamFindOne;
    Team.create = origTeamCreate;
    Setting.findOne = origSettingFindOne;
  });

  Role.findOne = (q) => makeQueryMock({ _id: `role_${q.name}`, name: q.name });
  Team.findOne = () => makeQueryMock({ _id: 'team_vol_1', name: 'Jathre Volunteer (Dashboard + Chat)' });
  Team.create = async (d) => ({ _id: 'team_new_1', ...d });
  User.findOne = () => makeQueryMock({
    _id: h.userId,
    email: 'dinzinp@gmail.com',
    role_id: { name: 'user' },
    created_by: null
  });
  Workspace.findOne = () => makeQueryMock({ _id: 'ws_1', name: 'Main WS' });
  WhatsappWaba.updateMany = async () => ({});

  let blockCode = 0;
  let blockBody = null;
  await upsertAccessAccount(
    {
      user: { id: h.userId, owner_id: h.userId, role: 'user' },
      body: { desk: 'VOLUNTEER', name: 'Dinzin Admin', email: 'dinzinp@gmail.com', phone: '917411001943' }
    },
    { status(c) { blockCode = c; return this; }, json(b) { blockBody = b; return this; } }
  );
  assert.strictEqual(blockCode, 400);
  assert.ok(blockBody.message.includes('Cannot convert admin account'));

  // Kannada-only isolation check on full Missing Person flow + photo ticket flow
  await h.sendVisitorTurn({ phone: '919800000097', contactId: 'c_kn_only', message: 'ನಮಸ್ಕಾರ' });
  await h.sendVisitorTurn({ phone: '919800000097', contactId: 'c_kn_only', message: '1' }); // Kannada
  const knMenu = h.state.messagesSent.at(-2).messageText;
  const knCta = h.state.messagesSent.at(-1);
  assert.ok(knMenu.includes('ನಿಮಗೆ ಯಾವ ಸಹಾಯ ಬೇಕಾಗಿದೆ?'));
  assert.ok(!knMenu.includes('How can we help you today?'));
  assert.strictEqual(knCta.interactiveType, 'cta_url');
  assert.strictEqual(knCta.footerText, 'Powered by WhatyPie');
  const builtCta = BusinessAPIProvider.prototype.buildInteractiveObject(knCta);
  assert.strictEqual(builtCta.type, 'cta_url');
  assert.strictEqual(builtCta.action?.name, 'cta_url');
  assert.strictEqual(builtCta.footer?.text, 'Powered by WhatyPie');
  assert.ok(String(builtCta.action?.parameters?.url || '').includes('lang=kn'));
  await h.sendVisitorTurn({ phone: '919800000097', contactId: 'c_kn_only', message: '3' }); // Missing person
  const knMpPrompt = h.state.messagesSent.at(-1).messageText;
  assert.ok(!knMpPrompt.includes('Do not wait for a WhatsApp response'), 'Kannada prompt must stay Kannada only');

  // Verify storage bucket smoke test reports mode + ok
  Setting.findOne = () => makeQueryMock({ is_aws_s3_enabled: false });
  let storageCheckBody = null;
  await checkStorageBucket(
    { user: { id: h.userId, role: 'user' } },
    { status() { return this; }, json(b) { storageCheckBody = b; return this; } }
  );
  assert.strictEqual(storageCheckBody.success, true);
  assert.strictEqual(storageCheckBody.data.mode, 'local_uploads');
});

test('AWSStorage ensureBucketExists handles GCS 404->403 scope error without throwing', async () => {
  const { default: axios } = await import('axios');
  const prevToken = process.env.GCS_ACCESS_TOKEN;
  const prevProject = process.env.GCP_PROJECT_ID;
  const restoreGet = stubMethod(axios, 'get', async () => {
    const err = new Error('Not found');
    err.response = { status: 404 };
    throw err;
  });
  const restorePost = stubMethod(axios, 'post', async () => {
    const err = new Error('Request failed with status code 403');
    err.response = {
      status: 403,
      data: { error: { message: 'Provided scope(s) are not authorized' } }
    };
    throw err;
  });

  try {
    process.env.GCS_ACCESS_TOKEN = 'test-gcs-token';
    process.env.GCP_PROJECT_ID = 'test-gcp-project';
    const storage = new AWSStorage({ bucket: 'unauth-bucket' });
    const res = await storage.ensureBucketExists();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.provider, 'gcs');
    assert.strictEqual(res.bucket, 'unauth-bucket');
    assert.ok(String(res.message).includes('Provided scope(s) are not authorized'));
  } finally {
    restoreGet();
    restorePost();
    if (prevToken === undefined) delete process.env.GCS_ACCESS_TOKEN;
    else process.env.GCS_ACCESS_TOKEN = prevToken;
    if (prevProject === undefined) delete process.env.GCP_PROJECT_ID;
    else process.env.GCP_PROJECT_ID = prevProject;
  }
});

test('Volunteer agent passes workspace read and multi-slug checkPermission cleanly', async () => {
  const { Permission, TeamPermission } = await import('../models/index.js');
  const { checkPermission } = await import('../middlewares/permission.js');
  const origPermFind = Permission.find;
  const origTeamExists = TeamPermission.exists;

  try {
    Permission.find = () => makeQueryMock([{ _id: 'perm_conv', slug: 'manage.conversations' }]);
    let seenQuery = null;
    TeamPermission.exists = async (q) => {
      seenQuery = q;
      return { _id: 'tp_1' };
    };

    const mw = checkPermission(['view.unified_whatsapp', 'manage.conversations']);
    let nextCalled = false;
    await mw(
      { user: { _id: 'u_vol', role_id: { name: 'agent' }, team_id: 'team_vol' } },
      { status() { return this; }, json() { return this; } },
      () => { nextCalled = true; }
    );
    assert.strictEqual(nextCalled, true);
    assert.deepStrictEqual(seenQuery, {
      team_id: 'team_vol',
      permission_id: { $in: ['perm_conv'] }
    });

    TeamPermission.exists = async () => null;
    let deniedStatus = 0;
    let deniedBody = null;
    await mw(
      { user: { _id: 'u_vol', role_id: { name: 'agent' }, team_id: 'team_vol' } },
      { status(c) { deniedStatus = c; return this; }, json(b) { deniedBody = b; return this; } },
      () => {}
    );
    assert.strictEqual(deniedStatus, 403);
    assert.ok(deniedBody.message.includes('Team permission missing'));
  } finally {
    Permission.find = origPermFind;
    TeamPermission.exists = origTeamExists;
  }
});

test('Jathre portal login provisioning auto-links Volunteer roster & login works across User/Agent toggle', async () => {
  const { Role, Team, Permission, TeamPermission, Workspace, WhatsappWaba, Session, Setting } = await import('../models/index.js');
  const { login } = await import('../controllers/auth.controller.js');
  const bcrypt = (await import('bcryptjs')).default;

  const origRoleFindOne = Role.findOne;
  const origTeamFindOne = Team.findOne;
  const origPermFind = Permission.find;
  const origTpUpsert = TeamPermission.findOneAndUpdate;
  const origWsFindOne = Workspace.findOne;
  const origWabaUpdate = WhatsappWaba.updateMany;
  const origUserFindOne = User.findOne;
  const origUserCreate = User.create;
  const origUserFindByIdUpdate = User.findByIdAndUpdate;
  const origVolFindOne = JathreVolunteer.findOne;
  const origVolCount = JathreVolunteer.countDocuments;
  const origVolCreate = JathreVolunteer.create;
  const origSessionFind = Session.find;
  const origSessionCreate = Session.create;
  const origSettingFindOne = Setting.findOne;

  let createdUserDoc = null;
  let createdVolDoc = null;

  try {
    Role.findOne = (q) => makeQueryMock({ _id: `role_${q.name}`, name: q.name });
    Team.findOne = () => makeQueryMock({ _id: 'team_vol_1', name: 'Jathre Volunteer (Dashboard + Chat)' });
    Permission.find = () => makeQueryMock([{ _id: 'perm_1', slug: 'manage.conversations' }]);
    TeamPermission.findOneAndUpdate = async () => ({});
    Workspace.findOne = () => makeQueryMock({ _id: 'ws_1', name: 'Whatypie' });
    WhatsappWaba.updateMany = async () => ({});
    User.findOne = () => makeQueryMock(null);
    User.create = async (d) => {
      createdUserDoc = { _id: 'user_nela_1', ...d };
      return createdUserDoc;
    };
    JathreVolunteer.findOne = async () => null;
    JathreVolunteer.countDocuments = async () => 0;
    JathreVolunteer.create = async (d) => {
      createdVolDoc = { _id: 'vol_nela_1', ...d };
      return createdVolDoc;
    };

    let provStatus = 0;
    let provBody = null;
    await upsertAccessAccount(
      {
        user: { id: 'owner_1', owner_id: 'owner_1', role: 'user' },
        body: { desk: 'VOLUNTEER', name: 'Nelamangala Vol', email: 'nelamangala@gmail.com', password: 'N123456' }
      },
      { status(c) { provStatus = c; return this; }, json(b) { provBody = b; return this; } }
    );
    assert.strictEqual(provStatus, 200);
    assert.strictEqual(provBody.data.email, 'nelamangala@gmail.com');
    assert.strictEqual(provBody.data.role, 'agent');
    assert.strictEqual(provBody.data.login_workspace_tab, 'Agent');
    assert.ok(createdVolDoc && createdVolDoc.linked_user_id === 'user_nela_1');

    // Now test login with User-tab role_id submitted by mistake on a Jathre desk account
    const hash = await bcrypt.hash('N123456', 10);
    User.findOne = () => makeQueryMock({
      _id: 'user_nela_1',
      name: 'Nelamangala Vol',
      email: 'nelamangala@gmail.com',
      password: hash,
      role_id: { _id: 'role_agent', name: 'agent' },
      role_key: 'jathre_volunteer',
      status: true,
      is_phoneno_hide: false
    });
    Session.find = () => makeQueryMock([]);
    Session.create = async (d) => ({ _id: 'sess_1', ...d });
    Setting.findOne = () => makeQueryMock({ session_expiration_days: 7 });
    User.findByIdAndUpdate = async () => ({});

    let loginStatus = 0;
    let loginBody = null;
    await login(
      {
        body: { identifier: 'nelamangala@gmail.com', password: 'N123456', role_id: 'role_user' },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'test' }
      },
      { status(c) { loginStatus = c; return this; }, json(b) { loginBody = b; return this; } }
    );
    assert.strictEqual(loginStatus, 200);
    assert.strictEqual(loginBody.success, true);
    assert.strictEqual(loginBody.user.role, 'agent');
    assert.strictEqual(loginBody.user.role_key, 'jathre_volunteer');
  } finally {
    Role.findOne = origRoleFindOne;
    Team.findOne = origTeamFindOne;
    Permission.find = origPermFind;
    TeamPermission.findOneAndUpdate = origTpUpsert;
    Workspace.findOne = origWsFindOne;
    WhatsappWaba.updateMany = origWabaUpdate;
    User.findOne = origUserFindOne;
    User.create = origUserCreate;
    User.findByIdAndUpdate = origUserFindByIdUpdate;
    JathreVolunteer.findOne = origVolFindOne;
    JathreVolunteer.countDocuments = origVolCount;
    JathreVolunteer.create = origVolCreate;
    Session.find = origSessionFind;
    Session.create = origSessionCreate;
    Setting.findOne = origSettingFindOne;
  }
});

test('Secondary Jathre Admin inherits owner_id & views all Police + BBMP + General tickets', async () => {
  const { resolveWorkspaceOwnerId } = await import('../middlewares/auth.js');
  const { Role, Workspace, WhatsappWaba } = await import('../models/index.js');

  const origRoleFindOne = Role.findOne;
  const origWsFindOne = Workspace.findOne;
  const origWabaUpdate = WhatsappWaba.updateMany;
  const origUserFindOne = User.findOne;
  const origUserCreate = User.create;
  const origIncFind = JathreIncident.find;
  const origIncCount = JathreIncident.countDocuments;

  const primaryOwnerId = '507f1f77bcf86cd799439901';
  const coAdminId = '507f1f77bcf86cd799439902';
  let createdAdminPayload = null;
  try {
    Role.findOne = (q) => makeQueryMock({ _id: `role_${q.name}`, name: q.name });
    Workspace.findOne = () => makeQueryMock({ _id: 'ws_1', name: 'Whatypie' });
    WhatsappWaba.updateMany = async () => ({});
    User.findOne = () => makeQueryMock(null);
    User.create = async (d) => {
      createdAdminPayload = { _id: coAdminId, ...d };
      return createdAdminPayload;
    };

    let code = 0;
    let body = null;
    await upsertAccessAccount(
      {
        user: { id: primaryOwnerId, owner_id: primaryOwnerId, role: 'user' },
        body: { desk: 'ADMIN', name: 'Nelamangala Admin', email: 'nelamangala@gmail.com', password: 'N123456' }
      },
      { status(c) { code = c; return this; }, json(b) { body = b; return this; } }
    );
    assert.strictEqual(code, 200);
    assert.strictEqual(body.data.desk, 'ADMIN');
    assert.strictEqual(String(createdAdminPayload.created_by), primaryOwnerId);
    assert.strictEqual(createdAdminPayload.role_key, 'community_admin');

    const resolvedOwner = resolveWorkspaceOwnerId(createdAdminPayload, 'user');
    assert.strictEqual(String(resolvedOwner), primaryOwnerId);

    // Primary owner resolves to own _id
    const primaryOwnerResolved = resolveWorkspaceOwnerId({ _id: primaryOwnerId, created_by: null }, 'user');
    assert.strictEqual(String(primaryOwnerResolved), primaryOwnerId);

    // Verify listIncidents with no department restriction returns all departments for co-admin
    let capturedFilter = null;
    JathreIncident.find = (q) => {
      capturedFilter = q;
      return makeQueryMock([
        { ticket_id: 'JSH-20261223-0001', department: 'POLICE', category: 'MISSING_PERSON' },
        { ticket_id: 'JSH-20261223-0002', department: 'BBMP', category: 'SANITATION' }
      ]);
    };
    JathreIncident.countDocuments = async () => 2;
    let incBody = null;
    await listIncidents(
      { user: { id: coAdminId, owner_id: resolvedOwner, role: 'user', role_key: 'community_admin' }, query: {} },
      { status() { return this; }, json(b) { incBody = b; return this; } }
    );
    assert.strictEqual(incBody.success, true);
    assert.strictEqual(incBody.data.length, 2);
    assert.strictEqual(String(capturedFilter.user_id), primaryOwnerId);
    assert.strictEqual(capturedFilter.department, undefined);
  } finally {
    Role.findOne = origRoleFindOne;
    Workspace.findOne = origWsFindOne;
    WhatsappWaba.updateMany = origWabaUpdate;
    User.findOne = origUserFindOne;
    User.create = origUserCreate;
    JathreIncident.find = origIncFind;
    JathreIncident.countDocuments = origIncCount;
  }
});
