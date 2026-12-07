import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';

const { default: automationEngine } = await import('../utils/automation-engine.js');
const { default: automationCache } = await import('../utils/automation-cache.js');
const { default: unifiedWhatsAppService } = await import('../services/whatsapp/unified-whatsapp.service.js');
const { default: BusinessAPIProvider } = await import('../services/whatsapp/providers/business-api.provider.js');
const { default: metaFlowService } = await import('../services/whatsapp/meta-flow.service.js');
const { handleIncomingMessage } = await import('../controllers/whatsapp-webhook.controller.js');
const { getAvailableNodeTypes } = await import('../controllers/automation.controller.js');
const { default: fivestarMenuService } = await import('../services/fivestar-menu.service.js');
const {
  renderFiveStarCheckoutPage,
  initFiveStarCheckoutPayment,
  completeFiveStarCheckoutPayment
} = await import('../controllers/fivestar-checkout.controller.js');
const {
  buildFiveStarOrderFlow,
  FIVE_STAR_FLOW_NAME,
  resolveFiveStarPhone
} = await import('../scripts/seed-fivestar-order-flow.js');
const {
  AutomationFlow,
  AutomationExecution,
  Contact,
  Tag,
  ContactTag,
  EcommerceOrder,
  EcommerceProduct,
  EcommerceCatalog,
  Message,
  WhatsappPhoneNumber,
  User,
  AIModel,
  Form,
  Submission,
  WabaConfiguration,
  ChatAssignment,
  WorkingHours,
  MessageBot,
  FiveStarCheckoutSession,
  PaymentGatewayConfig
} = await import('../models/index.js');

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
    lean() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); }
  };
  return query;
}

test('Upgrade 1: order_received enriches items (resolving missing product name), customer_name, customer_phone, order_text', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));

  const triggeredEvents = [];
  const fakePhoneDoc = {
    _id: '507f1f77bcf86cd799439011',
    user_id: '507f1f77bcf86cd799439012',
    phone_number_id: 'pn_123',
    display_phone_number: '15550001111',
    waba_id: { _id: '507f1f77bcf86cd799439010', access_token: 'tok_test' }
  };
  const fakeContact = {
    _id: '507f1f77bcf86cd799439013',
    phone_number: '919876543210',
    name: 'Aarav Sharma',
    push_name: 'Aarav',
    last_incoming_message_at: null,
    metadata: {},
    save: async () => fakeContact,
    markModified: () => {}
  };

  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock(fakePhoneDoc)));
  restores.push(stubMethod(Message, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(Message, 'create', async (doc) => ({ _id: 'msg_1', ...doc })));
  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock(fakeContact)));
  restores.push(stubMethod(Contact, 'findById', () => makeQueryMock(fakeContact)));
  restores.push(stubMethod(User, 'findById', () => makeQueryMock(null)));
  restores.push(stubMethod(WabaConfiguration, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(ChatAssignment, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(WorkingHours, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(MessageBot, 'find', () => makeQueryMock([])));
  restores.push(stubMethod(EcommerceProduct, 'find', () => makeQueryMock([
    { retailer_id: 'SKU_LATTE', name: 'Iced Caramel Latte', currency: 'INR' }
  ])));
  restores.push(stubMethod(EcommerceOrder, 'create', async (doc) => ({
    _id: 'order_obj_1',
    ...doc
  })));
  restores.push(stubMethod(automationEngine, 'triggerEvent', async (eventType, data) => {
    triggeredEvents.push({ eventType, data });
  }));

  const req = {
    body: {
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: 'pn_123' },
            messages: [{
              id: 'wamid_order_1',
              from: '919876543210',
              timestamp: '1700000000',
              type: 'order',
              order: {
                id: 'wa_ord_99',
                currency: 'INR',
                text: 'No sugar please',
                product_items: [
                  { product_retailer_id: 'SKU_LATTE', quantity: 2, item_price: 220 },
                  { product_retailer_id: 'SKU_MUFFIN', name: 'Blueberry Muffin', quantity: 1, item_price: 150 }
                ]
              }
            }]
          }
        }]
      }]
    }
  };
  const res = { headersSent: false, sendStatus: () => {} };

  await handleIncomingMessage(req, res);

  const orderEvent = triggeredEvents.find(e => e.eventType === 'order_received');
  assert.ok(orderEvent, 'order_received event must be triggered');
  assert.strictEqual(orderEvent.data.customer_name, 'Aarav Sharma');
  assert.strictEqual(orderEvent.data.customer_phone, '919876543210');
  assert.strictEqual(orderEvent.data.order_text, 'No sugar please');
  assert.strictEqual(orderEvent.data.items.length, 2);
  assert.deepStrictEqual(orderEvent.data.items[0], {
    product_retailer_id: 'SKU_LATTE',
    name: 'Iced Caramel Latte',
    quantity: 2,
    price: 220,
    currency: 'INR'
  });
  assert.deepStrictEqual(orderEvent.data.items[1], {
    product_retailer_id: 'SKU_MUFFIN',
    name: 'Blueberry Muffin',
    quantity: 1,
    price: 150,
    currency: 'INR'
  });

  // Also verify checkOrderTriggerConditions exposes these fields in dataObject
  const flow = {
    triggers: [{
      event_type: 'order_received',
      conditions: { field: 'customer_phone', operator: 'equals', value: '919876543210' }
    }]
  };
  assert.strictEqual(automationEngine.checkOrderTriggerConditions(flow, orderEvent.data), true);
  const textFlow = {
    triggers: [{
      event_type: 'order_received',
      conditions: { field: 'order_text', operator: 'contains', value: 'no sugar' }
    }]
  };
  assert.strictEqual(automationEngine.checkOrderTriggerConditions(textFlow, orderEvent.data), true);
});

