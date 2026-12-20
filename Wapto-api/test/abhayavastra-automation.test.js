import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';
process.env.APP_URL = 'https://api.whatypie.example.com';
process.env.ABHAYAVASTRA_BRIDGE_SECRET = 'test-av-bridge-secret';

const { default: automationEngine } = await import('../utils/automation-engine.js');
const { default: automationCache } = await import('../utils/automation-cache.js');
const { default: unifiedWhatsAppService } = await import('../services/whatsapp/unified-whatsapp.service.js');
const { default: abhayaCatalogService } = await import('../services/abhayavastra-catalog.service.js');
const { default: abhayaBotService } = await import('../services/abhayavastra-bot.service.js');
const {
  renderAbhayaCheckoutPage,
  initAbhayaCheckoutPayment,
  completeAbhayaCheckoutPayment,
  getAbhayaCheckoutStatus,
  renderAbhayaShopPage,
  renderAbhayaShopByCode,
  getAbhayaSessionInfo,
  trackAbhayaOrder,
  serveAbhayaCatalogMedia,
  createAbhayaShopSession
} = await import('../controllers/abhayavastra-checkout.controller.js');
const {
  buildAbhayaVastraOrderFlow,
  ABHAYA_VASTRA_FLOW_NAME,
  resolveAbhayaPhone
} = await import('../scripts/seed-abhayavastra-order-flow.js');
const {
  AutomationFlow,
  AutomationExecution,
  Contact,
  Message,
  WhatsappPhoneNumber,
  AbhayaVastraBotSession,
  AbhayaVastraCheckoutSession,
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

const SAMPLE_CATEGORIES = [
  { id: 8, name: "Men's T-Shirts", slug: 'mens-t-shirts' },
  { id: 10, name: 'Sarees', slug: 'sarees' },
  { id: 5, name: 'Accessories', slug: 'accessories' }
];

const SAMPLE_PRODUCTS = [
  {
    id: 85,
    name: 'Elephant artwork Tshirt',
    category: "Men's T-Shirts",
    price: '599.20',
    total_price: '599.20',
    gender: 'male',
    color: 'White',
    colors: ['White', 'Black'],
    sizes: ['S', 'M', 'L', 'XL'],
    is_combo: false,
    variants: [
      { id: 1558, size: 'S', stock: 10, color_id: 322, price: '749.00', discount: '20.00', total_price: '599.20' },
      { id: 1560, size: 'L', stock: 10, color_id: 322, price: '749.00', discount: '20.00', total_price: '599.20' }
    ],
    image: 'https://storage.googleapis.com/demo/elephant.webp',
    description: 'Hand-printed cotton tee',
    customizable: false,
    total_stock: 20
  },
  {
    id: 101,
    name: 'Semi Silk Crepe Saree',
    category: 'Sarees',
    price: '1199.70',
    total_price: '1199.70',
    gender: 'female',
    color: 'Mustard Yellow',
    colors: ['Mustard Yellow'],
    sizes: ['Free'],
    is_combo: false,
    variants: [
      { id: 1610, size: 'Free', stock: 3, color_id: 342, price: '1333.00', discount: '10.00', total_price: '1199.70' }
    ],
    image: 'https://storage.googleapis.com/demo/saree.webp',
    description: 'Golden floral woven border saree',
    customizable: false,
    total_stock: 3
  },
  {
    id: 98,
    name: 'Printed Cotton Wallet',
    category: 'Accessories',
    price: '99.00',
    total_price: '99.00',
    gender: 'unisex',
    color: 'Red',
    colors: ['Red'],
    sizes: ['Free'],
    is_combo: false,
    variants: [
      { id: 1600, size: 'Free', stock: 5, color_id: 330, price: '99.00', discount: '0.00', total_price: '99.00' }
    ],
    image: 'https://storage.googleapis.com/demo/wallet.webp',
    description: 'Artisanal cotton wallet',
    customizable: false,
    total_stock: 5
  },
  {
    id: 999,
    name: 'Custom Studio Tee',
    category: 'Custom',
    price: null,
    customizable: true,
    total_stock: 0
  }
];

function mockStoreFetch(submitSpy = null) {
  const originalFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/categories')) {
      return new Response(JSON.stringify({ success: true, data: SAMPLE_CATEGORIES }), { status: 200 });
    }
    if (u.endsWith('/products')) {
      return new Response(JSON.stringify({ success: true, data: SAMPLE_PRODUCTS }), { status: 200 });
    }
    if (u.endsWith('/products/85')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            ...SAMPLE_PRODUCTS[0],
            colors: [
              { id: 322, color: 'White', images: ['https://storage.googleapis.com/demo/elephant-white.webp'] },
              { id: 323, color: 'Black', images: ['https://storage.googleapis.com/demo/elephant-black.webp'] }
            ]
          }
        }),
        { status: 200 }
      );
    }
    if (u.endsWith('/best-sellers')) {
      return new Response(JSON.stringify({ success: true, data: [SAMPLE_PRODUCTS[0]] }), { status: 200 });
    }
    if (u.endsWith('/new-arrivals')) {
      return new Response(JSON.stringify({ success: true, data: [SAMPLE_PRODUCTS[1]] }), { status: 200 });
    }
    if (u.endsWith('/config')) {
      return new Response(
        JSON.stringify({ success: true, shipping_charge: 0, free_shipping_threshold: null, min_order_value: 299 }),
        { status: 200 }
      );
    }
    if (u.endsWith('/banner')) {
      return new Response(
        JSON.stringify([
          {
            id: 8,
            title: 'Timeless Styles. Everyday Confidence.',
            subtitle: 'Gender-neutral essentials and refined separates.',
            is_active: true,
            image_url: 'https://storage.googleapis.com/demo/hero-banner.webp',
            mobile_image_url: null
          }
        ]),
        { status: 200 }
      );
    }
    if (u.endsWith('/whatsapp/store-info')) {
      return new Response(
        JSON.stringify({
          ok: true,
          shipping_charge: 0,
          free_shipping_threshold: null,
          min_order_value: 299,
          payment_config: { razorpay_enabled: true, razorpay_key_id: 'rzp_test_store_key' }
        }),
        { status: 200 }
      );
    }
    if (u.endsWith('/whatsapp/razorpay/verify-order')) {
      return new Response(
        JSON.stringify({
          ok: true,
          paid: true,
          status: 'captured',
          razorpay_payment_id: 'pay_recovered_gpay_101',
          razorpay_order_id: 'order_gpay_101'
        }),
        { status: 200 }
      );
    }
    if (u.endsWith('/whatsapp/checkout/submit-order')) {
      const body = JSON.parse(init.body || '{}');
      if (submitSpy) submitSpy.push(body);
      return new Response(
        JSON.stringify({
          ok: true,
          order_id: 77,
          order_number: 'AVW-77778888',
          status: 'processing',
          payment_status: 'completed',
          tracking_url: 'https://abhayavastra.store/orders'
        }),
        { status: 201 }
      );
    }
    if (u.includes('/whatsapp/orders/status')) {
      return new Response(
        JSON.stringify({
          ok: true,
          order_number: 'AVW-77778888',
          status: 'shipped',
          total: 1297.4,
          shiprocket_awb_code: 'AWB123456',
          shiprocket_courier_name: 'Delhivery',
          tracking_url: 'https://shiprocket.co/tracking/AWB123456'
        }),
        { status: 200 }
      );
    }
    if (u.includes('.webp')) {
      return new Response(new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'image/webp' }
      });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  return () => {
    global.fetch = originalFetch;
  };
}

