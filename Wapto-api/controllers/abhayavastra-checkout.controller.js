import crypto from 'crypto';
import Razorpay from 'razorpay';
import {
  AbhayaVastraBotSession,
  AbhayaVastraCheckoutSession,
  PaymentGatewayConfig,
  WhatsappPhoneNumber
} from '../models/index.js';
import abhayaCatalogService, { formatInr } from '../services/abhayavastra-catalog.service.js';
import unifiedWhatsAppService from '../services/whatsapp/unified-whatsapp.service.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';

const ABHAYA_TARGET_PHONE_NUMBER_ID = '1278474762008845';
const inFlightTokens = new Set();

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveTrackingHref(trackingUrl, orderNumber) {
  const storeUrl = abhayaCatalogService.getStoreUrl();
  if (trackingUrl && /^https?:\/\//i.test(trackingUrl)) {
    return trackingUrl;
  }
  if (orderNumber) {
    return `${storeUrl}/orders?order=${encodeURIComponent(orderNumber)}`;
  }
  return `${storeUrl}/orders`;
}

async function resolveWhatsAppChatUrl(session) {
  let digits = '';
  try {
    const phoneId = session?.whatsapp_phone_id;
    const phoneDoc = phoneId
      ? await WhatsappPhoneNumber.findById(phoneId).select('display_phone_number').lean()
      : await WhatsappPhoneNumber.findOne({ phone_number_id: ABHAYA_TARGET_PHONE_NUMBER_ID, deleted_at: null })
          .select('display_phone_number')
          .lean();
    digits = String(phoneDoc?.display_phone_number || '').replace(/\D/g, '');
  } catch {
    digits = '';
  }
  if (!digits) digits = '918217013567';
  return `https://wa.me/${digits}`;
}

async function getRazorpayConfigForSession(session, snapshot) {
  if (session?.user_id) {
    const gw = await PaymentGatewayConfig.findOne({
      user_id: session.user_id,
      gateway: 'razorpay',
      is_active: true,
      deleted_at: null
    }).lean();

    if (gw?.credentials?.key_id && gw?.credentials?.key_secret) {
      return {
        source: 'whatypie',
        keyId: String(gw.credentials.key_id).trim(),
        keySecret: String(gw.credentials.key_secret).trim()
      };
    }
  }

  const storeKeyId = snapshot?.payment_config?.razorpay_key_id;
  return {
    source: 'store',
    keyId: typeof storeKeyId === 'string' && storeKeyId.trim() ? storeKeyId.trim() : '',
    keySecret: ''
  };
}

async function prepareRazorpayCheckoutParams(session, snapshot) {
  if (snapshot?.payment_config?.razorpay_enabled === false && !(await getRazorpayConfigForSession(session, snapshot)).keyId) {
    return {
      ok: false,
      status: 409,
      error: 'Online payment is currently paused. Please try again shortly.'
    };
  }

  const amountPaise = Math.round(Number(session.total) * 100);
  if (amountPaise <= 0) {
    return { ok: false, status: 400, error: 'Invalid cart total amount.' };
  }

  const rzpConfig = await getRazorpayConfigForSession(session, snapshot);
  let keyId = rzpConfig.keyId;
  let razorpayOrderId = session.razorpay_order_id || '';

  if (rzpConfig.keyId && rzpConfig.keySecret && !razorpayOrderId) {
    const rz = new Razorpay({ key_id: rzpConfig.keyId, key_secret: rzpConfig.keySecret });
    const rzOrder = await rz.orders.create({
      amount: amountPaise,
      currency: 'INR',
      receipt: `av_${String(session.token || '').slice(0, 16)}`
    });
    razorpayOrderId = rzOrder.id;
    session.razorpay_order_id = razorpayOrderId;
    if (typeof session.save === 'function') {
      await session.save();
    }
  } else if (!razorpayOrderId && abhayaCatalogService.getBridgeSecret()) {
    // Delegate Razorpay order creation to Abhaya Vastra store backend (uses store's PaymentGateway credentials)
    const bridgeRes = await fetch(`${abhayaCatalogService.getApiBase()}/whatsapp/razorpay/create-order`, {
      method: 'POST',
      headers: abhayaCatalogService.getBridgeHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        amount_paise: amountPaise,
        receipt: `av_${String(session.token || '').slice(0, 16)}`,
        notes: {
          source: 'whatypie_whatsapp',
          token: session.token,
          customer_phone: session.customer_phone
        }
      }),
      signal: AbortSignal.timeout(10000)
    });
    const bridgeData = await bridgeRes.json().catch(() => ({}));
    if (bridgeRes.ok && bridgeData?.ok && bridgeData.razorpay_order_id) {
      keyId = bridgeData.key_id || keyId;
      razorpayOrderId = bridgeData.razorpay_order_id;
      session.razorpay_order_id = razorpayOrderId;
      if (typeof session.save === 'function') {
        await session.save();
      }
    }
  }

  if (!keyId) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay payment gateway is not configured.'
    };
  }

  const itemsCount = Array.isArray(session.items) ? session.items.length : 0;
  return {
    ok: true,
    status: 200,
    payload: {
      ok: true,
      key_id: keyId,
      razorpay_order_id: razorpayOrderId || undefined,
      amount_paise: amountPaise,
      total: formatInr(session.total),
      customer_name: session.customer_name,
      customer_email: session.customer_email || '',
      customer_phone: session.customer_phone,
      description: `Abhaya Vastra (${itemsCount} item${itemsCount === 1 ? '' : 's'})`
    }
  };
}