test('Upgrade 2: Native catalog & multi-product payloads + send_catalog node', async (t) => {
  const provider = new BusinessAPIProvider();

  const catalogMsg = await provider.buildWhatsAppPayload({
    recipientNumber: '919876543210',
    messageType: 'interactive',
    interactiveType: 'catalog_message',
    messageText: 'Check out our menu',
    footerText: 'Tap to browse',
    thumbnailProductRetailerId: 'SKU_1'
  });
  assert.strictEqual(catalogMsg.interactive.type, 'catalog_message');
  assert.strictEqual(catalogMsg.interactive.action.name, 'catalog_message');
  assert.strictEqual(catalogMsg.interactive.action.parameters.thumbnail_product_retailer_id, 'SKU_1');
  assert.strictEqual(catalogMsg.interactive.footer.text, 'Tap to browse');

  const singleProd = await provider.buildWhatsAppPayload({
    recipientNumber: '919876543210',
    messageType: 'interactive',
    interactiveType: 'product',
    catalogId: 'cat_100',
    productRetailerId: 'SKU_LATTE'
  });
  assert.strictEqual(singleProd.interactive.type, 'product');
  assert.strictEqual(singleProd.interactive.action.catalog_id, 'cat_100');
  assert.strictEqual(singleProd.interactive.action.product_retailer_id, 'SKU_LATTE');

  const manyItems = Array.from({ length: 35 }, (_, i) => ({ product_retailer_id: `SKU_${i + 1}` }));
  const prodList = await provider.buildWhatsAppPayload({
    recipientNumber: '919876543210',
    messageType: 'interactive',
    interactiveType: 'product_list',
    catalogId: 'cat_100',
    headerText: 'Cafe Menu',
    messageText: 'Pick your items',
    sections: [{ title: 'Drinks', product_items: manyItems }]
  });
  assert.strictEqual(prodList.interactive.type, 'product_list');
  assert.strictEqual(prodList.interactive.header.text, 'Cafe Menu');
  assert.strictEqual(prodList.interactive.action.catalog_id, 'cat_100');
  assert.strictEqual(prodList.interactive.action.sections[0].product_items.length, 30);

  // Verify send_catalog node execution
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));
  let capturedSend = null;
  restores.push(stubMethod(unifiedWhatsAppService, 'sendMessage', async (userId, params) => {
    capturedSend = { userId, params };
    return { provider: 'business_api', messageId: 'msg_cat_1' };
  }));
  restores.push(stubMethod(EcommerceCatalog, 'findOne', () => makeQueryMock(null)));

  const res = await automationEngine.executeNode({
    id: 'node_cat',
    type: 'send_catalog',
    parameters: {
      recipient: '{{senderNumber}}',
      interactive_type: 'product_list',
      catalog_id: 'cat_200',
      header_text: 'Specials',
      body_text: 'Today specials',
      sections: [{ title: 'Featured', product_items: [{ product_retailer_id: 'SKU_A' }] }]
    }
  }, { nodes: [], connections: [] }, { userId: 'u_1', senderNumber: '919876543210' }, []);

  assert.strictEqual(res.success, true);
  assert.strictEqual(capturedSend.params.interactiveType, 'product_list');
  assert.strictEqual(capturedSend.params.catalogId, 'cat_200');
  assert.strictEqual(capturedSend.params.sections[0].product_items[0].product_retailer_id, 'SKU_A');
});

test('Upgrade 3: executeAIResponseNode calls mocked AI model with parse_json and handles invalid JSON safely', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));

  const fakeModel = {
    _id: '507f1f77bcf86cd799439099',
    provider: 'openai',
    model_id: 'gpt-4o-mini',
    config: { temperature: 0.2 }
  };

  restores.push(stubMethod(AIModel, 'findOne', () => makeQueryMock(fakeModel)));

  let capturedPrompt = null;
  let capturedKey = null;
  restores.push(stubMethod(automationEngine, 'callAIModel', async (userId, model, apiKey, prompt) => {
    capturedKey = apiKey;
    capturedPrompt = prompt;
    return '```json\n{"order_type":"dine_in","items":[{"name":"Latte","qty":2}]}\n```';
  }));

  const validRes = await automationEngine.executeAIResponseNode({
    id: 'ai_1',
    type: 'ai_response',
    parameters: {
      ai_model: fakeModel._id,
      api_key: 'sk-test-raw',
      prompt_template: 'Menu: {{menu}}\nUser: {{last_user_message}}',
      output_variable: 'parsed_order',
      parse_json: true
    }
  }, {
    userId: 'u_1',
    menu: [{ id: 1, name: 'Latte' }],
    last_user_message: '2 lattes dine in'
  });

  assert.strictEqual(validRes.success, true);
  assert.strictEqual(capturedKey, 'sk-test-raw');
  assert.ok(capturedPrompt.includes('[{"id":1,"name":"Latte"}]'), 'Objects in prompt should serialize to JSON');
  assert.deepStrictEqual(validRes.output.parsed_order, {
    order_type: 'dine_in',
    items: [{ name: 'Latte', qty: 2 }]
  });
  assert.strictEqual(validRes.output.ai_parse_error, null);

  // Invalid JSON should expose ai_parse_error without crashing
  restores.push(stubMethod(automationEngine, 'callAIModel', async () => 'Sorry, I did not understand that.'));

  const invalidRes = await automationEngine.executeAIResponseNode({
    id: 'ai_2',
    type: 'ai_response',
    parameters: {
      ai_model: fakeModel._id,
      api_key: 'sk-test-raw',
      prompt_template: 'Parse: {{last_user_message}}',
      output_variable: 'parsed_order',
      parse_json: true
    }
  }, {
    userId: 'u_1',
    last_user_message: 'hello?'
  });

  assert.strictEqual(invalidRes.success, true);
  assert.ok(typeof invalidRes.output.ai_parse_error === 'string' && invalidRes.output.ai_parse_error.length > 0);
  assert.strictEqual(invalidRes.output.parsed_order, 'Sorry, I did not understand that.');
});

test('Upgrade 4: form_submitted trigger execution & send_flow node', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));

  // 1. Test MetaFlowService.handleFlowSubmission emits form_submitted
  const emitted = [];
  restores.push(stubMethod(Submission, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(Form, 'findOne', () => makeQueryMock({
    _id: 'form_1',
    user_id: 'user_1',
    name: 'Order Form',
    fields: [{ id: 'f1', name: 'table_no', label: 'Table No' }],
    flow: { flow_id: 'meta_flow_123' }
  })));
  restores.push(stubMethod(Submission, 'create', async (doc) => ({ _id: 'sub_1', ...doc })));
  restores.push(stubMethod(Form, 'findByIdAndUpdate', async () => ({})));
  restores.push(stubMethod(automationEngine, 'triggerEvent', async (evt, payload) => {
    emitted.push({ evt, payload });
  }));

  await metaFlowService.handleFlowSubmission(
    {
      from: '919876543210',
      interactive: {
        type: 'nfm_reply',
        nfm_reply: {
          flow_id: 'meta_flow_123',
          flow_token: 'tok_abc',
          response_json: JSON.stringify({ table_no: 'T5', notes: 'Extra hot' })
        }
      }
    },
    { _id: 'pn_doc_1', user_id: 'user_1', display_phone_number: '15550001111', waba_id: 'waba_1' },
    { _id: 'contact_1' }
  );

  assert.strictEqual(emitted.length, 1);
  assert.strictEqual(emitted[0].evt, 'form_submitted');
  assert.strictEqual(emitted[0].payload.form_id, 'form_1');
  assert.strictEqual(emitted[0].payload.flow_id, 'meta_flow_123');
  assert.strictEqual(emitted[0].payload.data.table_no, 'T5');

  // 2. Test handleFormSubmitted executes matching flow
  restores.pop()(); // restore triggerEvent to real method
  const matchingFlow = {
    _id: 'flow_form_1',
    name: 'Handle Order Form',
    user_id: 'user_1',
    is_active: true,
    deleted_at: null,
    triggers: [{
      event_type: 'form_submitted',
      conditions: { field: 'data.table_no', operator: 'equals', value: 'T5' }
    }],
    nodes: [{ id: 'trig_1', type: 'trigger', parameters: {} }],
    connections: []
  };

  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock({ _id: 'contact_1', name: 'Aarav' })));
  restores.push(stubMethod(automationCache, 'getUserActiveFlows', async () => [
    { flow_id: 'flow_form_1', event_type: 'form_submitted' }
  ]));
  restores.push(stubMethod(automationCache, 'getFlow', () => matchingFlow));

  const executedFlows = [];
  restores.push(stubMethod(automationEngine, 'executeFlow', async (flow, input) => {
    executedFlows.push({ flowId: flow._id, input });
    return { success: true };
  }));

  await automationEngine.triggerEvent('form_submitted', emitted[0].payload);
  assert.strictEqual(executedFlows.length, 1);
  assert.strictEqual(executedFlows[0].flowId, 'flow_form_1');
  assert.strictEqual(executedFlows[0].input.data.table_no, 'T5');

  // 3. Test send_flow node
  let sentFlowParams = null;
  restores.push(stubMethod(unifiedWhatsAppService, 'sendMessage', async (userId, params) => {
    sentFlowParams = params;
    return { provider: 'business_api', messageId: 'msg_flow_1' };
  }));

  const flowNodeRes = await automationEngine.executeNode({
    id: 'sf_1',
    type: 'send_flow',
    parameters: {
      recipient: '{{senderNumber}}',
      flow_id: 'meta_flow_123',
      flow_cta: 'Order Now',
      body_text: 'Tap below to place your order',
      header_text: 'FloCafe',
      footer_text: 'Fast checkout',
      screen_name: 'ORDER_SCREEN',
      flow_data: { customer_phone: '{{senderNumber}}', items: '{{items}}' }
    }
  }, { nodes: [], connections: [] }, {
    userId: 'user_1',
    senderNumber: '919876543210',
    items: [{ id: 'coffee', qty: 1 }]
  }, []);

  assert.strictEqual(flowNodeRes.success, true);
  assert.strictEqual(sentFlowParams.interactiveType, 'flow');
  assert.strictEqual(sentFlowParams.flowId, 'meta_flow_123');
  assert.strictEqual(sentFlowParams.screenName, 'ORDER_SCREEN');
  assert.deepStrictEqual(sentFlowParams.flowData.items, [{ id: 'coffee', qty: 1 }]);
});