test('resolveAbhayaPhone matches by phone_number_id, phone number, and email', () => {
  const docs = [
    {
      _id: 'p_other',
      phone_number_id: '999999',
      display_phone_number: '+91 98864 26278',
      user_id: { _id: 'u1', email: 'other@example.com' }
    },
    {
      _id: 'p_abhaya',
      phone_number_id: '1278474762008845',
      display_phone_number: '+91 82170 13567',
      verified_name: 'Abhaya Vastra',
      user_id: { _id: 'u2', email: 'abhayavastra@gmail.com' }
    }
  ];

  assert.strictEqual(resolveAbhayaPhone(docs).length, 1);
  assert.strictEqual(resolveAbhayaPhone(docs)[0]._id, 'p_abhaya');
  assert.strictEqual(resolveAbhayaPhone(docs, { 'phone-number-id': '1278474762008845' })[0]._id, 'p_abhaya');
  assert.strictEqual(resolveAbhayaPhone(docs, { phone: '+918217013567' })[0]._id, 'p_abhaya');
  assert.strictEqual(resolveAbhayaPhone(docs, { email: 'abhayavastra@gmail.com' })[0]._id, 'p_abhaya');

  const flow = buildAbhayaVastraOrderFlow(docs[1]);
  assert.strictEqual(flow.name, ABHAYA_VASTRA_FLOW_NAME);
  assert.strictEqual(flow.nodes[2].parameters.custom_logic, 'abhayavastra_bot_turn');
});