export async function renderAbhayaCheckoutPage(req, res) {
  try {
    const token = String(req.params.token || '').trim();
    if (!token) {
      return res.status(400).send('Invalid checkout link.');
    }

    const session = await AbhayaVastraCheckoutSession.findOne({ token }).lean();
    if (!session) {
      return res
        .status(404)
        .send(
          '<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0e0c0a;color:#f5efe6;padding:32px;text-align:center;"><h2>Checkout link not found or expired</h2><p>Please reply <b>shop</b> on WhatsApp to start a fresh order.</p></body></html>'
        );
    }

    const items = Array.isArray(session.items) ? session.items : [];
    const itemsHtml = items
      .map((item) => {
        const lineTotal = (Number(item.price) || 0) * (Number(item.quantity) || 1);
        const mediaSrc = abhayaCatalogService.toProxyMediaUrl(item.image_url);
        const attrs = [
          item.color ? `Color: ${item.color}` : '',
          item.is_combo && (item.male_size || item.female_size)
            ? `Sizes: M:${item.male_size || '-'} / F:${item.female_size || '-'}`
            : item.size
              ? `Size: ${item.size}`
              : ''
        ]
          .filter(Boolean)
          .join(' • ');
        const imgHtml = mediaSrc
          ? `<img src="${escapeHtml(mediaSrc)}" alt="${escapeHtml(item.name)}" style="width:56px;height:56px;object-fit:cover;border-radius:10px;border:1px solid #3a3022;flex-shrink:0;" />`
          : `<div style="width:56px;height:56px;border-radius:10px;background:#221c15;border:1px solid #3a3022;display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0;">🛍️</div>`;
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #2a2319;">
            <div style="display:flex;align-items:center;gap:12px;min-width:0;">
              ${imgHtml}
              <div style="min-width:0;">
                <div style="font-weight:600;color:#fff7e8;font-size:15px;">${escapeHtml(item.name)}</div>
                ${attrs ? `<div style="font-size:12px;color:#d4af37;margin-top:2px;">${escapeHtml(attrs)}</div>` : ''}
                <div style="font-size:13px;color:#b8ab96;">₹${escapeHtml(formatInr(item.price))} × ${escapeHtml(item.quantity)}</div>
              </div>
            </div>
            <div style="font-weight:700;color:#d4af37;white-space:nowrap;">₹${escapeHtml(formatInr(lineTotal))}</div>
          </div>`;
      })
      .join('');

    const isPaid = session.status === 'paid';
    const trackingHref = resolveTrackingHref(session.store_tracking_url, session.store_order_number);
    const whatsappHref = isPaid ? await resolveWhatsAppChatUrl(session) : '';
    const autoReturnWa = isPaid && String(req.query?.paid || '') === '1';
    const totalCount = items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0);

    const actionArea = isPaid
      ? `<div style="background:#0f291e;border:1px solid #1f6f4a;border-radius:12px;padding:16px;text-align:center;margin-top:20px;">
          <div style="font-size:18px;font-weight:700;color:#4ade80;">Payment Completed &amp; Order Confirmed</div>
          <div style="margin-top:6px;color:#d1fae5;font-size:14px;">Order #: <b>${escapeHtml(session.store_order_number || 'Confirmed')}</b></div>
          ${autoReturnWa ? '<div id="waRedirectNote" style="margin-top:8px;color:#a7f3d0;font-size:13px;">Returning to WhatsApp chat automatically...</div>' : ''}
          <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:14px;">
            <a href="${escapeHtml(whatsappHref)}" style="display:inline-block;background:#22c55e;color:#052e16;font-weight:800;padding:12px 18px;border-radius:10px;text-decoration:none;">💬 Return to WhatsApp</a>
            <a href="${escapeHtml(trackingHref)}" style="display:inline-block;background:#d4af37;color:#111;font-weight:700;padding:12px 18px;border-radius:10px;text-decoration:none;">Track Order</a>
          </div>
        </div>`
      : `<button id="payBtn" onclick="startCheckout()" style="width:100%;margin-top:20px;background:#d4af37;color:#111;border:none;border-radius:12px;padding:15px 18px;font-size:16px;font-weight:800;cursor:pointer;">
          Pay ₹${escapeHtml(formatInr(session.total))} Securely
        </button>
        <div id="statusMsg" style="margin-top:12px;text-align:center;font-size:13px;color:#b8ab96;">Your order is confirmed &amp; dispatched only after payment succeeds.</div>`;

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Checkout — Abhaya Vastra</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
</head>
<body style="margin:0;background:#0d0b09;color:#f5efe6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:16px;">
  <div style="max-width:480px;margin:0 auto;background:#16130f;border:1px solid #30281c;border-radius:16px;padding:20px;box-shadow:0 12px 30px rgba(0,0,0,0.45);">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #2a2319;padding-bottom:14px;">
      <div>
        <div style="font-size:19px;font-weight:800;color:#d4af37;letter-spacing:0.3px;">ABHAYA VASTRA</div>
        <div style="font-size:12px;color:#b8ab96;">Official WhatsApp Bag Checkout</div>
      </div>
      <span style="background:#241e14;border:1px solid #4a3d28;color:#f5d77f;font-size:11px;font-weight:700;padding:5px 10px;border-radius:999px;text-transform:uppercase;">PREPAID</span>
    </div>

    <div style="margin-top:14px;background:#110e0b;border:1px solid #262016;border-radius:10px;padding:12px;font-size:13px;color:#d6cbb8;line-height:1.55;">
      <div><b>Customer:</b> ${escapeHtml(session.customer_name)} (${escapeHtml(session.customer_phone)})</div>
      ${session.customer_email ? `<div><b>Email:</b> ${escapeHtml(session.customer_email)}</div>` : ''}
      <div><b>Deliver To:</b> ${escapeHtml(session.address)}, ${escapeHtml(session.city)}${session.state ? `, ${escapeHtml(session.state)}` : ''} - ${escapeHtml(session.zip)}</div>
    </div>

    <div style="margin-top:16px;">
      <div style="font-size:14px;font-weight:700;color:#fff7e8;margin-bottom:4px;">Your Bag (${escapeHtml(totalCount)})</div>
      ${itemsHtml || '<div style="padding:12px 0;color:#999;">No items found.</div>'}
    </div>

    <div style="margin-top:14px;font-size:13px;color:#b8ab96;line-height:1.7;">
      <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>₹${escapeHtml(formatInr(session.subtotal))}</span></div>
      ${Number(session.discount) > 0 ? `<div style="display:flex;justify-content:space-between;color:#4ade80;"><span>Discount${session.coupon_code ? ` (${escapeHtml(session.coupon_code)})` : ''}</span><span>-₹${escapeHtml(formatInr(session.discount))}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;"><span>Shipping</span><span>${Number(session.shipping_charge) > 0 ? `₹${escapeHtml(formatInr(session.shipping_charge))}` : 'FREE'}</span></div>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding-top:12px;border-top:1px dashed #3a3022;">
      <div style="font-size:16px;font-weight:700;">Total Payable</div>
      <div style="font-size:22px;font-weight:800;color:#d4af37;">₹${escapeHtml(formatInr(session.total))}</div>
    </div>

    ${actionArea}
  </div>

  <script>
    const CHECKOUT_TOKEN = ${JSON.stringify(token)};
    const AUTO_RETURN_WA = ${JSON.stringify(Boolean(autoReturnWa))};
    const WHATSAPP_URL = ${JSON.stringify(whatsappHref)};
    if (AUTO_RETURN_WA && WHATSAPP_URL) {
      setTimeout(function () { window.location.href = WHATSAPP_URL; }, 1600);
    }
    async function startCheckout() {
      const btn = document.getElementById('payBtn');
      const status = document.getElementById('statusMsg');
      if (!btn) return;
      btn.disabled = true;
      btn.textContent = 'Starting Secure Payment...';
      status.textContent = 'Preparing Razorpay checkout...';
      status.style.color = '#b8ab96';

      try {
        const initRes = await fetch('/api/abhayavastra/checkout/' + encodeURIComponent(CHECKOUT_TOKEN) + '/init-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        });
        const initData = await initRes.json();
        if (!initRes.ok || !initData.ok) {
          throw new Error(initData.error || 'Could not initialize payment');
        }
        if (initData.already_paid) {
          window.location.reload();
          return;
        }
        if (typeof window.Razorpay !== 'function') {
          throw new Error('Razorpay payment gateway failed to load. Please refresh and try again.');
        }

        const rzpOptions = {
          key: initData.key_id,
          amount: initData.amount_paise,
          currency: 'INR',
          name: 'Abhaya Vastra',
          description: initData.description || 'Abhaya Vastra Order',
          prefill: {
            name: initData.customer_name || '',
            email: initData.customer_email || '',
            contact: initData.customer_phone || ''
          },
          theme: { color: '#d4af37' },
          modal: {
            ondismiss: function () {
              btn.disabled = false;
              btn.textContent = 'Pay ₹' + initData.total + ' Securely';
              status.textContent = 'Payment cancelled. No order was placed.';
            }
          },
          handler: async function (response) {
            status.textContent = 'Payment received! Confirming your order...';
            try {
              const completeRes = await fetch('/api/abhayavastra/checkout/' + encodeURIComponent(CHECKOUT_TOKEN) + '/complete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  razorpay_payment_id: response.razorpay_payment_id || '',
                  razorpay_order_id: response.razorpay_order_id || '',
                  razorpay_signature: response.razorpay_signature || ''
                })
              });
              const completeData = await completeRes.json();
              if (!completeRes.ok || !completeData.ok) {
                throw new Error(completeData.error || 'Failed to record paid order');
              }
              window.location.href = '/api/abhayavastra/checkout/' + encodeURIComponent(CHECKOUT_TOKEN) + '?paid=1';
            } catch (err) {
              btn.disabled = false;
              btn.textContent = 'Retry Order Confirmation';
              status.style.color = '#f87171';
              status.textContent = err.message || 'Order confirmation error';
            }
          }
        };

        if (initData.razorpay_order_id) {
          rzpOptions.order_id = initData.razorpay_order_id;
        }

        const rzp = new window.Razorpay(rzpOptions);
        rzp.on('payment.failed', function (resp) {
          btn.disabled = false;
          btn.textContent = 'Pay ₹' + initData.total + ' Securely';
          status.style.color = '#f87171';
          status.textContent = (resp && resp.error && resp.error.description) || 'Payment failed. Please try again.';
        });
        rzp.open();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Pay ₹${escapeHtml(formatInr(session.total))} Securely';
        status.style.color = '#f87171';
        status.textContent = err.message || 'Unable to start payment';
      }
    }
  </script>
</body>
</html>`;

    return res.status(200).type('html').send(html);
  } catch (error) {
    console.error('[AbhayaCheckout] render error:', error);
    return res.status(500).send('Unable to load checkout page.');
  }
}

export async function initAbhayaCheckoutPayment(req, res) {
  try {
    const token = String(req.params.token || '').trim();
    const session = await AbhayaVastraCheckoutSession.findOne({ token });
    if (!session) {
      return res.status(404).json({ ok: false, error: 'Checkout session not found or expired.' });
    }
    if (session.status === 'paid') {
      return res.json({
        ok: true,
        already_paid: true,
        order_number: session.store_order_number,
        tracking_url: resolveTrackingHref(session.store_tracking_url, session.store_order_number)
      });
    }

    const snapshot = await abhayaCatalogService.getCatalogSnapshot(true);
    const prepared = await prepareRazorpayCheckoutParams(session, snapshot);
    if (!prepared.ok) {
      return res.status(prepared.status).json({ ok: false, error: prepared.error });
    }
    return res.json(prepared.payload);
  } catch (error) {
    console.error('[AbhayaCheckout] init-payment error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to initialize payment.' });
  }
}

export async function completeAbhayaCheckoutPayment(req, res) {
  const token = String(req.params.token || '').trim();
  if (!token) {
    return res.status(400).json({ ok: false, error: 'Checkout token is required.' });
  }

  if (inFlightTokens.has(token)) {
    return res.status(409).json({ ok: false, error: 'Order submission already in progress.' });
  }

  inFlightTokens.add(token);
  try {
    const session = await AbhayaVastraCheckoutSession.findOne({ token });
    if (!session) {
      return res.status(404).json({ ok: false, error: 'Checkout session not found or expired.' });
    }
    if (session.status === 'paid') {
      return res.json({
        ok: true,
        already_paid: true,
        order_number: session.store_order_number,
        tracking_url: resolveTrackingHref(session.store_tracking_url, session.store_order_number)
      });
    }

    const paymentId = String(req.body?.razorpay_payment_id || '').trim();
    const razorpayOrderId = String(req.body?.razorpay_order_id || session.razorpay_order_id || '').trim();
    const razorpaySignature = String(req.body?.razorpay_signature || '').trim();

    if (!paymentId) {
      return res.status(400).json({
        ok: false,
        error: 'Payment verification failed: missing Razorpay payment ID. No order was created.'
      });
    }

    if (session.razorpay_order_id && session.user_id) {
      const gw = await PaymentGatewayConfig.findOne({
        user_id: session.user_id,
        gateway: 'razorpay',
        is_active: true,
        deleted_at: null
      }).lean();
      const secret = String(gw?.credentials?.key_secret || '').trim();
      if (secret) {
        const expectedSig = crypto
          .createHmac('sha256', secret)
          .update(`${session.razorpay_order_id}|${paymentId}`)
          .digest('hex');
        const sigBuf = Buffer.from(razorpaySignature);
        const expBuf = Buffer.from(expectedSig);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
          return res.status(400).json({
            ok: false,
            error: 'Invalid Razorpay signature. Order was not submitted.'
          });
        }
      }
    }

    let orderNumber = `AVW-${token.slice(0, 8).toUpperCase()}`;
    let storeOrderId = '';
    let trackingUrl = resolveTrackingHref('', orderNumber);
    let storeData = null;

    if (abhayaCatalogService.getBridgeSecret()) {
      const storePayload = {
        customer_name: session.customer_name,
        customer_phone: session.customer_phone,
        customer_email: session.customer_email || '',
        address: session.address,
        city: session.city,
        state: session.state || '',
        zip: session.zip,
        items: (session.items || []).map((item) => ({
          id: item.product_id || item.id,
          product_id: item.product_id || item.id,
          name: item.name,
          price: Number(item.price) || 0,
          quantity: Number(item.quantity) || 1,
          size: item.size || '',
          color: item.color || '',
          is_combo: Boolean(item.is_combo),
          combo_type: item.combo_type || '',
          male_size: item.male_size || '',
          female_size: item.female_size || '',
          image: item.image_url || ''
        })),
        subtotal: Number(session.subtotal) || 0,
        discount: Number(session.discount) || 0,
        shipping_charge: Number(session.shipping_charge) || 0,
        total: Number(session.total) || 0,
        coupon_code: session.coupon_code || null,
        razorpay_payment_id: paymentId,
        razorpay_order_id: razorpayOrderId,
        razorpay_signature: razorpaySignature
      };

      const storeRes = await fetch(`${abhayaCatalogService.getApiBase()}/whatsapp/checkout/submit-order`, {
        method: 'POST',
        headers: abhayaCatalogService.getBridgeHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(storePayload),
        signal: AbortSignal.timeout(15000)
      });

      storeData = await storeRes.json().catch(() => ({}));
      if (!storeRes.ok || !storeData?.ok) {
        return res.status(storeRes.status === 400 ? 400 : 502).json({
          ok: false,
          error:
            storeData?.error ||
            'Store order confirmation failed after payment. Please contact Abhaya Vastra support with your Razorpay payment ID.'
        });
      }

      orderNumber = String(storeData.order_number || orderNumber);
      storeOrderId = String(storeData.order_id || '');
      trackingUrl = resolveTrackingHref(storeData.tracking_url, orderNumber);
    }

    session.status = 'paid';
    session.razorpay_payment_id = paymentId;
    session.razorpay_order_id = razorpayOrderId;
    session.razorpay_signature = razorpaySignature;
    session.store_order_id = storeOrderId;
    session.store_order_number = orderNumber;
    session.store_tracking_url = trackingUrl;
    session.store_response = storeData;
    session.paid_at = new Date();
    await session.save();

    if (session.whatsapp_phone_id) {
      const { cart_summary } = abhayaCatalogService.formatCartSummary(session.items);
      const receiptText =
        `✅ *Payment Successful & Order Confirmed!*\n\n` +
        `*Order #:* ${orderNumber}\n` +
        `*Paid Amount:* ₹${formatInr(session.total)}\n` +
        `*Deliver To:* ${session.customer_name}, ${session.address}, ${session.city} - ${session.zip}\n\n` +
        `*Items Ordered:*\n${cart_summary}\n\n` +
        `*Track Order:* ${trackingUrl}\n` +
        `Thank you for shopping with *Abhaya Vastra*! 🛍️`;

      unifiedWhatsAppService
        .sendMessage(session.user_id.toString(), {
          recipientNumber: session.customer_phone,
          whatsappPhoneNumberId: session.whatsapp_phone_id.toString(),
          messageText: receiptText,
          messageType: 'text'
        })
        .catch((err) => {
          console.warn('[AbhayaCheckout] Failed to send WhatsApp confirmation:', err.message);
        });
    }

    const whatsappUrl = await resolveWhatsAppChatUrl(session);
    return res.json({
      ok: true,
      order_number: orderNumber,
      tracking_url: trackingUrl,
      whatsapp_url: whatsappUrl
    });
  } catch (error) {
    console.error('[AbhayaCheckout] complete error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to complete order.' });
  } finally {
    inFlightTokens.delete(token);
  }
}