test('Upgrade 5a: executeApiNode raw JSON/array body substitution & api_ok / api_status branching', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));

  let capturedFetchArgs = null;
  restores.push(stubMethod(globalThis, 'fetch', async (url, init) => {
    capturedFetchArgs = { url, init };
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({ order_ref: 'FC-9001', total: 440 })
    };
  }));

  const itemsPayload = [
    { product_retailer_id: 'SKU_LATTE', name: 'Iced Caramel Latte', quantity: 2, price: 220 }
  ];

  const apiResult = await automationEngine.executeApiNode({
    id: 'api_1',
    type: 'api',
    parameters: {
      url: 'https://pos.example.com/submit_order',
      method: 'POST',
      headers: { Authorization: 'Bearer tok_1' },
      body: {
        customer_name: '{{customer_name}}',
        customer_phone: '{{customer_phone}}',
        items: '{{items}}',
        raw_items: '{{{items}}}',
        json_items: '{{json items}}'
      },
      response_mapping: [
        { response_path: 'order_ref', variable_name: 'pos_order_ref' }
      ]
    }
  }, {
    userId: 'u_1',
    customer_name: 'Aarav',
    customer_phone: '919876543210',
    items: itemsPayload
  });

  assert.strictEqual(apiResult.success, true);
  assert.strictEqual(apiResult.output.api_ok, true);
  assert.strictEqual(apiResult.output.api_status, 201);
  assert.strictEqual(apiResult.output.pos_order_ref, 'FC-9001');

  const sentBody = JSON.parse(capturedFetchArgs.init.body);
  assert.strictEqual(sentBody.customer_name, 'Aarav');
  assert.ok(Array.isArray(sentBody.items), 'items must be a real JSON array, not stringified');
  assert.deepStrictEqual(sentBody.items, itemsPayload);
  assert.deepStrictEqual(sentBody.raw_items, itemsPayload);
  assert.deepStrictEqual(sentBody.json_items, itemsPayload);

  // Also verify flow branching on api_ok == false / api_status >= 400
  restores.push(stubMethod(globalThis, 'fetch', async () => ({
    ok: false,
    status: 422,
    text: async () => JSON.stringify({ error: 'Invalid item' })
  })));
  restores.push(stubMethod(AutomationExecution, 'create', async (doc) => ({ _id: 'exec_api_fail', ...doc })));
  restores.push(stubMethod(AutomationExecution, 'findByIdAndUpdate', async () => ({})));
  restores.push(stubMethod(AutomationFlow, 'findByIdAndUpdate', async () => ({})));

  let failBranchRan = false;
  let successBranchRan = false;
  restores.push(stubMethod(unifiedWhatsAppService, 'sendMessage', async (uid, params) => {
    if (params.messageText === 'Order failed') failBranchRan = true;
    if (params.messageText === 'Order confirmed') successBranchRan = true;
    return { provider: 'business_api', messageId: 'm_1' };
  }));

  const branchFlow = {
    _id: 'flow_api_branch',
    user_id: 'u_1',
    nodes: [
      { id: 't1', type: 'trigger', parameters: {} },
      { id: 'a1', type: 'api', parameters: { url: 'https://pos.example.com/submit_order', method: 'POST', body: { items: '{{items}}' } } },
      {
        id: 'c1',
        type: 'condition',
        parameters: {
          conditions: [
            { id: 'ok', field: 'api_ok', operator: 'equals', value: true, sourceHandle: 'h_ok' },
            { id: 'err', field: 'api_status', operator: 'greater_than_or_equal', value: 400, sourceHandle: 'h_err' }
          ]
        }
      },
      { id: 'm_ok', type: 'send_message', parameters: { recipient: '{{senderNumber}}', message_template: 'Order confirmed' } },
      { id: 'm_err', type: 'send_message', parameters: { recipient: '{{senderNumber}}', message_template: 'Order failed' } }
    ],
    connections: [
      { id: 'e1', source: 't1', target: 'a1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 'a1', target: 'c1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e3', source: 'c1', target: 'm_ok', sourceHandle: 'h_ok', targetHandle: 'in' },
      { id: 'e4', source: 'c1', target: 'm_err', sourceHandle: 'h_err', targetHandle: 'in' }
    ]
  };

  await automationEngine.executeFlow(branchFlow, { userId: 'u_1', senderNumber: '919876543210', items: itemsPayload });
  assert.strictEqual(successBranchRan, false);
  assert.strictEqual(failBranchRan, true, 'Downstream condition node must branch on api_status >= 400 / api_ok == false');
});