test('abhayaCatalogService filters catalog, converts WebP images, and merges variant cart items', async (t) => {
  const restores = [mockStoreFetch()];
  t.after(() => {
    restores.reverse().forEach((fn) => fn());
    abhayaCatalogService.clearCache();
  });

  abhayaCatalogService.clearCache();
  abhayaCatalogService.imageConverter = async (buf) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), buf]);

  const snapshot = await abhayaCatalogService.getCatalogSnapshot(true);
  assert.strictEqual(snapshot.items.length, 3, 'Customizable/out-of-stock product should be excluded');
  assert.strictEqual(snapshot.categories.length, 3);

  const imgPath = await abhayaCatalogService.resolveItemImageUrl(snapshot.items[0]);
  assert.ok(
    imgPath.startsWith('/uploads/abhayavastra-catalog/') || imgPath.startsWith('/tmp-abhayavastra-catalog/'),
    `Expected cached local path, got ${imgPath}`
  );
  assert.ok(abhayaCatalogService.toProxyMediaUrl(imgPath).startsWith('/api/abhayavastra/media/'));

  const catPage = abhayaCatalogService.buildCategoryListPage(snapshot, 0);
  assert.ok(catPage.dynamic_list_items.length <= 10);
  assert.ok(catPage.dynamic_list_items.every((r) => r.title.length <= 24 && r.description.length <= 72));

  // Separate color/size variants of same product stay distinct cart lines
  const cart1 = abhayaCatalogService.mergeCartItems([], {
    product_id: '85',
    name: 'Elephant artwork Tshirt',
    price: 599.2,
    quantity: 1,
    color: 'White',
    size: 'L'
  });
  const cart2 = abhayaCatalogService.mergeCartItems(cart1.cart_items, {
    product_id: '85',
    name: 'Elephant artwork Tshirt',
    price: 599.2,
    quantity: 2,
    color: 'Black',
    size: 'M'
  });
  assert.strictEqual(cart2.cart_items.length, 2);
  assert.strictEqual(cart2.cart_item_count, '3');
});

