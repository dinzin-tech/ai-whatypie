import assert from 'node:assert';
import test from 'node:test';

process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';

const { default: automationEngine } = await import('../utils/automation-engine.js');
const { default: automationCache } = await import('../utils/automation-cache.js');
const { default: unifiedWhatsAppService } = await import('../services/whatsapp/unified-whatsapp.service.js');
const { default: BusinessAPIProvider } = await import('../services/whatsapp/providers/business-api.provider.js');
const { default: metaFlowService } = await import('../services/whatsapp/meta-flow.service.js');
const { handleIncomingMessage } = await import('../controllers/whatsapp-webhook.controller.js');
const { getAvailableNodeTypes } = await import('../controllers/automation.controller.js');
const {
  AutomationFlow,
  AutomationExecution,
  Contact,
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
  MessageBot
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