test('Upgrade 5b: executeSendMessageNode dynamic list generation with filtering, 24-char title & 10-row limits', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));

  let capturedListParams = null;
  restores.push(stubMethod(unifiedWhatsAppService, 'sendMessage', async (userId, params) => {
    capturedListParams = params.listParams;
    return { provider: 'business_api', messageId: 'msg_list_1' };
  }));

  const dynamicMenu = [
    { id: 'sold_out', name: 'Sold Out Item', description: 'Unavailable', stock_status: 'out_of_stock' },
    ...Array.from({ length: 14 }, (_, i) => ({
      id: `item_${i + 1}`,
      name: `Very Long Gourmet Coffee Name #${i + 1}`,
      description: 'A'.repeat(90),
      stock_status: 'in_stock'
    }))
  ];

  const listResult = await automationEngine.executeSendMessageNode({
    id: 'msg_1',
    type: 'send_message',
    parameters: {
      recipient: '{{senderNumber}}',
      interactive_type: 'list',
      list_params: {
        header: 'FloCafe Menu',
        body: 'Choose an item',
        buttonTitle: 'View Menu',
        sectionTitle: 'Beverages',
        dynamic_items_path: 'api_response.items',
        title_field: 'name',
        description_field: 'description',
        id_field: 'id',
        filter_field: 'stock_status',
        filter_value: 'in_stock'
      }
    }
  }, {
    userId: 'u_1',
    senderNumber: '919876543210',
    api_response: { items: dynamicMenu }
  });

  assert.strictEqual(listResult.success, true);
  assert.strictEqual(capturedListParams.items.length, 10, 'Dynamic list must be clamped to 10 rows');
  assert.ok(!capturedListParams.items.some(it => it.id === 'sold_out'), 'Out of stock item should be filtered out');
  for (const row of capturedListParams.items) {
    assert.ok(row.title.length <= 24, `Title "${row.title}" exceeds 24 chars`);
    assert.ok(row.description.length <= 72, `Description length ${row.description.length} exceeds 72 chars`);
  }
});

test('Upgrade 6: Concurrent wait_for_reply executions do not cross-talk; resume stores interactive_id & respects timeout_hours', async (t) => {
  const restores = [];
  t.after(() => restores.reverse().forEach(fn => fn()));

  const executionDb = new Map();
  let createCounter = 0;

  restores.push(stubMethod(AutomationExecution, 'create', async (doc) => {
    const id = `exec_${++createCounter}`;
    const record = { _id: id, ...doc, updated_at: new Date(), created_at: new Date() };
    executionDb.set(id, record);
    return record;
  }));

  restores.push(stubMethod(AutomationExecution, 'findByIdAndUpdate', async (id, update) => {
    const existing = executionDb.get(id) || { _id: id };
    const updated = { ...existing, ...update, updated_at: new Date() };
    executionDb.set(id, updated);
    return updated;
  }));

  const flow = {
    _id: 'flow_concurrent',
    name: 'Concurrent Order Flow',
    user_id: 'u_1',
    nodes: [
      { id: 'trig', type: 'trigger', parameters: {} },
      { id: 'wait', type: 'wait_for_reply', parameters: { variable_name: 'menu_choice', timeout_hours: 2 } },
      { id: 'after', type: 'action', parameters: { action_type: 'log' } }
    ],
    connections: [
      { id: 'c1', source: 'trig', target: 'wait', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'c2', source: 'wait', target: 'after', sourceHandle: 'out', targetHandle: 'in' }
    ]
  };

  // Run two concurrent flows that both hit wait_for_reply
  await Promise.all([
    automationEngine.executeFlow(flow, { userId: 'u_1', senderNumber: '911111111111' }),
    automationEngine.executeFlow(flow, { userId: 'u_1', senderNumber: '922222222222' })
  ]);

  const rec1 = executionDb.get('exec_1');
  const rec2 = executionDb.get('exec_2');
  assert.strictEqual(rec1.status, 'waiting');
  assert.strictEqual(rec2.status, 'waiting');
  assert.strictEqual(rec1.contact_identifier, '911111111111');
  assert.strictEqual(rec2.contact_identifier, '922222222222');
  assert.strictEqual(rec1.waiting_for_node_id, 'wait');
  assert.strictEqual(rec2.waiting_for_node_id, 'wait');

  // Verify resume stores interactive_id & [variableName]_id and clears waiting_for_node_id / next_node_id
  restores.push(stubMethod(AutomationFlow, 'findByIdAndUpdate', async () => ({})));
  await automationEngine.resumeExecution(
    flow,
    rec1,
    { message: 'Iced Latte', interactive_id: 'item_latte_1' },
    { messageContext: { text: { body: 'Iced Latte' } } }
  );

  const resumed1 = executionDb.get('exec_1');
  assert.strictEqual(resumed1.status, 'success');
  assert.strictEqual(resumed1.waiting_for_node_id, null);
  assert.strictEqual(resumed1.next_node_id, null);
  assert.strictEqual(resumed1.output_data.menu_choice, 'Iced Latte');
  assert.strictEqual(resumed1.output_data.menu_choice_id, 'item_latte_1');
  assert.strictEqual(resumed1.output_data.interactive_id, 'item_latte_1');

  // Verify timeout_hours marks expired waiting execution as timed_out and allows new trigger matching
  const expiredExec = {
    _id: 'exec_expired',
    flow_id: 'flow_concurrent',
    user_id: 'u_1',
    status: 'waiting',
    waiting_for_node_id: 'wait',
    next_node_id: 'after',
    contact_identifier: '933333333333',
    input_data: { userId: 'u_1', senderNumber: '933333333333' },
    updated_at: new Date(Date.now() - 5 * 3600 * 1000) // 5 hours ago (> 2h timeout)
  };
  executionDb.set('exec_expired', expiredExec);

  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(automationCache, 'getUserActiveFlows', async () => [
    { flow_id: 'flow_fresh', event_type: 'message_received' }
  ]));
  const freshFlow = {
    _id: 'flow_fresh',
    name: 'Fresh Greeting Flow',
    user_id: 'u_1',
    is_active: true,
    deleted_at: null,
    triggers: [{ event_type: 'message_received', conditions: {} }],
    nodes: [{ id: 't1', type: 'trigger', parameters: {} }],
    connections: []
  };
  restores.push(stubMethod(automationCache, 'getFlow', () => freshFlow));
  restores.push(stubMethod(AutomationExecution, 'findOne', () => makeQueryMock(expiredExec)));
  restores.push(stubMethod(AutomationFlow, 'findById', () => makeQueryMock(flow)));

  let freshStarted = false;
  restores.push(stubMethod(automationEngine, 'executeFlow', async (f) => {
    if (f._id === 'flow_fresh') freshStarted = true;
    return { success: true };
  }));

  await automationEngine.handleMessageReceived({
    userId: 'u_1',
    senderNumber: '933333333333',
    recipientNumber: '15550001111',
    message: 'Hi',
    messageType: 'text'
  });

  const timedOutRecord = executionDb.get('exec_expired');
  assert.strictEqual(timedOutRecord.status, 'timed_out');
  assert.strictEqual(timedOutRecord.waiting_for_node_id, null);
  assert.strictEqual(timedOutRecord.next_node_id, null);
  assert.strictEqual(freshStarted, true, 'New trigger flow should run after expired wait_for_reply');
});

test('Node types registry exposes send_catalog, send_flow, form_submitted, dynamic list & AI params', async () => {
  let payload = null;
  await getAvailableNodeTypes({}, {
    json: (data) => { payload = data; },
    status: () => ({ json: () => {} })
  });

  assert.strictEqual(payload.success, true);
  const byId = Object.fromEntries(payload.data.map(n => [n.id, n]));
  assert.ok(byId.send_catalog, 'send_catalog node type must be registered');
  assert.ok(byId.send_flow, 'send_flow node type must be registered');

  const triggerEvents = byId.trigger.parameters.find(p => p.name === 'event_type').options.map(o => o.value);
  assert.ok(triggerEvents.includes('form_submitted'), 'form_submitted must be in trigger event_type options');

  const aiParams = byId.ai_response.parameters.map(p => p.name);
  assert.ok(aiParams.includes('output_variable'));
  assert.ok(aiParams.includes('parse_json'));
});