test('Abhaya Vastra WhatsApp concierge full journey: welcome -> browse -> color/size/qty -> addon -> checkout -> track', async (t) => {
  const sentMessages = [];
  const botSessions = new Map();
  const checkoutSessions = new Map();
  const submitSpy = [];
  const restores = [mockStoreFetch(submitSpy)];

  t.after(() => {
    restores.reverse().forEach((fn) => fn());
    abhayaCatalogService.clearCache();
    abhayaBotService.clearCaches();
    automationCache.clearUserCache('507f1f77bcf86cd799439602');
    automationCache.deleteFlow('flow_av_concierge');
  });

  abhayaCatalogService.clearCache();
  abhayaBotService.clearCaches();
  abhayaCatalogService.imageConverter = async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  const phoneMongoId = '507f1f77bcf86cd799439601';
  const userId = '507f1f77bcf86cd799439602';
  const phoneDoc = {
    _id: phoneMongoId,
    user_id: userId,
    phone_number_id: '1278474762008845',
    display_phone_number: '+91 82170 13567',
    waba_id: { _id: 'waba_av', access_token: 'tok_av' }
  };
  const flowDoc = {
    _id: 'flow_av_concierge',
    ...buildAbhayaVastraOrderFlow(phoneDoc)
  };

  restores.push(stubMethod(AutomationFlow, 'find', () => makeQueryMock([flowDoc])));
  restores.push(stubMethod(AutomationFlow, 'findById', () => makeQueryMock(flowDoc)));
  restores.push(stubMethod(AutomationExecution, 'find', () => makeQueryMock([])));
  restores.push(stubMethod(AutomationExecution, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock({ _id: 'c_av_1', phone_number: '919876543210' })));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findById', () => makeQueryMock(phoneDoc)));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock(phoneDoc)));
  restores.push(stubMethod(Message, 'create', async (doc) => ({ _id: 'm_1', ...doc })));
  restores.push(stubMethod(PaymentGatewayConfig, 'findOne', () => makeQueryMock(null)));

  restores.push(
    stubMethod(AbhayaVastraBotSession, 'findOne', (q) => {
      if (q?.session_key) return makeQueryMock(botSessions.get(q.session_key) || null);
      if (q?.short_code) {
        const hit = [...botSessions.values()].find((s) => s.short_code === q.short_code) || null;
        return makeQueryMock(hit);
      }
      return makeQueryMock(null);
    })
  );
  restores.push(
    stubMethod(AbhayaVastraBotSession, 'findOneAndUpdate', async (q, update) => {
      const next = { ...(botSessions.get(q.session_key) || {}), ...(update.$set || {}) };
      botSessions.set(q.session_key, next);
      return next;
    })
  );
  restores.push(
    stubMethod(AbhayaVastraCheckoutSession, 'create', async (doc) => {
      const saved = {
        ...doc,
        save: async () => saved
      };
      checkoutSessions.set(doc.token, saved);
      return saved;
    })
  );
  restores.push(
    stubMethod(AbhayaVastraCheckoutSession, 'findOne', (q) =>
      makeQueryMock(checkoutSessions.get(q?.token) || null)
    )
  );
  restores.push(
    stubMethod(unifiedWhatsAppService, 'sendMessage', async (_uid, payload) => {
      sentMessages.push(payload);
      return { success: true };
    })
  );

  const sendTurn = (message, interactive_id = null) =>
    automationEngine.triggerEvent('message_received', {
      userId,
      whatsappPhoneNumberId: phoneMongoId,
      senderNumber: '919876543210',
      recipientNumber: '+91 82170 13567',
      message,
      interactive_id,
      messageType: interactive_id ? 'interactive' : 'text',
      contactId: 'c_av_1'
    });

  // Even if FIVESTAR_ORDER_BASE_URL is set on server, Abhaya Vastra MUST ignore it
  const prevFsBase = process.env.FIVESTAR_ORDER_BASE_URL;
  process.env.FIVESTAR_ORDER_BASE_URL = 'https://fivestarnelamangala.in';
  t.after(() => {
    if (prevFsBase === undefined) delete process.env.FIVESTAR_ORDER_BASE_URL;
    else process.env.FIVESTAR_ORDER_BASE_URL = prevFsBase;
  });

  // 1. Greeting -> Welcome cta_url uses https://abhayavastra.store/wa-shop/... (Razorpay-approved domain, never api.whatypie.in or fivestar) and Banner image
  await sendTurn('Hi');
  const welcomeMsg = sentMessages.at(-1);
  assert.strictEqual(welcomeMsg.interactiveType, 'cta_url');
  assert.strictEqual(welcomeMsg.buttonParams.display_text, 'Shop Online 🛍️');
  assert.ok(
    welcomeMsg.buttonParams.url.startsWith('https://abhayavastra.store/wa-shop/'),
    `Expected https://abhayavastra.store/wa-shop/..., got ${welcomeMsg.buttonParams.url}`
  );
  assert.ok(!welcomeMsg.buttonParams.url.includes('whatypie'));
  assert.ok(!welcomeMsg.buttonParams.url.includes('fivestar'));
  assert.ok(welcomeMsg.mediaUrl.includes('pbanner_8_'), `Expected banner image, got ${welcomeMsg.mediaUrl}`);
  assert.ok(welcomeMsg.messageText.includes('Timeless Styles. Everyday Confidence.'));
  assert.ok(welcomeMsg.messageText.includes('Up to 30% OFF'), 'Welcome should highlight Up to 30% OFF');
  assert.ok(!/gender[\s-]*neutral/i.test(welcomeMsg.messageText), 'Welcome should not say gender-neutral');
  assert.ok(!/free\s+(pan-india\s+)?shipping/i.test(welcomeMsg.messageText), 'Welcome should not promise free shipping');

  const shortCode = welcomeMsg.buttonParams.url.split('/wa-shop/')[1];

  // 2. Session info JSON API + Visual shop fallback
  let sessionInfoJson = null;
  await getAbhayaSessionInfo(
    { params: { code: shortCode } },
    { json: (d) => { sessionInfoJson = d; }, status: () => ({ json: (d) => { sessionInfoJson = d; } }) }
  );
  assert.strictEqual(sessionInfoJson.ok, true);
  assert.strictEqual(sessionInfoJson.short_code, shortCode);
  assert.strictEqual(sessionInfoJson.customer_phone, '919876543210');

  let shopHtml = '';
  await renderAbhayaShopByCode(
    { params: { code: shortCode }, query: {} },
    { status: () => ({ type: () => ({ send: (h) => { shopHtml = h; } }), send: (h) => { shopHtml = h; } }) }
  );
  assert.ok(shopHtml.includes('Elephant artwork Tshirt'));
  assert.ok(shopHtml.includes('ABHAYA VASTRA'));
  assert.ok(shopHtml.includes('Timeless Styles. Everyday Confidence.'));

  // 3. In-chat browse -> collections list
  await sendTurn('browse');
  assert.strictEqual(sentMessages.at(-1).interactiveType, 'list');
  assert.strictEqual(sentMessages.at(-1).listParams.buttonTitle, 'Browse Store');

  // 4. Select product 85 -> prompts Color
  await sendTurn('Elephant artwork Tshirt', 'av:item:85');
  assert.strictEqual(sentMessages.at(-1).interactiveType, 'button');
  assert.strictEqual(sentMessages.at(-1).buttonParams[0].id, 'av:col:0');

  // 5. Select color White -> prompts Size
  await sendTurn('White', 'av:col:0');
  assert.ok(sentMessages.at(-1).messageText.includes('Size'));

  // 6. Select size L -> prompts Qty
  await sendTurn('Size L', 'av:size:L');
  assert.strictEqual(sentMessages.at(-1).buttonParams[0].id, 'av:qty:85:1');

  // 7. Select qty 2 -> prompts accessory add-on
  await sendTurn('2', 'av:qty:85:2');
  assert.ok(sentMessages.at(-1).buttonParams[0].id.startsWith('av:addon:85:2:98'));

  // 8. Accept accessory add-on -> shows Cart
  await sendTurn('Add (+₹99)', 'av:addon:85:2:98');
  assert.ok(sentMessages.at(-1).messageText.includes('Your Bag'));
  assert.strictEqual(sentMessages.at(-1).buttonParams[0].id, 'av:cart:checkout');

  // 9. Checkout -> collects Name -> Email -> Address -> City & Pin -> sends Razorpay CTA
  await sendTurn('Checkout & Pay', 'av:cart:checkout');
  assert.ok(sentMessages.at(-1).messageText.includes('full name'));

  await sendTurn('Aarav Rao');
  assert.ok(sentMessages.at(-1).messageText.includes('email'));

  await sendTurn('aarav@example.com');
  assert.ok(sentMessages.at(-1).messageText.includes('street address'));

  await sendTurn('12 MG Road');
  assert.ok(sentMessages.at(-1).messageText.includes('Pincode'));

  await sendTurn('Bangalore, Karnataka - 560001');
  const payCta = sentMessages.at(-1);
  assert.strictEqual(payCta.interactiveType, 'cta_url');
  assert.ok(
    payCta.buttonParams.url.startsWith('https://abhayavastra.store/wa-checkout/'),
    `Expected https://abhayavastra.store/wa-checkout/..., got ${payCta.buttonParams.url}`
  );

  const token = payCta.buttonParams.url.split('/wa-checkout/')[1];
  const savedCheckout = checkoutSessions.get(token);
  assert.ok(savedCheckout, 'Checkout session should be created');
  assert.strictEqual(savedCheckout.customer_name, 'Aarav Rao');
  assert.strictEqual(savedCheckout.zip, '560001');

  let checkoutJson = null;
  await renderAbhayaCheckoutPage(
    { params: { token }, query: { format: 'json' }, headers: {} },
    { json: (d) => { checkoutJson = d; }, status: () => ({ json: (d) => { checkoutJson = d; } }) }
  );
  assert.strictEqual(checkoutJson.ok, true);
  assert.strictEqual(checkoutJson.session.customer_name, 'Aarav Rao');
  assert.strictEqual(checkoutJson.session.items.length, 2);

  // 10. Init payment & complete payment -> submits to Abhaya Vastra store & sends WhatsApp receipt
  let initJson = null;
  await initAbhayaCheckoutPayment(
    { params: { token } },
    { json: (d) => { initJson = d; }, status: () => ({ json: (d) => { initJson = d; } }) }
  );
  assert.strictEqual(initJson.ok, true);
  assert.strictEqual(initJson.key_id, 'rzp_test_store_key');

  let completeJson = null;
  await completeAbhayaCheckoutPayment(
    {
      params: { token },
      body: {
        razorpay_payment_id: 'pay_test_999',
        razorpay_order_id: '',
        razorpay_signature: ''
      }
    },
    { json: (d) => { completeJson = d; }, status: () => ({ json: (d) => { completeJson = d; } }) }
  );
  assert.strictEqual(completeJson.ok, true);
  assert.strictEqual(completeJson.order_number, 'AVW-77778888');
  assert.strictEqual(submitSpy.length, 1);
  assert.strictEqual(submitSpy[0].customer_email, 'aarav@example.com');
  assert.strictEqual(submitSpy[0].items.length, 2);

  // 11. Track command (both plain "track" and "track AVW-77778888")
  await sendTurn('track');
  assert.ok(sentMessages.at(-1).messageText.includes('AVW-77778888'));
  assert.ok(sentMessages.at(-1).messageText.includes('AWB123456'));
  assert.ok(sentMessages.at(-1).messageText.includes('Shipped'));

  await sendTurn('track AVW-77778888');
  assert.ok(sentMessages.at(-1).messageText.includes('AVW-77778888'));
});