export async function renderAbhayaShopByCode(req, res) {
  try {
    const code = String(req.params.code || '').trim();
    if (!code) {
      return renderAbhayaShopPage(req, res);
    }
    const botSession = await AbhayaVastraBotSession.findOne({ short_code: code }).lean();
    if (botSession) {
      return renderAbhayaShopPage(req, res, {
        u: String(botSession.user_id || ''),
        p: String(botSession.whatsapp_phone_id || ''),
        c: String(botSession.customer_phone || ''),
        name: String(botSession.customer_name || ''),
        email: botSession.customer_email === '__skipped__' ? '' : String(botSession.customer_email || ''),
        address: String(botSession.customer_address || ''),
        city: String(botSession.customer_city || ''),
        state: String(botSession.customer_state || ''),
        zip: String(botSession.customer_zip || '')
      });
    }
    return renderAbhayaShopPage(req, res);
  } catch (error) {
    console.error('[AbhayaShop] short link error:', error);
    return res.status(500).send('Unable to load Abhaya Vastra store right now.');
  }
}

export async function renderAbhayaShopPage(req, res, overrides = {}) {
  try {
    const snapshot = await abhayaCatalogService.getCatalogSnapshot();
    const userId = String(overrides.u ?? req.query?.u ?? '').trim();
    const phoneId = String(overrides.p ?? req.query?.p ?? '').trim();
    const customerPhone = String(overrides.c ?? req.query?.c ?? '').trim();
    const whatsappUrl = await resolveWhatsAppChatUrl(phoneId ? { whatsapp_phone_id: phoneId } : null);

    // Browsers natively support WebP directly from CDN — no blocking server-side Sharp conversion on page load
    const itemsPayload = (snapshot.items || []).map((it) => {
      const gallery = Array.isArray(it.multipleImages) && it.multipleImages.length
        ? it.multipleImages
        : [it.image, it.hoverImage].filter(Boolean);
      return {
        id: it.id,
        name: it.name,
        description: it.description || '',
        price: Number(it.price) || 0,
        mrp: Number(it.mrp) || Number(it.price) || 0,
        discount_pct: Number(it.discount_pct) || 0,
        category_id: it.category_id,
        category_name: it.category_name,
        colors: it.colors || [],
        sizes: it.sizes || ['Free'],
        is_combo: Boolean(it.is_combo),
        male_sizes: it.male_sizes || [],
        female_sizes: it.female_sizes || [],
        isBestseller: Boolean(it.isBestseller),
        isNewArrival: Boolean(it.isNewArrival),
        image: it.image || gallery[0] || '',
        hoverImage: it.hoverImage || gallery[1] || '',
        images: gallery.slice(0, 5)
      };
    });

    const heroBanner = snapshot.banners?.[0] || null;
    const addonRaw = (snapshot.items || []).find(
      (it) => /accessor/i.test(it.category_name || '') && it.price <= 199
    ) || (snapshot.items || []).find((it) => /accessor/i.test(it.category_name || '')) || null;

    const bootstrapData = {
      store_name: 'Abhaya Vastra',
      shipping_charge: snapshot.shipping_charge || 0,
      free_shipping_threshold: snapshot.free_shipping_threshold,
      min_order_value: snapshot.min_order_value || 0,
      user_id: userId,
      whatsapp_phone_id: phoneId,
      customer_phone: customerPhone,
      whatsapp_url: whatsappUrl,
      prefill: {
        name: overrides.name || '',
        email: overrides.email || '',
        address: overrides.address || '',
        city: overrides.city || '',
        state: overrides.state || '',
        zip: overrides.zip || ''
      },
      categories: snapshot.categories || [],
      items: itemsPayload,
      addon_item: addonRaw
        ? {
            id: addonRaw.id,
            name: addonRaw.name,
            price: Number(addonRaw.price) || 0,
            color: addonRaw.default_color || addonRaw.colors?.[0] || '',
            size: addonRaw.sizes?.[0] || 'Free',
            image: addonRaw.image || ''
          }
        : null
    };

    const bannerImg = heroBanner?.mobile_image_url || heroBanner?.image_url || '';
    const bannerHtml = heroBanner
      ? `<div class="hero">
          ${bannerImg ? `<img src="${escapeHtml(bannerImg)}" alt="${escapeHtml(heroBanner.title || 'Abhaya Vastra')}" class="hero-img" />` : ''}
          <div class="hero-overlay">
            <div class="hero-tag">NEW COLLECTION</div>
            <div class="hero-title">${escapeHtml(heroBanner.title || 'Timeless Styles. Everyday Confidence.')}</div>
            ${heroBanner.subtitle ? `<div class="hero-sub">${escapeHtml(heroBanner.subtitle)}</div>` : ''}
          </div>
        </div>`
      : '';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Abhaya Vastra — Official WhatsApp Store</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    :root{--bg:#0c0a08;--card:#16130f;--line:#2e261a;--gold:#d4af37;--gold2:#f3d478;--ink:#f6f0e6;--muted:#b2a592;}
    *{box-sizing:border-box;}
    body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding-bottom:98px;-webkit-font-smoothing:antialiased;}
    .topbar{position:sticky;top:0;z-index:30;background:rgba(12,10,8,.92);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);}
    .topbar-in{max-width:900px;margin:0 auto;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;}
    .wrap{max-width:900px;margin:0 auto;padding:14px;}
    .hero{position:relative;border-radius:16px;overflow:hidden;border:1px solid var(--line);margin-bottom:14px;min-height:165px;background:#1a1510;}
    .hero-img{width:100%;height:200px;object-fit:cover;display:block;filter:brightness(.72);}
    .hero-overlay{position:absolute;inset:0;background:linear-gradient(180deg,rgba(12,10,8,.15) 0%,rgba(12,10,8,.88) 100%);display:flex;flex-direction:column;justify-content:flex-end;padding:16px;}
    .hero-tag{display:inline-block;align-self:flex-start;background:rgba(212,175,55,.18);border:1px solid var(--gold);color:var(--gold2);font-size:10px;font-weight:800;letter-spacing:1px;padding:3px 8px;border-radius:999px;margin-bottom:6px;}
    .hero-title{font-size:19px;font-weight:800;color:#fff;line-height:1.2;}
    .hero-sub{font-size:12px;color:#e0d6c6;margin-top:4px;line-height:1.35;}
    .controls{display:flex;gap:8px;align-items:center;}
    .controls input{flex:1;margin-top:0;}
    .controls select{width:auto;min-width:128px;margin-top:0;}
    .cats{display:flex;gap:8px;overflow-x:auto;padding:12px 0 6px;scrollbar-width:none;}
    .cats::-webkit-scrollbar{display:none;}
    .cat{background:#181410;border:1px solid #352c1e;color:#e5dccb;padding:8px 14px;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer;}
    .cat.active{background:var(--gold);color:#111;border-color:var(--gold);font-weight:800;}
    .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:10px;}
    @media(min-width:680px){.grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;}}
    .pcard{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;}
    .pimg-wrap{position:relative;aspect-ratio:4/5;background:#201a13;cursor:pointer;overflow:hidden;}
    .pimg{width:100%;height:100%;object-fit:cover;display:block;}
    .pbadge{position:absolute;top:8px;left:8px;background:rgba(12,10,8,.82);border:1px solid var(--gold);color:var(--gold2);font-size:10px;font-weight:800;padding:3px 7px;border-radius:999px;}
    .pdisc{position:absolute;top:8px;right:8px;background:#14532d;color:#bbf7d0;font-size:10px;font-weight:800;padding:3px 7px;border-radius:999px;}
    .pbody{padding:10px;display:flex;flex-direction:column;flex:1;justify-content:space-between;gap:8px;}
    .pcat{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.4px;}
    .pname{font-weight:700;font-size:14px;line-height:1.28;color:#fff7e8;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer;}
    .pprice{font-weight:800;color:var(--gold);font-size:15px;}
    .pmrp{text-decoration:line-through;color:#786c5a;font-size:12px;font-weight:400;margin-left:4px;}
    .btn{background:var(--gold);color:#111;border:none;border-radius:10px;padding:9px 12px;font-weight:800;cursor:pointer;white-space:nowrap;font-size:13px;}
    .btn:disabled{opacity:.6;cursor:not-allowed;}
    .btn-ghost{background:#1e1912;color:var(--gold);border:1px solid #4a3d28;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:4px;}
    .pill{display:inline-block;padding:7px 13px;border-radius:9px;border:1px solid #3a3022;background:#110e0b;color:var(--ink);font-size:13px;cursor:pointer;margin:4px 5px 0 0;}
    .pill.active{background:var(--gold);color:#111;border-color:var(--gold);font-weight:800;}
    .qtybar{display:inline-flex;align-items:center;gap:10px;background:#221c15;border:1px solid #4a3d28;border-radius:10px;padding:5px 10px;}
    .qbtn{background:none;border:none;color:var(--gold);font-size:18px;font-weight:800;cursor:pointer;padding:0 6px;}
    .bar{position:fixed;bottom:0;left:0;right:0;background:rgba(22,19,15,.97);backdrop-filter:blur(8px);border-top:1px solid #3a3022;padding:12px 16px;display:flex;justify-content:center;z-index:25;}
    .bar-in{max-width:900px;width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px;}
    .modal{position:fixed;inset:0;background:rgba(0,0,0,.82);display:none;align-items:flex-end;justify-content:center;z-index:50;}
    .sheet{background:var(--card);border-top:1px solid #3a3022;border-radius:18px 18px 0 0;width:100%;max-width:680px;max-height:90vh;overflow-y:auto;padding:20px;}
    .upsell{display:flex;justify-content:space-between;align-items:center;gap:10px;background:#1f1911;border:1px dashed var(--gold);border-radius:12px;padding:10px 12px;margin-top:12px;}
    input,select{width:100%;background:#100d0a;border:1px solid #3a3022;color:#fff7e8;border-radius:10px;padding:10px 12px;font-size:14px;margin-top:6px;}
    .grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
    .gstrip{display:flex;gap:8px;overflow-x:auto;margin-top:10px;}
    .gthumb{width:64px;height:80px;border-radius:8px;object-fit:cover;border:2px solid transparent;cursor:pointer;flex-shrink:0;}
    .gthumb.active{border-color:var(--gold);}
  </style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-in">
      <div>
        <div style="font-size:19px;font-weight:900;color:var(--gold);letter-spacing:0.6px;">ABHAYA VASTRA</div>
        <div style="font-size:11px;color:var(--muted);">${itemsPayload.length} Styles • ${bootstrapData.shipping_charge === 0 ? 'Free Pan-India Shipping' : 'Shipping ₹' + bootstrapData.shipping_charge}</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button class="btn-ghost" onclick="openTrackModal()">📦 Track</button>
        <a class="btn-ghost" href="${escapeHtml(whatsappUrl)}">💬 Chat</a>
      </div>
    </div>
  </div>

  <div class="wrap">
    ${bannerHtml}
    <div class="controls">
      <input id="searchInput" placeholder="Search sarees, t-shirts, vest tops..." oninput="renderMenu()" />
      <select id="sortSelect" onchange="renderMenu()">
        <option value="featured">Featured</option>
        <option value="bestseller">Bestsellers</option>
        <option value="price_asc">Price: Low–High</option>
        <option value="price_desc">Price: High–Low</option>
      </select>
    </div>
    <div id="catBar" class="cats"></div>
    <div id="menuList" class="grid"></div>
  </div>

  <div id="cartBar" class="bar" style="display:none;">
    <div class="bar-in">
      <div>
        <div id="barCount" style="font-size:13px;color:var(--muted);"></div>
        <div id="barTotal" style="font-size:18px;font-weight:800;color:var(--gold);"></div>
      </div>
      <button class="btn" style="padding:12px 20px;font-size:15px;" onclick="openCart()">View Bag &amp; Pay →</button>
    </div>
  </div>

  <div id="variantModal" class="modal" onclick="if(event.target===this)closeVariantModal()">
    <div class="sheet">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div id="varTitle" style="font-size:18px;font-weight:800;color:var(--gold);"></div>
        <button onclick="closeVariantModal()" style="background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;">✕</button>
      </div>
      <div id="varMeta" style="font-size:13px;color:var(--muted);margin-top:4px;"></div>
      <div id="varGallery" class="gstrip"></div>
      <div id="varDesc" style="font-size:13px;color:#d6cbb8;margin-top:10px;line-height:1.45;"></div>
      <div id="varColorWrap" style="margin-top:14px;"></div>
      <div id="varSizeWrap" style="margin-top:14px;"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;">
        <span style="font-size:13px;color:var(--muted);">Quantity</span>
        <div class="qtybar">
          <button class="qbtn" onclick="changePickerQty(-1)">−</button>
          <span id="pickerQty" style="font-weight:700;min-width:18px;text-align:center;">1</span>
          <button class="qbtn" onclick="changePickerQty(1)">+</button>
        </div>
      </div>
      <button id="varAddBtn" class="btn" style="width:100%;margin-top:16px;padding:13px;font-size:15px;" onclick="confirmVariantAdd()">Add to Bag</button>
    </div>
  </div>

  <div id="cartModal" class="modal" onclick="if(event.target===this)closeCart()">
    <div class="sheet">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div style="font-size:18px;font-weight:800;color:var(--gold);">🛍️ Your Shopping Bag</div>
        <button onclick="closeCart()" style="background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;">✕</button>
      </div>
      <div id="cartItemsWrap" style="margin-top:12px;"></div>
      <div id="addonUpsellWrap"></div>

      <div style="display:flex;gap:8px;margin-top:12px;">
        <input id="couponInput" placeholder="Coupon code (optional)" style="margin-top:0;flex:1;" />
        <button class="btn-ghost" onclick="applyCoupon()" style="border-radius:10px;padding:0 14px;">Apply</button>
      </div>
      <div id="couponMsg" style="font-size:12px;margin-top:4px;"></div>

      <div style="margin-top:12px;">
        <label style="font-size:12px;color:var(--muted);">Full Name *</label>
        <input id="nameInput" placeholder="Enter your full name" />
      </div>
      <div class="grid2" style="margin-top:10px;">
        <div>
          <label style="font-size:12px;color:var(--muted);">WhatsApp Phone *</label>
          <input id="phoneInput" placeholder="91XXXXXXXXXX" />
        </div>
        <div>
          <label style="font-size:12px;color:var(--muted);">Email (for invoice)</label>
          <input id="emailInput" placeholder="you@example.com" />
        </div>
      </div>
      <div style="margin-top:10px;">
        <label style="font-size:12px;color:var(--muted);">Delivery Address *</label>
        <input id="addressInput" placeholder="House/Flat No, Street, Area" />
      </div>
      <div class="grid2" style="margin-top:10px;">
        <div>
          <label style="font-size:12px;color:var(--muted);">City *</label>
          <input id="cityInput" placeholder="City" />
        </div>
        <div>
          <label style="font-size:12px;color:var(--muted);">Pincode *</label>
          <input id="zipInput" placeholder="6-digit pincode" />
        </div>
      </div>
      <div style="margin-top:10px;">
        <label style="font-size:12px;color:var(--muted);">State</label>
        <input id="stateInput" placeholder="State (e.g. Karnataka)" />
      </div>

      <div id="totalsBreakdown" style="margin-top:12px;font-size:13px;color:var(--muted);"></div>
      <div id="payErr" style="color:#f87171;font-size:13px;margin-top:8px;"></div>
      <button id="sheetPayBtn" class="btn" style="width:100%;margin-top:12px;padding:14px;font-size:16px;" onclick="payNow()"></button>
    </div>
  </div>

  <div id="trackModal" class="modal" onclick="if(event.target===this)closeTrackModal()">
    <div class="sheet">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div style="font-size:18px;font-weight:800;color:var(--gold);">📦 Track Your Order</div>
        <button onclick="closeTrackModal()" style="background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;">✕</button>
      </div>
      <div style="margin-top:12px;">
        <label style="font-size:12px;color:var(--muted);">WhatsApp Phone Number or Order # (e.g. AVW-... / ORD-...)</label>
        <input id="trackPhoneInput" placeholder="91XXXXXXXXXX or AVW-XXXXXX" />
      </div>
      <button class="btn" style="width:100%;margin-top:12px;padding:12px;" onclick="fetchTrackStatus()">Check Order Status</button>
      <div id="trackResult" style="margin-top:14px;font-size:14px;color:#e5dccb;"></div>
    </div>
  </div>

  <script>
    const DATA = ${JSON.stringify(bootstrapData)};
    let activeCat = 'all';
    const cart = new Map();
    let activePicker = null;
    let appliedCoupon = null;

    document.getElementById('phoneInput').value = DATA.customer_phone || '';
    document.getElementById('trackPhoneInput').value = DATA.customer_phone || '';
    document.getElementById('nameInput').value = DATA.prefill.name || '';
    document.getElementById('emailInput').value = DATA.prefill.email || '';
    document.getElementById('addressInput').value = DATA.prefill.address || '';
    document.getElementById('cityInput').value = DATA.prefill.city || '';
    document.getElementById('stateInput').value = DATA.prefill.state || '';
    document.getElementById('zipInput').value = DATA.prefill.zip || '';

    function fmt(n){ const r = Math.round((Number(n)||0)*100)/100; return Number.isInteger(r)?String(r):r.toFixed(2).replace(/\\.00$/,''); }
    function escapeJsHtml(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}

    function renderCats() {
      const bar = document.getElementById('catBar');
      const pills = [
        { id: 'all', name: 'All (' + DATA.items.length + ')' },
        { id: 'recs', name: '⭐ Bestsellers' },
        { id: 'new', name: '✨ New Arrivals' },
        { id: 'under599', name: '🔥 Under ₹599' },
        ...DATA.categories
      ];
      bar.innerHTML = pills.map(c =>
        '<button class="cat ' + (activeCat === c.id ? 'active' : '') + '" onclick="setCat(\\'' + c.id.replace(/'/g, '') + '\\')">' + escapeJsHtml(c.name) + '</button>'
      ).join('');
    }
    function setCat(id){ activeCat = id; renderCats(); renderMenu(); }

    function makeLineKey(prodId, color, size, mSize, fSize){
      return prodId + '::' + (color||'') + '::' + ((mSize||fSize) ? (mSize||'') + '/' + (fSize||'') : (size||''));
    }

    function addLine(item, color, size, mSize, fSize, delta){
      const key = makeLineKey(item.id, color, size, mSize, fSize);
      const prev = cart.get(key);
      const nextQty = (prev ? prev.quantity : 0) + delta;
      if (nextQty <= 0) {
        cart.delete(key);
      } else {
        cart.set(key, {
          key,
          product_id: item.id,
          name: item.name,
          price: item.price,
          color: color || '',
          size: (mSize || fSize) ? ((mSize||'') + '/' + (fSize||'')) : (size || 'Free'),
          is_combo: Boolean(item.is_combo),
          male_size: mSize || '',
          female_size: fSize || '',
          image: item.image || '',
          quantity: nextQty
        });
      }
      renderMenu(); updateBar();
      if (document.getElementById('cartModal').style.display === 'flex') renderCartSheet();
    }

    function openVariantPicker(prodId, instantIfSimple){
      const item = DATA.items.find(x => x.id === prodId);
      if (!item) return;
      const colors = item.colors && item.colors.length ? item.colors : ['Default'];
      const sizes = item.sizes && item.sizes.length ? item.sizes : ['Free'];
      if (instantIfSimple && colors.length <= 1 && sizes.length <= 1 && !item.is_combo) {
        addLine(item, colors[0] === 'Default' ? '' : colors[0], sizes[0], '', '', 1);
        return;
      }
      activePicker = {
        item,
        color: colors[0] === 'Default' ? '' : colors[0],
        size: sizes[0] || 'Free',
        mSize: (item.male_sizes && item.male_sizes[0]) || 'M',
        fSize: (item.female_sizes && item.female_sizes[0]) || 'M',
        qty: 1,
        imgIdx: 0
      };
      renderVariantPicker();
      document.getElementById('variantModal').style.display = 'flex';
    }
    function closeVariantModal(){ document.getElementById('variantModal').style.display = 'none'; }
    function changePickerQty(delta){
      if (!activePicker) return;
      activePicker.qty = Math.max(1, Math.min(20, activePicker.qty + delta));
      renderVariantPicker();
    }
    function renderVariantPicker(){
      if (!activePicker) return;
      const it = activePicker.item;
      document.getElementById('varTitle').textContent = it.name;
      document.getElementById('varMeta').textContent = it.category_name + ' • ₹' + fmt(it.price) + (it.mrp > it.price ? ' (MRP ₹' + fmt(it.mrp) + ')' : '');
      const imgs = it.images && it.images.length ? it.images : (it.image ? [it.image] : []);
      document.getElementById('varGallery').innerHTML = imgs.map((src, idx) =>
        '<img src="' + escapeJsHtml(src) + '" class="gthumb ' + (activePicker.imgIdx === idx ? 'active' : '') + '" onclick="activePicker.imgIdx=' + idx + ';renderVariantPicker()" />'
      ).join('');
      document.getElementById('varDesc').textContent = it.description || '';
      const colors = it.colors && it.colors.length ? it.colors : [];
      document.getElementById('varColorWrap').innerHTML = colors.length
        ? '<div style="font-size:12px;color:#b2a592;">Select Color</div><div>' + colors.map(c =>
            '<button class="pill ' + (activePicker.color === c ? 'active' : '') + '" onclick="pickColor(\\'' + escapeJsHtml(c).replace(/'/g, '') + '\\')">' + escapeJsHtml(c) + '</button>'
          ).join('') + '</div>'
        : '';

      if (it.is_combo) {
        const ms = it.male_sizes && it.male_sizes.length ? it.male_sizes : ['S','M','L','XL','XXL'];
        const fs = it.female_sizes && it.female_sizes.length ? it.female_sizes : ['XS','S','M','L','XL'];
        document.getElementById('varSizeWrap').innerHTML =
          '<div style="font-size:12px;color:#b2a592;">Men\\'s Size</div><div>' + ms.map(s => '<button class="pill ' + (activePicker.mSize===s?'active':'') + '" onclick="activePicker.mSize=\\''+s+'\\';renderVariantPicker()">'+s+'</button>').join('') + '</div>' +
          '<div style="font-size:12px;color:#b2a592;margin-top:10px;">Women\\'s Size</div><div>' + fs.map(s => '<button class="pill ' + (activePicker.fSize===s?'active':'') + '" onclick="activePicker.fSize=\\''+s+'\\';renderVariantPicker()">'+s+'</button>').join('') + '</div>';
      } else {
        const sizes = it.sizes && it.sizes.length ? it.sizes : ['Free'];
        document.getElementById('varSizeWrap').innerHTML =
          '<div style="font-size:12px;color:#b2a592;">Select Size</div><div>' + sizes.map(s =>
            '<button class="pill ' + (activePicker.size === s ? 'active' : '') + '" onclick="activePicker.size=\\'' + escapeJsHtml(s) + '\\';renderVariantPicker()">' + escapeJsHtml(s) + '</button>'
          ).join('') + '</div>';
      }
      document.getElementById('pickerQty').textContent = String(activePicker.qty);
      document.getElementById('varAddBtn').textContent = 'Add to Bag — ₹' + fmt(it.price * activePicker.qty);
    }
    function pickColor(c){ activePicker.color = c; renderVariantPicker(); }
    function confirmVariantAdd(){
      if (!activePicker) return;
      const it = activePicker.item;
      addLine(it, activePicker.color, activePicker.size, it.is_combo ? activePicker.mSize : '', it.is_combo ? activePicker.fSize : '', activePicker.qty);
      closeVariantModal();
    }

    function getCartArray(){ return Array.from(cart.values()); }
    function computeTotals(){
      const items = getCartArray();
      const subtotal = Math.round(items.reduce((a,b) => a + b.price * b.quantity, 0)*100)/100;
      const discount = appliedCoupon ? Math.min(subtotal, appliedCoupon.discount || 0) : 0;
      const freeTh = DATA.free_shipping_threshold;
      const ship = (!items.length || (freeTh !== null && freeTh !== undefined && subtotal >= freeTh)) ? 0 : (DATA.shipping_charge || 0);
      const total = Math.max(0, Math.round((subtotal - discount + ship)*100)/100);
      return { subtotal, discount, ship, total };
    }
    function updateBar(){
      const items = getCartArray();
      const bar = document.getElementById('cartBar');
      if (!items.length){ bar.style.display = 'none'; return; }
      const count = items.reduce((a,b) => a + b.quantity, 0);
      const t = computeTotals();
      document.getElementById('barCount').textContent = count + ' item' + (count===1?'':'s') + ' in bag';
      document.getElementById('barTotal').textContent = '₹' + fmt(t.total);
      bar.style.display = 'flex';
    }
    function renderMenu(){
      const q = (document.getElementById('searchInput').value || '').trim().toLowerCase();
      const sortMode = document.getElementById('sortSelect').value || 'featured';
      let list = DATA.items.filter(it => {
        if (activeCat === 'recs' && !it.isBestseller) return false;
        if (activeCat === 'new' && !it.isNewArrival) return false;
        if (activeCat === 'under599' && it.price > 599) return false;
        if (!['all','recs','new','under599'].includes(activeCat) && it.category_id !== activeCat) return false;
        if (q && !it.name.toLowerCase().includes(q) && !(it.category_name||'').toLowerCase().includes(q) && !(it.description||'').toLowerCase().includes(q)) return false;
        return true;
      });
      if (sortMode === 'price_asc') list = list.slice().sort((a,b) => a.price - b.price);
      else if (sortMode === 'price_desc') list = list.slice().sort((a,b) => b.price - a.price);
      else if (sortMode === 'bestseller') list = list.slice().sort((a,b) => (b.isBestseller?1:0) - (a.isBestseller?1:0));

      document.getElementById('menuList').innerHTML = list.map(it => {
        const img = it.image ? '<img class="pimg" src="' + escapeJsHtml(it.image) + '" loading="lazy" alt="' + escapeJsHtml(it.name) + '" />' : '<div class="pimg" style="display:flex;align-items:center;justify-content:center;font-size:32px;">🛍️</div>';
        const badge = it.isBestseller ? '<span class="pbadge">⭐ Bestseller</span>' : (it.isNewArrival ? '<span class="pbadge">✨ New</span>' : '');
        const disc = it.discount_pct >= 5 ? '<span class="pdisc">' + Math.round(it.discount_pct) + '% OFF</span>' : '';
        const mrpHtml = it.mrp > it.price ? '<span class="pmrp">₹' + fmt(it.mrp) + '</span>' : '';
        const meta = [it.colors?.length ? it.colors.length + ' color' + (it.colors.length>1?'s':'') : '', it.sizes?.length ? it.sizes.join('/') : ''].filter(Boolean).join(' • ');
        const btnLabel = (it.colors?.length > 1 || it.sizes?.length > 1 || it.is_combo) ? 'Select Size' : '+ Add';
        return '<div class="pcard">' +
          '<div class="pimg-wrap" onclick="openVariantPicker(\\'' + it.id + '\\', false)">' + img + badge + disc + '</div>' +
          '<div class="pbody">' +
            '<div><div class="pcat">' + escapeJsHtml(it.category_name) + '</div>' +
            '<div class="pname" onclick="openVariantPicker(\\'' + it.id + '\\', false)">' + escapeJsHtml(it.name) + '</div>' +
            (meta ? '<div style="font-size:11px;color:#b2a592;margin-top:3px;">' + escapeJsHtml(meta) + '</div>' : '') + '</div>' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px;">' +
              '<div class="pprice">₹' + fmt(it.price) + mrpHtml + '</div>' +
              '<button class="btn" onclick="openVariantPicker(\\'' + it.id + '\\', true)">' + btnLabel + '</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('') || '<div style="grid-column:1/-1;padding:32px;text-align:center;color:#999;">No matching styles found.</div>';
    }
    function openCart(){ renderCartSheet(); document.getElementById('cartModal').style.display = 'flex'; }
    function closeCart(){ document.getElementById('cartModal').style.display = 'none'; }
    function adjustLine(key, delta){
      const line = cart.get(key);
      if (!line) return;
      const next = line.quantity + delta;
      if (next <= 0) cart.delete(key); else line.quantity = next;
      updateBar(); renderCartSheet();
    }
    function renderCartSheet(){
      const items = getCartArray();
      if (!items.length){ closeCart(); return; }
      document.getElementById('cartItemsWrap').innerHTML = items.map(it =>
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #2a2319;"><div><div style="font-weight:600;">' + escapeJsHtml(it.name) + '</div><div style="font-size:12px;color:#b8ab96;">' + escapeJsHtml([it.color, it.size].filter(Boolean).join(' • ')) + ' • ₹' + fmt(it.price) + ' × ' + it.quantity + '</div></div><div style="display:flex;align-items:center;gap:10px;"><div class="qtybar"><button class="qbtn" onclick="adjustLine(\\'' + escapeJsHtml(it.key) + '\\',-1)">−</button><span>' + it.quantity + '</span><button class="qbtn" onclick="adjustLine(\\'' + escapeJsHtml(it.key) + '\\',1)">+</button></div><b>₹' + fmt(it.price*it.quantity) + '</b></div></div>'
      ).join('');
      const addon = DATA.addon_item;
      const upsellWrap = document.getElementById('addonUpsellWrap');
      const hasAddon = addon && items.some(x => x.product_id === addon.id);
      if (addon && !hasAddon) {
        upsellWrap.innerHTML = '<div class="upsell"><div><div style="font-size:12px;color:#d4af37;font-weight:700;">✨ Complete Your Look</div><div style="font-size:14px;font-weight:600;">' + escapeJsHtml(addon.name) + ' • ₹' + fmt(addon.price) + '</div></div><button class="btn" onclick="openVariantPicker(\\'' + addon.id + '\\')">+ Add ₹' + fmt(addon.price) + '</button></div>';
      } else {
        upsellWrap.innerHTML = '';
      }
      const t = computeTotals();
      document.getElementById('totalsBreakdown').innerHTML =
        '<div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>₹' + fmt(t.subtotal) + '</span></div>' +
        (t.discount > 0 ? '<div style="display:flex;justify-content:space-between;color:#4ade80;"><span>Coupon Discount</span><span>-₹' + fmt(t.discount) + '</span></div>' : '') +
        '<div style="display:flex;justify-content:space-between;"><span>Shipping</span><span>' + (t.ship > 0 ? '₹' + fmt(t.ship) : 'FREE') + '</span></div>' +
        '<div style="display:flex;justify-content:space-between;font-weight:800;color:#d4af37;font-size:16px;margin-top:6px;"><span>Total Payable</span><span>₹' + fmt(t.total) + '</span></div>';
      document.getElementById('sheetPayBtn').textContent = 'Pay ₹' + fmt(t.total) + ' with Razorpay';
    }
    async function applyCoupon(){
      const code = (document.getElementById('couponInput').value || '').trim();
      const msg = document.getElementById('couponMsg');
      if (!code){ appliedCoupon = null; msg.textContent = ''; renderCartSheet(); return; }
      const t = computeTotals();
      try {
        const res = await fetch('/api/abhayavastra/coupon/check', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ code, amount: t.subtotal })
        });
        const d = await res.json();
        if (d.success && d.data) {
          appliedCoupon = { code, discount: Number(d.data.discount_amount || d.data.discount || 0) };
          msg.style.color = '#4ade80';
          msg.textContent = 'Coupon applied: -₹' + fmt(appliedCoupon.discount);
          renderCartSheet();
        } else {
          appliedCoupon = null;
          msg.style.color = '#f87171';
          msg.textContent = d.message || 'Invalid coupon';
          renderCartSheet();
        }
      } catch {
        msg.style.color = '#f87171'; msg.textContent = 'Unable to check coupon right now.';
      }
    }
    async function payNow(){
      const errEl = document.getElementById('payErr');
      const btn = document.getElementById('sheetPayBtn');
      const name = (document.getElementById('nameInput').value || '').trim();
      const phone = (document.getElementById('phoneInput').value || '').trim();
      const email = (document.getElementById('emailInput').value || '').trim();
      const address = (document.getElementById('addressInput').value || '').trim();
      const city = (document.getElementById('cityInput').value || '').trim();
      const state = (document.getElementById('stateInput').value || '').trim();
      const zip = (document.getElementById('zipInput').value || '').trim();
      const items = getCartArray();
      if (!name || !phone || !address || !city || !zip || !items.length){
        errEl.textContent = 'Please fill in your name, phone, address, city, and pincode.';
        return;
      }
      errEl.textContent = ''; btn.disabled = true; btn.textContent = 'Opening Razorpay...';
      try {
        const res = await fetch('/api/abhayavastra/order/create-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: DATA.user_id,
            whatsapp_phone_id: DATA.whatsapp_phone_id,
            customer_name: name,
            customer_phone: phone,
            customer_email: email,
            address, city, state, zip,
            coupon_code: appliedCoupon ? appliedCoupon.code : '',
            discount: appliedCoupon ? appliedCoupon.discount : 0,
            items: items.map(it => ({
              id: it.product_id,
              quantity: it.quantity,
              color: it.color,
              size: it.size,
              is_combo: it.is_combo,
              male_size: it.male_size,
              female_size: it.female_size
            }))
          })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not start checkout');

        if (typeof window.Razorpay !== 'function') {
          window.location.href = '/api/abhayavastra/checkout/' + encodeURIComponent(data.token);
          return;
        }
        const rzpOptions = {
          key: data.key_id,
          amount: data.amount_paise,
          currency: 'INR',
          name: 'Abhaya Vastra',
          description: data.description,
          prefill: { name: data.customer_name, email: data.customer_email || '', contact: data.customer_phone },
          theme: { color: '#d4af37' },
          modal: { ondismiss: function () { btn.disabled = false; renderCartSheet(); } },
          handler: async function (response) {
            btn.disabled = true; btn.textContent = 'Confirming order...';
            try {
              const completeRes = await fetch('/api/abhayavastra/checkout/' + encodeURIComponent(data.token) + '/complete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  razorpay_payment_id: response.razorpay_payment_id || '',
                  razorpay_order_id: response.razorpay_order_id || '',
                  razorpay_signature: response.razorpay_signature || ''
                })
              });
              const completeData = await completeRes.json();
              if (!completeRes.ok || !completeData.ok) throw new Error(completeData.error || 'Failed to record paid order');
              window.location.href = '/api/abhayavastra/checkout/' + encodeURIComponent(data.token) + '?paid=1';
            } catch (err) {
              errEl.textContent = err.message || 'Order confirmation error';
              btn.disabled = false; renderCartSheet();
            }
          }
        };
        if (data.razorpay_order_id) rzpOptions.order_id = data.razorpay_order_id;
        const rzp = new window.Razorpay(rzpOptions);
        rzp.on('payment.failed', function (resp) {
          errEl.textContent = (resp && resp.error && resp.error.description) || 'Payment failed. Please try again.';
          btn.disabled = false; renderCartSheet();
        });
        rzp.open();
      } catch (e) {
        errEl.textContent = e.message || 'Error'; btn.disabled = false; renderCartSheet();
      }
    }
    function openTrackModal(){ document.getElementById('trackModal').style.display = 'flex'; }
    function closeTrackModal(){ document.getElementById('trackModal').style.display = 'none'; }
    async function fetchTrackStatus(){
      const input = (document.getElementById('trackPhoneInput').value || '').trim();
      const box = document.getElementById('trackResult');
      if (!input){ box.textContent = 'Enter your WhatsApp number or Order #.'; return; }
      box.textContent = 'Checking order status...';
      try {
        const isOrderNo = /^(avw|ord)-/i.test(input);
        const q = isOrderNo ? ('order_number=' + encodeURIComponent(input.toUpperCase())) : ('phone=' + encodeURIComponent(input));
        const res = await fetch('/api/abhayavastra/order/track?' + q);
        const d = await res.json();
        if (d.ok) {
          box.innerHTML = '<div style="background:#100d0a;border:1px solid #352c1e;border-radius:12px;padding:12px;">' +
            '<div><b>Order #:</b> ' + escapeJsHtml(d.order_number || '-') + '</div>' +
            '<div style="margin-top:4px;"><b>Status:</b> <span style="color:#4ade80;">' + escapeJsHtml(d.status || 'Processing') + '</span></div>' +
            '<div style="margin-top:4px;"><b>Total:</b> ₹' + escapeJsHtml(fmt(d.total ?? 0)) + '</div>' +
            (d.shiprocket_awb_code ? '<div style="margin-top:4px;"><b>AWB:</b> ' + escapeJsHtml(d.shiprocket_awb_code) + '</div>' : '') +
            (d.tracking_url ? '<div style="margin-top:8px;"><a href="' + escapeJsHtml(d.tracking_url) + '" style="color:#d4af37;font-weight:700;">Track Shipment →</a></div>' : '') +
            '</div>';
        } else {
          box.textContent = d.message || d.error || 'No orders found.';
        }
      } catch {
        box.textContent = 'Unable to fetch order status right now.';
      }
    }
    renderCats(); renderMenu();
  </script>
</body>
</html>`;
    return res.status(200).type('html').send(html);
  } catch (error) {
    console.error('[AbhayaShop] render error:', error);
    return res.status(500).send('Unable to load store right now.');
  }
}

export async function checkAbhayaCoupon(req, res) {
  try {
    const code = String(req.body?.code || '').trim();
    const amount = Number(req.body?.amount) || 0;
    if (!code) {
      return res.status(400).json({ success: false, message: 'Coupon code is required.' });
    }
    const response = await fetch(`${abhayaCatalogService.getApiBase()}/coupon/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code, amount }),
      signal: AbortSignal.timeout(6500)
    });
    const data = await response.json().catch(() => ({ success: false, message: 'Coupon check failed.' }));
    return res.status(response.status).json(data);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Unable to verify coupon.' });
  }
}

export async function trackAbhayaOrder(req, res) {
  try {
    const phone = String(req.query.phone || '').trim();
    const orderNumber = String(req.query.order_number || '').trim().toUpperCase();
    if (!phone && !orderNumber) {
      return res.status(400).json({ ok: false, error: 'Phone number or order number is required.' });
    }

    if (abhayaCatalogService.getBridgeSecret()) {
      try {
        const qp = orderNumber
          ? `order_number=${encodeURIComponent(orderNumber)}`
          : `phone=${encodeURIComponent(phone)}`;
        const response = await fetch(
          `${abhayaCatalogService.getApiBase()}/whatsapp/orders/status?${qp}`,
          {
            method: 'GET',
            headers: abhayaCatalogService.getBridgeHeaders(),
            signal: AbortSignal.timeout(6500)
          }
        );
        const data = await response.json().catch(() => ({}));
        if (response.ok && data?.ok) {
          return res.json({
            ...data,
            ok: true,
            tracking_url: resolveTrackingHref(data.tracking_url, data.order_number)
          });
        }
      } catch (err) {
        console.warn('[AbhayaTrack] Remote status check failed:', err.message);
      }
    }

    const digits = normalizeStoredPhone(phone);
    const last10 = digits.length > 10 ? digits.slice(-10) : digits;
    const localQuery = orderNumber
      ? { status: 'paid', store_order_number: orderNumber }
      : last10
        ? { status: 'paid', customer_phone: new RegExp(`${last10}$`) }
        : null;

    const localPaid = localQuery
      ? await AbhayaVastraCheckoutSession.findOne(localQuery)
          .sort({ paid_at: -1, created_at: -1 })
          .lean()
      : null;

    if (localPaid) {
      return res.json({
        ok: true,
        order_number: localPaid.store_order_number || localPaid.token.slice(0, 10).toUpperCase(),
        status: 'Paid & Confirmed',
        total: localPaid.total,
        tracking_url: resolveTrackingHref(localPaid.store_tracking_url, localPaid.store_order_number)
      });
    }

    return res.json({
      ok: false,
      message: orderNumber ? `No order found for ${orderNumber}.` : 'No orders found for this number.'
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message || 'Unable to check order status.' });
  }
}

export async function serveAbhayaCatalogMedia(req, res) {
  try {
    const fileName = String(req.params.file || '').trim();
    const found = abhayaCatalogService.getLocalCachedImagePath(fileName);
    if (!found) {
      return res.status(404).send('Not found');
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).type(found.contentType).sendFile(found.absPath);
  } catch (error) {
    console.error('[AbhayaMedia] serve error:', error);
    return res.status(500).send('Unable to serve media.');
  }
}

export async function createAbhayaShopSession(req, res) {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const customerName = String(req.body?.customer_name || '').trim();
    const customerPhone = String(req.body?.customer_phone || '').trim();
    const customerEmail = String(req.body?.customer_email || '').trim();
    const address = String(req.body?.address || '').trim();
    const city = String(req.body?.city || '').trim();
    const state = String(req.body?.state || '').trim();
    const zip = String(req.body?.zip || '').trim();
    const couponCode = String(req.body?.coupon_code || '').trim();
    const discountNum = Math.max(0, Number(req.body?.discount) || 0);

    if (!rawItems.length || !customerName || !customerPhone || !address || !city || !zip) {
      return res.status(400).json({
        ok: false,
        error: 'Name, phone, address, city, pincode, and at least one item are required.'
      });
    }

    const snapshot = await abhayaCatalogService.getCatalogSnapshot(true);
    const verifiedItems = [];
    for (const raw of rawItems) {
      const resolved = await abhayaCatalogService.resolveSelectedItem(snapshot, raw?.id);
      if (!resolved.item_is_valid) continue;
      verifiedItems.push({
        product_id: resolved.selected_item_id,
        name: resolved.selected_item,
        price: Number(resolved.item_price) || 0,
        quantity: Math.max(1, parseInt(String(raw?.quantity || '1'), 10) || 1),
        color: String(raw?.color || resolved.colors?.[0]?.color || ''),
        size: String(raw?.size || resolved.sizes?.[0] || 'Free'),
        is_combo: Boolean(raw?.is_combo ?? resolved.is_combo),
        combo_type: String(resolved.combo_type || ''),
        male_size: String(raw?.male_size || ''),
        female_size: String(raw?.female_size || ''),
        image_url: resolved.item_image_url || ''
      });
    }

    if (!verifiedItems.length) {
      return res.status(400).json({ ok: false, error: 'Selected items are currently unavailable.' });
    }

    const cartState = abhayaCatalogService.formatCartSummary(verifiedItems, snapshot, discountNum);
    if (snapshot.min_order_value > 0 && cartState.subtotal < snapshot.min_order_value) {
      return res.status(400).json({
        ok: false,
        error: `Minimum order value is ₹${formatInr(snapshot.min_order_value)}.`
      });
    }

    let userId = String(req.body?.user_id || '').trim();
    let whatsappPhoneId = String(req.body?.whatsapp_phone_id || '').trim();
    if (!userId || !whatsappPhoneId) {
      const fallbackPhone = await WhatsappPhoneNumber.findOne({
        phone_number_id: ABHAYA_TARGET_PHONE_NUMBER_ID,
        deleted_at: null
      }).lean();
      if (fallbackPhone) {
        userId = userId || String(fallbackPhone.user_id);
        whatsappPhoneId = whatsappPhoneId || String(fallbackPhone._id);
      }
    }

    const token = crypto.randomBytes(16).toString('hex');
    const session = await AbhayaVastraCheckoutSession.create({
      token,
      user_id: userId,
      whatsapp_phone_id: whatsappPhoneId || undefined,
      customer_phone: customerPhone,
      customer_name: customerName,
      customer_email: customerEmail,
      address,
      city,
      state,
      zip,
      items: cartState.cart_items,
      subtotal: cartState.subtotal,
      discount: cartState.discount,
      shipping_charge: cartState.shipping_charge,
      total: cartState.total_number,
      coupon_code: couponCode,
      status: 'pending_payment'
    });

    const prepared = await prepareRazorpayCheckoutParams(
      session || {
        token,
        user_id: userId,
        customer_phone: customerPhone,
        customer_name: customerName,
        customer_email: customerEmail,
        items: cartState.cart_items,
        total: cartState.total_number
      },
      snapshot
    );
    if (!prepared.ok) {
      return res.status(prepared.status).json({ ok: false, error: prepared.error });
    }

    return res.json({
      ...prepared.payload,
      token
    });
  } catch (error) {
    console.error('[AbhayaShop] create-session error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to create checkout session.' });
  }
}