test('Five Star No-AI Order Booking flow: full dynamic menu, photos, recommendations, and payment-gated checkout', async (t) => {
  const restores = [];
  t.after(() => {
    fivestarMenuService.clearCache();
    for (const file of ['9ffwvb.jpg', 'grill_1.jpg', 'snack_11.jpg']) {
      try {
        fs.unlinkSync(path.join(process.cwd(), 'uploads', 'fivestar-menu', file));
      } catch {}
    }
    restores.reverse().forEach(fn => fn());
  });

  const fiveStarPhone = {
    _id: '507f1f77bcf86cd799439501',
    user_id: { _id: '507f1f77bcf86cd799439502', email: 'fivestar@example.com' },
    phone_number_id: '1415694178296038',
    display_phone_number: '+91 98864 26278',
    verified_name: 'Five Star Chicken Nelamangala'
  };
  const otherPhone = {
    _id: '507f1f77bcf86cd799439599',
    user_id: { _id: '507f1f77bcf86cd799439502', email: 'fivestar@example.com' },
    phone_number_id: 'meta_pn_other',
    display_phone_number: '919886438778',
    verified_name: 'Other Restaurant'
  };

  // 1. Phone resolver scoping checks
  assert.strictEqual(resolveFiveStarPhone([fiveStarPhone, otherPhone], {}).length, 1);
  assert.strictEqual(resolveFiveStarPhone([fiveStarPhone, otherPhone], {})[0]._id, fiveStarPhone._id);
  assert.strictEqual(resolveFiveStarPhone([fiveStarPhone, otherPhone], { phone: '919886426278' })[0]._id, fiveStarPhone._id);
  assert.strictEqual(resolveFiveStarPhone([fiveStarPhone, otherPhone], { 'phone-number-id': '1415694178296038' })[0]._id, fiveStarPhone._id);
  assert.strictEqual(resolveFiveStarPhone([fiveStarPhone, otherPhone], { email: 'fivestar@example.com' }).length, 2);

  // 2. Mongoose schema validation & structural constraints
  const flowObj = buildFiveStarOrderFlow(fiveStarPhone);
  assert.strictEqual(flowObj.name, FIVE_STAR_FLOW_NAME);
  assert.strictEqual(flowObj.user_id, fiveStarPhone.user_id._id);

  const flowDoc = new AutomationFlow(flowObj);
  const validationErr = flowDoc.validateSync();
  assert.strictEqual(validationErr, undefined, `Schema validation failed: ${validationErr?.message}`);

  // No AI nodes, no table_number, and no unpaid submit_order anywhere
  assert.strictEqual(flowObj.nodes.some(n => n.type === 'ai_response'), false, 'Flow must contain zero AI nodes');
  assert.strictEqual(JSON.stringify(flowObj).includes('table_number'), false, 'Flow must not contain table_number');
  assert.strictEqual(JSON.stringify(flowObj).includes('submit_order'), false, 'Flow must not auto-submit unpaid bookings');

  // Every wait_for_reply node must have exactly 1 outgoing connection
  for (const node of flowObj.nodes.filter(n => n.type === 'wait_for_reply')) {
    const outgoing = flowObj.connections.filter(c => c.source === node.id);
    assert.strictEqual(outgoing.length, 1, `wait_for_reply node ${node.id} must have exactly 1 outgoing connection`);
  }

  // Every connection must use UI-compatible handles
  for (const c of flowObj.connections) {
    assert.strictEqual(c.targetHandle, 'tgt', `Connection ${c.id} targetHandle must be 'tgt'`);
    const srcNode = flowObj.nodes.find(n => n.id === c.source);
    if (srcNode.type === 'condition') {
      const validCondHandles = [
        ...(srcNode.parameters.conditions || []).map(cond => cond.sourceHandle || cond.id),
        'no_match'
      ];
      assert.ok(validCondHandles.includes(c.sourceHandle), `Condition edge ${c.id} has invalid handle ${c.sourceHandle}`);
    } else {
      assert.strictEqual(c.sourceHandle, 'src', `Standard edge ${c.id} sourceHandle must be 'src'`);
    }
  }

  // Trigger condition scoping
  assert.strictEqual(
    automationEngine.checkMessageTriggerConditions(
      flowObj,
      'Hi',
      '919876543210',
      fiveStarPhone.display_phone_number,
      'text',
      null,
      { whatsappPhoneNumberId: fiveStarPhone._id }
    ),
    true
  );
  assert.strictEqual(
    automationEngine.checkMessageTriggerConditions(
      flowObj,
      'Hi',
      '919876543210',
      otherPhone.display_phone_number,
      'text',
      null,
      { whatsappPhoneNumberId: otherPhone._id }
    ),
    false
  );

  // Validate static Meta button limits
  for (const node of flowObj.nodes.filter(n => n.type === 'send_message' && n.parameters?.interactive_type === 'button')) {
    assert.ok(node.parameters.button_params.length <= 3, `${node.id} exceeds 3 buttons`);
    for (const btn of node.parameters.button_params) {
      if (!btn.title.includes('{{')) {
        assert.ok(btn.title.length <= 20, `Button "${btn.title}" in ${node.id} exceeds 20 chars`);
      }
    }
  }

  // 3. Mock 11 categories & 25+ items (including 19 in Snack Attack + WebP/JPEG data URIs + bestseller)
  const sampleJpegBase64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
  const sampleWebpBase64 = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

  const mockCategories = [
    { id: 'ge5rhg', name: 'ADD-ON', slug: 'add-on', sort_order: 0 },
    { id: 'nlrv16', name: 'Grill Chicken', slug: 'grill-chicken', sort_order: 1 },
    { id: 'h8xbda', name: 'Value Combos Veg', slug: 'value-combos-veg', sort_order: 2 },
    { id: 'cat-combos', name: 'Value Combos Non Veg', slug: 'value-combos-non-veg', sort_order: 3 },
    { id: 'cat-signature', name: 'Signature Range', slug: 'signature-range', sort_order: 4 },
    { id: 'cat-burgers', name: 'Burgers & Wraps', slug: 'burgers-wraps', sort_order: 5 },
    { id: 'cat-veggie', name: 'Veggie Surprise', slug: 'veggie-surprise', sort_order: 6 },
    { id: 'cat-bowls', name: 'Rice Bowls & Sandwiches', slug: 'rice-bowls-sandwiches', sort_order: 7 },
    { id: 'cat-snacks', name: 'Snack Attack', slug: 'snack-attack', sort_order: 8 },
    { id: 'cat-desserts', name: 'Desserts & Treats', slug: 'desserts-treats', sort_order: 9 },
    { id: 'cat-beverages', name: 'Shakes & Coolers', slug: 'beverages', sort_order: 10 }
  ];

  const mockItems = [
    { id: '9ffwvb', name: 'Fries & Pepsi', description: 'Regular Fries & Pepsi 250ML', price: 69, category_id: 'ge5rhg', category_name: 'ADD-ON', stock_status: 'in_stock', is_active: true, image: `data:image/jpeg;base64,${sampleJpegBase64}` },
    { id: 'grill_1', name: 'Peri Peri Grill', description: 'Juicy grilled chicken', price: 249, category_id: 'nlrv16', category_name: 'Grill Chicken', stock_status: 'in_stock', is_active: true, isBestseller: true, image: `data:image/webp;base64,${sampleWebpBase64}` },
    { id: 'veg_1', name: 'Veg Value Combo', description: 'Veg burger + fries + coke', price: 199, category_id: 'h8xbda', category_name: 'Value Combos Veg', stock_status: 'in_stock', is_active: true, image: '' },
    { id: 'nv_1', name: 'Beast Feast Combo', description: 'Chicken feast', price: 399, category_id: 'cat-combos', category_name: 'Value Combos Non Veg', stock_status: 'in_stock', is_active: true, image: '' },
    { id: 'sig_1', name: 'Thai Crispy Wings', description: 'Crispy wings', price: 189, category_id: 'cat-signature', category_name: 'Signature Range', stock_status: 'in_stock', is_active: true, image: '' },
    { id: 'bur_1', name: 'Crispy Chicken Burger', description: 'Crispy burger', price: 149, category_id: 'cat-burgers', category_name: 'Burgers & Wraps', stock_status: 'in_stock', is_active: true, image: '' },
    { id: 'vgs_1', name: 'Cheese Pizza', description: 'Cheesy slice', price: 69, category_id: 'cat-veggie', category_name: 'Veggie Surprise', stock_status: 'in_stock', is_active: true, image: '' },
    { id: 'bwl_1', name: 'Chicken Rice Bowl', description: 'Hearty rice bowl', price: 179, category_id: 'cat-bowls', category_name: 'Rice Bowls & Sandwiches', stock_status: 'in_stock', is_active: true, image: '' },
    ...Array.from({ length: 19 }, (_, idx) => ({
      id: `snack_${idx + 1}`,
      name: `Snack Item #${idx + 1}`,
      description: `Crispy snack #${idx + 1}`,
      price: 99 + idx,
      category_id: 'cat-snacks',
      category_name: 'Snack Attack',
      stock_status: 'in_stock',
      is_active: true,
      image: idx === 10 ? `data:image/jpeg;base64,${sampleJpegBase64}` : ''
    })),
    { id: 'des_1', name: 'Choco Lava Cake', description: 'Warm chocolate cake', price: 89, category_id: 'cat-desserts', category_name: 'Desserts & Treats', stock_status: 'in_stock', is_active: true, image: '' },
    { id: 'bev_1', name: 'Blue Curacao Cooler', description: 'Chilled cooler', price: 79, category_id: 'cat-beverages', category_name: 'Shakes & Coolers', stock_status: 'in_stock', is_active: true, image: '' }
  ];

  const executionDb = new Map();
  const checkoutDb = new Map();
  let execSeq = 0;
  const sentMessages = [];
  const fetchCalls = [];
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://api.whatypie.example';
  restores.push(() => {
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
  });

  // Mock WebP -> JPEG converter so test validates conversion without requiring sharp binary
  fivestarMenuService.imageConverter = async () => Buffer.from(sampleJpegBase64, 'base64');
  fivestarMenuService.clearCache();

  restores.push(stubMethod(FiveStarCheckoutSession, 'create', async (doc) => {
    const rec = {
      ...doc,
      save: async () => rec
    };
    checkoutDb.set(doc.token, rec);
    return rec;
  }));
  restores.push(stubMethod(FiveStarCheckoutSession, 'findOne', (query) => {
    const rec = checkoutDb.get(query?.token) || null;
    return makeQueryMock(rec);
  }));
  restores.push(stubMethod(PaymentGatewayConfig, 'findOne', () => makeQueryMock(null)));

  restores.push(stubMethod(AutomationExecution, 'create', async (doc) => {
    const id = `fs_exec_${++execSeq}`;
    const rec = { _id: id, ...doc, updated_at: new Date(), created_at: new Date() };
    executionDb.set(id, rec);
    return rec;
  }));
  restores.push(stubMethod(AutomationExecution, 'findByIdAndUpdate', async (id, update) => {
    const prev = executionDb.get(id) || { _id: id };
    const next = { ...prev, ...update, updated_at: new Date() };
    executionDb.set(id, next);
    return next;
  }));
  restores.push(stubMethod(AutomationFlow, 'findByIdAndUpdate', async () => ({})));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findById', () => makeQueryMock(null)));
  restores.push(stubMethod(unifiedWhatsAppService, 'sendMessage', async (userId, params) => {
    sentMessages.push(params);
    return { provider: 'business_api', messageId: `msg_${sentMessages.length}` };
  }));
  restores.push(stubMethod(globalThis, 'fetch', async (url, init) => {
    fetchCalls.push({ url, init });
    if (url.includes('action=menu')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          store_open: true,
          status_text: 'Open Now',
          message: 'Kitchen Active',
          payment_config: {
            razorpay_enabled: true,
            razorpay_key_id: 'rzp_live_test123'
          },
          categories: mockCategories,
          items: mockItems
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('action=submit_order')) {
      const body = JSON.parse(init?.body || '{}');
      assert.strictEqual(body.payment_status, 'paid');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          order_number: 'ORD-555',
          bill_url: '/order?order_id=ORD-555'
        }),
        text: async () => '{}'
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }));

  // 3a. Non-Five-Star phone blocked
  const nonFiveStarRes = await automationEngine.executeFlow(flowObj, {
    event_type: 'message_received',
    message: 'Hi',
    senderNumber: '919111111111',
    userId: fiveStarPhone.user_id._id,
    contactId: 'contact_other',
    whatsappPhoneNumberId: otherPhone._id
  });
  assert.strictEqual(nonFiveStarRes.success, true);
  assert.strictEqual(fetchCalls.length, 0);
  assert.strictEqual(sentMessages.length, 0);

  // 3b. Full dynamic flow: Hi -> Browse Full Menu -> Page 2 categories -> Snack Attack (19 items) -> Page 2 item (with photo!) -> Qty 2 -> Add-On (Fries & Pepsi) -> Dine-In -> Name -> Proceed to Pay
  const startRes = await automationEngine.executeFlow(flowObj, {
    event_type: 'message_received',
    message: 'Hi',
    senderNumber: '919876543210',
    userId: fiveStarPhone.user_id._id,
    contactId: 'contact_fs_1',
    whatsappPhoneNumberId: fiveStarPhone._id
  });
  assert.strictEqual(startRes.status, 'waiting');
  let activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_mode');

  // Tap Browse Full Menu -> sees Page 1 of categories (with More Categories)
  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: 'Browse Full Menu', interactive_id: 'mode_menu' },
    { messageContext: { text: { body: 'Browse Full Menu' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_cat');
  const catPage1 = sentMessages[sentMessages.length - 1].listParams;
  assert.ok(catPage1.items.some(r => r.id === 'cat_recs'), 'Category page 1 includes Chef Specials');
  assert.ok(catPage1.items.some(r => r.id === 'cat_page_next'), 'Category page 1 includes More Categories pagination');

  // Tap More Categories -> sees Snack Attack, Desserts, Shakes & Coolers
  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: 'More Categories', interactive_id: 'cat_page_next' },
    { messageContext: { text: { body: 'More Categories' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_cat');
  const catPage2 = sentMessages[sentMessages.length - 1].listParams;
  assert.ok(catPage2.items.some(r => r.id === 'cat_cat-snacks'), 'Category page 2 exposes Snack Attack');

  // Select Snack Attack (19 items) -> Paginate Next Items -> Select snack_11 (₹109, has photo)
  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: 'Snack Attack', interactive_id: 'cat_cat-snacks' },
    { messageContext: { text: { body: 'Snack Attack' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_item');

  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: 'Next Items', interactive_id: 'item_page_next' },
    { messageContext: { text: { body: 'Next Items' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_item');
  const snackPage2 = sentMessages[sentMessages.length - 1].listParams;
  assert.ok(snackPage2.items.some(r => r.id === 'snack_11'), 'Snack Attack page 2 exposes snack_11');

  // Select snack_11 -> should send item photo + ask qty
  const msgCountBeforeItem = sentMessages.length;
  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: 'Snack Item #11 ₹109', interactive_id: 'snack_11' },
    { messageContext: { text: { body: 'Snack Item #11 ₹109' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_qty');
  const itemSentSlice = sentMessages.slice(msgCountBeforeItem);
  assert.ok(itemSentSlice.some(m => m.messageType === 'image' && m.mediaUrl.endsWith('.jpg')), 'Selected item photo must be sent');

  // Qty 2 -> should send Add-On recommendation (Fries & Pepsi ₹69) with photo
  const msgCountBeforeQty = sentMessages.length;
  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: '2', interactive_id: 'qty_2' },
    { messageContext: { text: { body: '2' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_addon');
  const addonSlice = sentMessages.slice(msgCountBeforeQty);
  assert.ok(addonSlice.some(m => m.messageType === 'image'), 'Add-on photo must be sent');
  assert.ok(addonSlice.some(m => m.interactiveType === 'button' && m.buttonParams.some(b => b.id === 'addon_add' && b.title === 'Add (+₹69)')));

  // Accept add-on -> lands on Cart decision -> Add More Items -> add Peri Peri Grill -> Checkout
  await automationEngine.resumeExecution(
    flowObj,
    activeExec,
    { message: 'Add (+₹69)', interactive_id: 'addon_add' },
    { messageContext: { text: { body: 'Add (+₹69)' } } }
  );
  activeExec = executionDb.get('fs_exec_2');
  assert.strictEqual(activeExec.waiting_for_node_id, 'wait_cart_action');
  const firstCartMsg = sentMessages[sentMessages.length - 1];
  assert.ok(firstCartMsg.messageText.includes('Snack Item #11'), 'Cart summary shows primary item');
  assert.ok(firstCartMsg.messageText.includes('Fries & Pepsi'), 'Cart summary shows add-on');

  for (const step of [
    { message: 'Add More Items', interactive_id: 'cart_add_more', expectedWait: 'wait_cat' },
    { message: 'Grill Chicken', interactive_id: 'cat_nlrv16', expectedWait: 'wait_item' },
    { message: 'Peri Peri Grill ₹249', interactive_id: 'grill_1', expectedWait: 'wait_qty' },
    { message: '1', interactive_id: 'qty_1', expectedWait: 'wait_addon' },
    { message: 'Skip Add-On', interactive_id: 'addon_skip', expectedWait: 'wait_cart_action' },
    { message: 'Proceed to Checkout', interactive_id: 'cart_checkout', expectedWait: 'wait_order_type' },
    { message: 'Dine-In', interactive_id: 'type_dine_in', expectedWait: 'wait_name' },
    { message: 'Charan Gowda', interactive_id: null, expectedWait: 'wait_confirm' },
    { message: 'Proceed to Pay', interactive_id: 'confirm_pay', expectedWait: null }
  ]) {
    await automationEngine.resumeExecution(
      flowObj,
      activeExec,
      { message: step.message, interactive_id: step.interactive_id },
      { messageContext: { text: { body: step.message } } }
    );
    activeExec = executionDb.get('fs_exec_2');
    if (step.expectedWait) {
      assert.strictEqual(activeExec.status, 'waiting');
      assert.strictEqual(activeExec.waiting_for_node_id, step.expectedWait);
    } else {
      assert.strictEqual(activeExec.status, 'success');
    }
  }

  // Total = 109 * 2 + 69 + 249 = 536
  assert.strictEqual(activeExec.output_data.order_total, '536');
  assert.strictEqual(activeExec.output_data.cart_items.length, 3);
  // Verify NO unpaid submit_order was called
  assert.strictEqual(fetchCalls.some(c => c.url.includes('submit_order')), false, 'Unpaid submit_order must never be called');

  // Verify Order Review & Complete Payment CTA BOTH show every item in the cart
  const reviewMsg = sentMessages.find(m => (m.messageText || '').includes('Order Review — Five Star Chicken'));
  assert.ok(reviewMsg.messageText.includes('Snack Item #11'));
  assert.ok(reviewMsg.messageText.includes('Fries & Pepsi'));
  assert.ok(reviewMsg.messageText.includes('Peri Peri Grill'));

  const checkoutMsg = sentMessages[sentMessages.length - 1];
  assert.strictEqual(checkoutMsg.interactiveType, 'cta_url');
  assert.ok(checkoutMsg.messageText.includes('Snack Item #11'), 'Complete payment step must list cart item 1');
  assert.ok(checkoutMsg.messageText.includes('Fries & Pepsi'), 'Complete payment step must list cart item 2');
  assert.ok(checkoutMsg.messageText.includes('Peri Peri Grill'), 'Complete payment step must list cart item 3');
  assert.strictEqual(checkoutMsg.buttonParams.display_text, 'Pay ₹536 Now');
  assert.ok(
    checkoutMsg.buttonParams.url.startsWith('https://api.whatypie.example/api/fivestar/checkout/'),
    'Checkout CTA must point to hosted Whatypie pre-filled cart checkout'
  );

  // 3b-ii. Verify hosted checkout page renders all cart items & enforces payment before submit_order
  const checkoutToken = checkoutMsg.buttonParams.url.split('/').pop();
  assert.ok(checkoutToken);
  const makeMockRes = () => {
    const out = { statusCode: 200, headers: {}, body: null };
    return {
      out,
      status(code) { out.statusCode = code; return this; },
      type(val) { out.headers.contentType = val; return this; },
      send(val) { out.body = val; return this; },
      json(val) { out.body = val; return this; }
    };
  };

  const pageRes = makeMockRes();
  await renderFiveStarCheckoutPage({ params: { token: checkoutToken } }, pageRes);
  assert.strictEqual(pageRes.out.statusCode, 200);
  assert.ok(pageRes.out.body.includes('Snack Item #11'));
  assert.ok(pageRes.out.body.includes('Fries &amp; Pepsi'));
  assert.ok(pageRes.out.body.includes('Peri Peri Grill'));
  assert.ok(pageRes.out.body.includes('Pay ₹536 Securely'));

  const badCompleteRes = makeMockRes();
  await completeFiveStarCheckoutPayment({ params: { token: checkoutToken }, body: {} }, badCompleteRes);
  assert.strictEqual(badCompleteRes.out.statusCode, 400);
  assert.strictEqual(fetchCalls.some(c => c.url.includes('submit_order')), false, 'Missing payment_id must not submit POS order');

  const initPayRes = makeMockRes();
  await initFiveStarCheckoutPayment({ params: { token: checkoutToken }, body: {} }, initPayRes);
  assert.strictEqual(initPayRes.out.statusCode, 200);
  assert.strictEqual(initPayRes.out.body.key_id, 'rzp_live_test123');
  assert.strictEqual(initPayRes.out.body.amount_paise, 53600);

  const okCompleteRes = makeMockRes();
  await completeFiveStarCheckoutPayment(
    { params: { token: checkoutToken }, body: { razorpay_payment_id: 'pay_test_999' } },
    okCompleteRes
  );
  assert.strictEqual(okCompleteRes.out.statusCode, 200);
  assert.strictEqual(okCompleteRes.out.body.ok, true);
  assert.strictEqual(okCompleteRes.out.body.order_number, 'ORD-555');
  assert.strictEqual(fetchCalls.filter(c => c.url.includes('submit_order')).length, 1);

  // 3c. Verify Chef's Specials mode sends WebP-converted photo + list
  const msgCountBeforeRecs = sentMessages.length;
  await automationEngine.executeFlow(flowObj, {
    event_type: 'message_received',
    message: 'menu',
    senderNumber: '919876543212',
    userId: fiveStarPhone.user_id._id,
    contactId: 'contact_fs_3',
    whatsappPhoneNumberId: fiveStarPhone._id
  });
  let recsExec = executionDb.get('fs_exec_3');
  await automationEngine.resumeExecution(
    flowObj,
    recsExec,
    { message: "Chef's Specials", interactive_id: 'mode_recs' },
    { messageContext: { text: { body: "Chef's Specials" } } }
  );
  recsExec = executionDb.get('fs_exec_3');
  assert.strictEqual(recsExec.waiting_for_node_id, 'wait_item');
  const recsSlice = sentMessages.slice(msgCountBeforeRecs);
  assert.ok(recsSlice.some(m => m.messageType === 'image' && m.mediaUrl.includes('grill_1.jpg')), 'Chef Specials must convert and send WebP->JPEG photo');
  const recsList = recsSlice.find(m => m.interactiveType === 'list').listParams;
  assert.ok(recsList.items.some(r => r.id === 'grill_1'), 'Chef Specials list must prioritize bestseller grill_1');

  // 3d. Resilience: photo send failure does NOT break the flow (continue_on_error proceeds to list)
  const restoreFlakySend = stubMethod(unifiedWhatsAppService, 'sendMessage', async (userId, params) => {
    if (params.messageType === 'image') {
      throw new Error('Simulated Meta temporary media upload error');
    }
    sentMessages.push(params);
    return { provider: 'business_api', messageId: `msg_${sentMessages.length}` };
  });
  restores.push(restoreFlakySend);

  const msgCountBeforeFlaky = sentMessages.length;
  await automationEngine.executeFlow(flowObj, {
    event_type: 'message_received',
    message: 'menu',
    senderNumber: '919876543213',
    userId: fiveStarPhone.user_id._id,
    contactId: 'contact_fs_4',
    whatsappPhoneNumberId: fiveStarPhone._id
  });
  let flakyExec = executionDb.get('fs_exec_4');
  await automationEngine.resumeExecution(
    flowObj,
    flakyExec,
    { message: "Chef's Specials", interactive_id: 'mode_recs' },
    { messageContext: { text: { body: "Chef's Specials" } } }
  );
  flakyExec = executionDb.get('fs_exec_4');
  assert.strictEqual(flakyExec.waiting_for_node_id, 'wait_item', 'Flow must continue cleanly to wait_item even if photo send fails');
  assert.ok(
    sentMessages.slice(msgCountBeforeFlaky).some(m => m.interactiveType === 'list'),
    'Recommendations list must still be delivered when optional preview photo fails'
  );
  restoreFlakySend();

  // 3e. Invalid category text re-prompts categories gently instead of sending an empty broken list
  await automationEngine.executeFlow(flowObj, {
    event_type: 'message_received',
    message: 'hi',
    senderNumber: '919876543214',
    userId: fiveStarPhone.user_id._id,
    contactId: 'contact_fs_5',
    whatsappPhoneNumberId: fiveStarPhone._id
  });
  let invalidCatExec = executionDb.get('fs_exec_5');
  await automationEngine.resumeExecution(
    flowObj,
    invalidCatExec,
    { message: 'Browse Full Menu', interactive_id: 'mode_menu' },
    { messageContext: { text: { body: 'Browse Full Menu' } } }
  );
  invalidCatExec = executionDb.get('fs_exec_5');
  assert.strictEqual(invalidCatExec.waiting_for_node_id, 'wait_cat');

  const msgCountBeforeInvalidCat = sentMessages.length;
  await automationEngine.resumeExecution(
    flowObj,
    invalidCatExec,
    { message: 'random typed text', interactive_id: null },
    { messageContext: { text: { body: 'random typed text' } } }
  );
  invalidCatExec = executionDb.get('fs_exec_5');
  assert.strictEqual(invalidCatExec.waiting_for_node_id, 'wait_cat', 'Invalid category input must loop cleanly back to wait_cat');
  assert.ok(
    sentMessages.slice(msgCountBeforeInvalidCat).some(m => (m.messageText || '').includes('Please tap a category')),
    'Invalid category prompt should ask customer to tap a category'
  );

  // 3f. Stale/ended flow button recovery via handleMessageReceived (tapping Browse Full Menu when no waiting execution exists)
  restores.push(stubMethod(automationCache, 'getUserActiveFlows', async () => ([
    { flow_id: 'flow_fs_cached', event_type: 'message_received' }
  ])));
  restores.push(stubMethod(automationCache, 'getFlow', (id) => (id === 'flow_fs_cached' ? { _id: 'flow_fs_cached', ...flowObj } : null)));
  restores.push(stubMethod(AutomationExecution, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock({ _id: 'contact_fs_6', phone_number: '919876543215' })));

  const msgCountBeforeStaleBtn = sentMessages.length;
  await automationEngine.handleMessageReceived({
    event_type: 'message_received',
    message: 'Browse Full Menu',
    interactive_id: 'mode_menu',
    senderNumber: '919876543215',
    recipientNumber: fiveStarPhone.display_phone_number,
    userId: fiveStarPhone.user_id._id,
    contactId: 'contact_fs_6',
    whatsappPhoneNumberId: fiveStarPhone._id,
    messageType: 'interactive'
  });
  const staleExec = executionDb.get('fs_exec_6');
  assert.ok(staleExec, 'Clicking Browse Full Menu with no waiting execution must start Five Star flow');
  assert.strictEqual(staleExec.waiting_for_node_id, 'wait_cat');
  assert.ok(
    sentMessages.slice(msgCountBeforeStaleBtn).some(m => m.interactiveType === 'list'),
    'Must deliver categories list immediately when clicking Browse Full Menu'
  );
});