test('getAbhayaCheckoutStatus recovers paid Razorpay GPay order and sends WhatsApp confirmation receipt via business_api', async (t) => {
  const submitSpy = [];
  const sentMessages = [];
  const restores = [mockStoreFetch(submitSpy)];

  t.after(() => {
    restores.reverse().forEach((fn) => fn());
    abhayaCatalogService.clearCache();
  });

  const phoneDoc = {
    _id: '507f1f77bcf86cd799439611',
    user_id: '507f1f77bcf86cd799439612',
    phone_number_id: '1278474762008845',
    display_phone_number: '+91 82170 13567',
    waba_id: { _id: 'waba_av', provider: 'business_api', access_token: 'tok_av_live' }
  };

  const sessionDoc = {
    token: 'tok_gpay_recover_1',
    user_id: '507f1f77bcf86cd799439612',
    whatsapp_phone_id: '507f1f77bcf86cd799439611',
    customer_phone: '9876543210',
    customer_name: 'Riya Sharma',
    customer_email: 'riya@example.com',
    address: '45 Indiranagar',
    city: 'Bangalore',
    state: 'Karnataka',
    zip: '560038',
    items: [
      {
        product_id: '85',
        name: 'Elephant artwork Tshirt',
        price: 599.2,
        quantity: 1,
        color: 'White',
        size: 'M'
      }
    ],
    subtotal: 599.2,
    discount: 0,
    shipping_charge: 0,
    total: 599.2,
    status: 'pending_payment',
    razorpay_order_id: 'order_gpay_101',
    whatsapp_receipt_sent: false,
    async save() {
      return this;
    }
  };

  restores.push(stubMethod(AbhayaVastraCheckoutSession, 'findOne', () => makeQueryMock(sessionDoc)));
  restores.push(stubMethod(PaymentGatewayConfig, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findById', () => makeQueryMock(phoneDoc)));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock(phoneDoc)));
  restores.push(
    stubMethod(unifiedWhatsAppService, 'sendMessage', async (_uid, payload) => {
      sentMessages.push(payload);
      return { success: true, messageId: 'msg_wa_101' };
    })
  );

  let statusJson = null;
  await getAbhayaCheckoutStatus(
    { params: { token: 'tok_gpay_recover_1' } },
    { json: (d) => { statusJson = d; }, status: () => ({ json: (d) => { statusJson = d; } }) }
  );

  assert.strictEqual(statusJson.ok, true);
  assert.strictEqual(statusJson.status, 'paid');
  assert.strictEqual(statusJson.recovered, true);
  assert.strictEqual(statusJson.order_number, 'AVW-77778888');
  assert.strictEqual(statusJson.whatsapp_receipt_sent, true);
  assert.strictEqual(submitSpy.length, 1);
  assert.strictEqual(submitSpy[0].razorpay_payment_id, 'pay_recovered_gpay_101');

  assert.strictEqual(sentMessages.length, 1);
  assert.strictEqual(sentMessages[0].providerType, 'business_api');
  assert.strictEqual(sentMessages[0].recipientNumber, '919876543210');
  assert.strictEqual(sentMessages[0].whatsappPhoneNumber._id, phoneDoc._id);
  assert.ok(sentMessages[0].messageText.includes('AVW-77778888'));
  assert.ok(sentMessages[0].messageText.includes('Payment Successful & Order Confirmed'));
});

test('Abhaya Vastra concierge triggers on any inbound text message and even with reconnected phone _id', async (t) => {
  const sentMessages = [];
  const botSessions = new Map();
  const restores = [mockStoreFetch()];

  const userId = '507f1f77bcf86cd799439622';
  const oldPhoneMongoId = '507f1f77bcf86cd799439698';
  const newPhoneMongoId = '507f1f77bcf86cd799439699';

  t.after(() => {
    restores.reverse().forEach((fn) => fn());
    abhayaCatalogService.clearCache();
    abhayaBotService.clearCaches();
    automationCache.clearUserCache(userId);
    automationCache.deleteFlow('flow_av_reconnected');
  });

  abhayaCatalogService.clearCache();
  abhayaBotService.clearCaches();
  abhayaCatalogService.imageConverter = async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  const flowDoc = {
    _id: 'flow_av_reconnected',
    ...buildAbhayaVastraOrderFlow({
      _id: oldPhoneMongoId,
      user_id: userId,
      phone_number_id: '1278474762008845',
      display_phone_number: '+91 82170 13567'
    })
  };

  const reconnectedPhoneDoc = {
    _id: newPhoneMongoId,
    user_id: userId,
    phone_number_id: '1278474762008845',
    display_phone_number: '+91 82170 13567',
    waba_id: { _id: 'waba_av2', access_token: 'tok_av2' }
  };

  restores.push(stubMethod(AutomationFlow, 'find', () => makeQueryMock([flowDoc])));
  restores.push(stubMethod(AutomationFlow, 'findById', () => makeQueryMock(flowDoc)));
  restores.push(stubMethod(AutomationExecution, 'find', () => makeQueryMock([])));
  restores.push(stubMethod(AutomationExecution, 'findOne', () => makeQueryMock(null)));
  restores.push(stubMethod(Contact, 'findOne', () => makeQueryMock({ _id: 'c_av_2', phone_number: '919988776655' })));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findById', () => makeQueryMock(reconnectedPhoneDoc)));
  restores.push(stubMethod(WhatsappPhoneNumber, 'findOne', () => makeQueryMock(reconnectedPhoneDoc)));
  restores.push(
    stubMethod(AbhayaVastraBotSession, 'findOne', (q) =>
      makeQueryMock(q?.session_key ? (botSessions.get(q.session_key) || null) : null)
    )
  );
  restores.push(
    stubMethod(AbhayaVastraBotSession, 'findOneAndUpdate', async (q, update) => {
      const next = { ...(botSessions.get(q.session_key) || {}), ...(update.$set || {}) };
      botSessions.set(q.session_key, next);
      return next;
    })
  );
  restores.push(
    stubMethod(unifiedWhatsAppService, 'sendMessage', async (_uid, payload) => {
      sentMessages.push(payload);
      return { success: true };
    })
  );

  // Free-form text message when phone_id changed after WABA reconnect still triggers welcome CTA
  await automationEngine.triggerEvent('message_received', {
    userId,
    whatsappPhoneNumberId: newPhoneMongoId,
    phoneNumberId: '1278474762008845',
    senderNumber: '919988776655',
    recipientNumber: '+91 82170 13567',
    message: 'Hi! What is the price of tshirts?',
    messageType: 'text',
    contactId: 'c_av_2'
  });

  assert.strictEqual(sentMessages.length, 1);
  assert.strictEqual(sentMessages[0].interactiveType, 'cta_url');
  assert.strictEqual(sentMessages[0].buttonParams.display_text, 'Shop Online 🛍️');

  // Reaction message does NOT spam a reply
  await automationEngine.triggerEvent('message_received', {
    userId,
    whatsappPhoneNumberId: newPhoneMongoId,
    phoneNumberId: '1278474762008845',
    senderNumber: '919988776655',
    recipientNumber: '+91 82170 13567',
    message: '👍',
    messageType: 'reaction',
    contactId: 'c_av_2'
  });

  assert.strictEqual(sentMessages.length, 1);
});
