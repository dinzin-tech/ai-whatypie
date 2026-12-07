import crypto from 'crypto';
import Razorpay from 'razorpay';
import {
  FiveStarBotSession,
  FiveStarCheckoutSession,
  PaymentGatewayConfig,
  WhatsappPhoneNumber
} from '../models/index.js';
import fivestarMenuService from '../services/fivestar-menu.service.js';
import unifiedWhatsAppService from '../services/whatsapp/unified-whatsapp.service.js';

const FIVESTAR_API_BASE = 'https://fivestarnelamangala.in/dashboard/api.php';
const FIVESTAR_PUBLIC_BASE = 'https://fivestarnelamangala.in';
const inFlightTokens = new Set();

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveBillHref(billUrl, orderNumber) {
  if (billUrl && /^https?:\/\//i.test(billUrl)) {
    return billUrl;
  }
  if (billUrl && String(billUrl).startsWith('/')) {
    return `${FIVESTAR_PUBLIC_BASE}${billUrl}`;
  }
  if (orderNumber) {
    return `${FIVESTAR_PUBLIC_BASE}/order?order_id=${encodeURIComponent(orderNumber)}`;
  }
  return `${FIVESTAR_PUBLIC_BASE}/order`;
}

async function resolveWhatsAppChatUrl(session) {
  let digits = '';
  try {
    const phoneId = session?.whatsapp_phone_id;
    const phoneDoc = phoneId
      ? await WhatsappPhoneNumber.findById(phoneId).select('display_phone_number').lean()
      : await WhatsappPhoneNumber.findOne({ phone_number_id: '1415694178296038', deleted_at: null })
          .select('display_phone_number')
          .lean();
    digits = String(phoneDoc?.display_phone_number || '').replace(/\D/g, '');
  } catch {
    digits = '';
  }
  if (!digits) digits = '919886426278';
  return `https://wa.me/${digits}`;
}

async function getRazorpayConfigForSession(session, snapshot) {
  const gw = await PaymentGatewayConfig.findOne({
    user_id: session.user_id,
    gateway: 'razorpay',
    is_active: true,
    deleted_at: null
  }).lean();

  if (gw?.credentials?.key_id && gw?.credentials?.key_secret) {
    return {
      keyId: String(gw.credentials.key_id).trim(),
      keySecret: String(gw.credentials.key_secret).trim()
    };
  }

  const posKeyId = snapshot?.payment_config?.razorpay_key_id;
  return {
    keyId: typeof posKeyId === 'string' && posKeyId.trim() ? posKeyId.trim() : '',
    keySecret: ''
  };
}

export async function renderFiveStarCheckoutPage(req, res) {
  try {
    const token = String(req.params.token || '').trim();
    if (!token) {
      return res.status(400).send('Invalid checkout link.');
    }

    const session = await FiveStarCheckoutSession.findOne({ token }).lean();
    if (!session) {
      return res
        .status(404)
        .send(
          '<!DOCTYPE html><html><body style="font-family:sans-serif;background:#111;color:#f5efe6;padding:32px;text-align:center;"><h2>Checkout link not found or expired</h2><p>Please reply <b>menu</b> on WhatsApp to start a fresh order.</p></body></html>'
        );
    }

    let storeOpen = true;
    let storeMessage = '';
    try {
      const snapshot = await fivestarMenuService.getMenuSnapshot();
      storeOpen = snapshot?.store_open !== false;
      storeMessage = snapshot?.message || '';
    } catch {
      storeOpen = true;
    }

    const items = Array.isArray(session.items) ? session.items : [];
    const itemsHtml = items
      .map((item) => {
        const lineTotal = (Number(item.price) || 0) * (Number(item.quantity) || 1);
        const mediaSrc = fivestarMenuService.toProxyMediaUrl(item.image_url);
        const imgHtml = mediaSrc
          ? `<img src="${escapeHtml(mediaSrc)}" alt="${escapeHtml(item.name)}" style="width:52px;height:52px;object-fit:cover;border-radius:8px;border:1px solid #3a3123;flex-shrink:0;" />`
          : `<div style="width:52px;height:52px;border-radius:8px;background:#241f18;border:1px solid #3a3123;display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0;">🍗</div>`;
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #2a241b;">
            <div style="display:flex;align-items:center;gap:12px;min-width:0;">
              ${imgHtml}
              <div style="min-width:0;">
                <div style="font-weight:600;color:#fff7e8;font-size:15px;">${escapeHtml(item.name)}</div>
                <div style="font-size:13px;color:#b8ab96;">₹${escapeHtml(item.price)} × ${escapeHtml(item.quantity)}</div>
              </div>
            </div>
            <div style="font-weight:700;color:#eab308;white-space:nowrap;">₹${escapeHtml(lineTotal)}</div>
          </div>`;
      })
      .join('');

    const isPaid = session.status === 'paid';
    const billHref = resolveBillHref(session.pos_bill_url, session.pos_order_number);
    const whatsappHref = isPaid ? await resolveWhatsAppChatUrl(session) : '';
    const autoReturnWa = isPaid && String(req.query?.paid || '') === '1';
    const totalCount = items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0);

    const actionArea = isPaid
      ? `<div style="background:#0f291e;border:1px solid #1f6f4a;border-radius:12px;padding:16px;text-align:center;margin-top:20px;">
          <div style="font-size:18px;font-weight:700;color:#4ade80;">Payment Completed &amp; Order Confirmed</div>
          <div style="margin-top:6px;color:#d1fae5;font-size:14px;">Order #: <b>${escapeHtml(session.pos_order_number || 'Confirmed')}</b></div>
          ${autoReturnWa ? '<div id="waRedirectNote" style="margin-top:8px;color:#a7f3d0;font-size:13px;">Returning to WhatsApp chat automatically...</div>' : ''}
          <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:14px;">
            <a href="${escapeHtml(whatsappHref)}" style="display:inline-block;background:#22c55e;color:#052e16;font-weight:800;padding:12px 18px;border-radius:10px;text-decoration:none;">💬 Return to WhatsApp</a>
            <a href="${escapeHtml(billHref)}" style="display:inline-block;background:#eab308;color:#111;font-weight:700;padding:12px 18px;border-radius:10px;text-decoration:none;">View Live Order / Bill</a>
          </div>
        </div>`
      : !storeOpen
        ? `<div style="background:#2d1515;border:1px solid #7f1d1d;border-radius:12px;padding:16px;text-align:center;margin-top:20px;color:#fecaca;">
            ${escapeHtml(storeMessage || 'Store is currently closed and not accepting online orders.')}
          </div>`
        : `<button id="payBtn" onclick="startCheckout()" style="width:100%;margin-top:20px;background:#eab308;color:#111;border:none;border-radius:12px;padding:15px 18px;font-size:16px;font-weight:800;cursor:pointer;">
            Pay ₹${escapeHtml(session.total)} Securely
          </button>
          <div id="statusMsg" style="margin-top:12px;text-align:center;font-size:13px;color:#b8ab96;">Your kitchen order is placed only after payment succeeds.</div>`;

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Checkout — Five Star Chicken Nelamangala</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
</head>
<body style="margin:0;background:#0e0d0b;color:#f5efe6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:16px;">
  <div style="max-width:480px;margin:0 auto;background:#171410;border:1px solid #2f281d;border-radius:16px;padding:20px;box-shadow:0 12px 30px rgba(0,0,0,0.4);">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #2a241b;padding-bottom:14px;">
      <div>
        <div style="font-size:18px;font-weight:800;color:#eab308;">🍗 Five Star Chicken</div>
        <div style="font-size:12px;color:#b8ab96;">Nelamangala Flagship • WhatsApp Cart Checkout</div>
      </div>
      <span style="background:#262015;border:1px solid #4a3d28;color:#facc15;font-size:12px;font-weight:700;padding:5px 10px;border-radius:999px;text-transform:uppercase;">${escapeHtml(session.order_type)}</span>
    </div>

    <div style="margin-top:14px;background:#120f0c;border:1px solid #252017;border-radius:10px;padding:12px;font-size:13px;color:#d6cbb8;line-height:1.5;">
      <div><b>Customer:</b> ${escapeHtml(session.customer_name)}</div>
      <div><b>Phone:</b> ${escapeHtml(session.customer_phone)}</div>
    </div>

    <div style="margin-top:16px;">
      <div style="font-size:14px;font-weight:700;color:#fff7e8;margin-bottom:4px;">Your Cart Items (${escapeHtml(totalCount)})</div>
      ${itemsHtml || '<div style="padding:12px 0;color:#999;">No items found.</div>'}
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;padding-top:12px;border-top:1px dashed #3a3123;">
      <div style="font-size:16px;font-weight:700;">Total Payable</div>
      <div style="font-size:22px;font-weight:800;color:#eab308;">₹${escapeHtml(session.total)}</div>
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
      status.textContent = 'Checking live kitchen & payment gateway...';
      status.style.color = '#b8ab96';

      try {
        const initRes = await fetch('/api/fivestar/checkout/' + encodeURIComponent(CHECKOUT_TOKEN) + '/init-payment', {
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
          name: 'Five Star Chicken Restaurant',
          description: initData.description || 'WhatsApp Order Payment',
          prefill: {
            name: initData.customer_name || '',
            contact: initData.customer_phone || ''
          },
          theme: { color: '#eab308' },
          modal: {
            ondismiss: function () {
              btn.disabled = false;
              btn.textContent = 'Pay ₹' + initData.total + ' Securely';
              status.textContent = 'Payment cancelled. No booking was placed.';
            }
          },
          handler: async function (response) {
            status.textContent = 'Payment received! Confirming your order with kitchen...';
            try {
              const completeRes = await fetch('/api/fivestar/checkout/' + encodeURIComponent(CHECKOUT_TOKEN) + '/complete', {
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
              window.location.href = '/api/fivestar/checkout/' + encodeURIComponent(CHECKOUT_TOKEN) + '?paid=1';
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
        btn.textContent = 'Pay ₹${escapeHtml(session.total)} Securely';
        status.style.color = '#f87171';
        status.textContent = err.message || 'Unable to start payment';
      }
    }
  </script>
</body>
</html>`;

    return res.status(200).type('html').send(html);
  } catch (error) {
    console.error('[FiveStarCheckout] render error:', error);
    return res.status(500).send('Unable to load checkout page.');
  }
}

async function prepareRazorpayCheckoutParams(session, snapshot) {
  if (snapshot?.store_open === false) {
    return {
      ok: false,
      status: 409,
      error: snapshot.message || 'Restaurant is currently closed and not accepting online orders.'
    };
  }
  if (snapshot?.payment_config?.razorpay_enabled === false) {
    return {
      ok: false,
      status: 409,
      error: 'Online payment is currently paused. Please try again shortly.'
    };
  }

  const { keyId, keySecret } = await getRazorpayConfigForSession(session, snapshot);
  if (!keyId) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay payment gateway is not configured.'
    };
  }

  const amountPaise = Math.round(Number(session.total) * 100);
  if (amountPaise <= 0) {
    return { ok: false, status: 400, error: 'Invalid cart total amount.' };
  }

  let razorpayOrderId = session.razorpay_order_id || '';
  if (keySecret && !razorpayOrderId) {
    const rz = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const rzOrder = await rz.orders.create({
      amount: amountPaise,
      currency: 'INR',
      receipt: `fs_${String(session.token || '').slice(0, 16)}`
    });
    razorpayOrderId = rzOrder.id;
    session.razorpay_order_id = razorpayOrderId;
    if (typeof session.save === 'function') {
      await session.save();
    }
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
      total: session.total,
      customer_name: session.customer_name,
      customer_phone: session.customer_phone,
      description: `Five Star Chicken (${itemsCount} item${itemsCount === 1 ? '' : 's'})`
    }
  };
}

export async function initFiveStarCheckoutPayment(req, res) {
  try {
    const token = String(req.params.token || '').trim();
    const session = await FiveStarCheckoutSession.findOne({ token });
    if (!session) {
      return res.status(404).json({ ok: false, error: 'Checkout session not found or expired.' });
    }
    if (session.status === 'paid') {
      return res.json({
        ok: true,
        already_paid: true,
        order_number: session.pos_order_number,
        bill_url: resolveBillHref(session.pos_bill_url, session.pos_order_number)
      });
    }

    const snapshot = await fivestarMenuService.getMenuSnapshot(true);
    const prepared = await prepareRazorpayCheckoutParams(session, snapshot);
    if (!prepared.ok) {
      return res.status(prepared.status).json({ ok: false, error: prepared.error });
    }
    return res.json(prepared.payload);
  } catch (error) {
    console.error('[FiveStarCheckout] init-payment error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to initialize payment.' });
  }
}

export async function completeFiveStarCheckoutPayment(req, res) {
  const token = String(req.params.token || '').trim();
  if (!token) {
    return res.status(400).json({ ok: false, error: 'Checkout token is required.' });
  }

  if (inFlightTokens.has(token)) {
    return res.status(409).json({ ok: false, error: 'Order submission already in progress.' });
  }

  inFlightTokens.add(token);
  try {
    const session = await FiveStarCheckoutSession.findOne({ token });
    if (!session) {
      return res.status(404).json({ ok: false, error: 'Checkout session not found or expired.' });
    }
    if (session.status === 'paid') {
      return res.json({
        ok: true,
        already_paid: true,
        order_number: session.pos_order_number,
        bill_url: resolveBillHref(session.pos_bill_url, session.pos_order_number)
      });
    }

    const paymentId = String(req.body?.razorpay_payment_id || '').trim();
    const razorpayOrderId = String(req.body?.razorpay_order_id || session.razorpay_order_id || '').trim();
    const razorpaySignature = String(req.body?.razorpay_signature || '').trim();

    if (!paymentId) {
      return res.status(400).json({
        ok: false,
        error: 'Payment verification failed: missing Razorpay payment ID. No booking was created.'
      });
    }

    if (session.razorpay_order_id) {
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

    const posPayload = {
      name: session.customer_name,
      customer_name: session.customer_name,
      phone: session.customer_phone,
      customer_phone: session.customer_phone,
      order_type: session.order_type || 'takeaway',
      table_number: '',
      delivery_address: '',
      special_instructions: 'Ordered via WhatsApp Automation (Online Paid)',
      notes: 'Ordered via WhatsApp Automation (Online Paid)',
      items: (session.items || []).map((item) => ({
        id: item.id,
        name: item.name,
        price: Number(item.price) || 0,
        quantity: Number(item.quantity) || 1,
        instructions: ''
      })),
      subtotal: Number(session.subtotal) || 0,
      tax_amount: 0,
      delivery_fee: 0,
      convenience_fee: 0,
      service_charge: 0,
      total: Number(session.total) || 0,
      payment_status: 'paid',
      payment_method: 'online',
      payment_id: paymentId,
      paid_amount: Number(session.total) || 0,
      razorpay_order_id: razorpayOrderId,
      razorpay_signature: razorpaySignature
    };

    const posRes = await fetch(`${FIVESTAR_API_BASE}?action=submit_order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(posPayload),
      signal: AbortSignal.timeout(15000)
    });

    const posData = await posRes.json().catch(() => ({}));
    if (!posRes.ok || !posData?.ok) {
      return res.status(502).json({
        ok: false,
        error: posData?.error || 'POS order submission failed after payment. Please show your Razorpay receipt at counter.'
      });
    }

    const orderNumber = String(posData.order_number || posData.token || posData.id || '');
    const billUrl = resolveBillHref(posData.bill_url, orderNumber);

    session.status = 'paid';
    session.razorpay_payment_id = paymentId;
    session.razorpay_order_id = razorpayOrderId;
    session.razorpay_signature = razorpaySignature;
    session.pos_order_number = orderNumber;
    session.pos_bill_url = billUrl;
    session.pos_response = posData;
    session.paid_at = new Date();
    await session.save();

    if (session.whatsapp_phone_id) {
      const { cart_summary } = fivestarMenuService.formatCartSummary(session.items);
      const receiptText =
        `✅ *Payment Successful & Order Confirmed!*\n\n` +
        `*Order #:* ${orderNumber || 'Confirmed'}\n` +
        `*Order Type:* ${session.order_type}\n` +
        `*Paid Amount:* ₹${session.total}\n\n` +
        `*Items Ordered:*\n${cart_summary}\n\n` +
        `*Track / Live Bill:* ${billUrl}\n` +
        `Thank you for ordering from *Five Star Chicken — Nelamangala*!`;

      unifiedWhatsAppService
        .sendMessage(session.user_id.toString(), {
          recipientNumber: session.customer_phone,
          whatsappPhoneNumberId: session.whatsapp_phone_id.toString(),
          messageText: receiptText,
          messageType: 'text'
        })
        .catch((err) => {
          console.warn('[FiveStarCheckout] Failed to send WhatsApp confirmation:', err.message);
        });
    }

    const whatsappUrl = await resolveWhatsAppChatUrl(session);
    return res.json({
      ok: true,
      order_number: orderNumber,
      bill_url: billUrl,
      whatsapp_url: whatsappUrl
    });
  } catch (error) {
    console.error('[FiveStarCheckout] complete error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to complete order.' });
  } finally {
    inFlightTokens.delete(token);
  }
}

export async function renderFiveStarOrderMenuByCode(req, res) {
  try {
    const code = String(req.params.code || '').trim();
    if (!code) {
      return renderFiveStarOrderMenuPage(req, res);
    }
    const botSession = await FiveStarBotSession.findOne({ short_code: code }).lean();
    if (botSession) {
      return renderFiveStarOrderMenuPage(req, res, {
        u: String(botSession.user_id || ''),
        p: String(botSession.whatsapp_phone_id || ''),
        c: String(botSession.customer_phone || '')
      });
    }
    return renderFiveStarOrderMenuPage(req, res);
  } catch (error) {
    console.error('[FiveStarOrder] short link error:', error);
    return res.status(500).send('Unable to load menu right now.');
  }
}

export async function renderFiveStarOrderMenuPage(req, res, overrides = {}) {
  try {
    const snapshot = await fivestarMenuService.getMenuSnapshot();
    const recsIds = new Set(fivestarMenuService.getRecommendedItems(snapshot, 8).map((i) => i.id));
    const userId = String(overrides.u ?? req.query?.u ?? '').trim();
    const phoneId = String(overrides.p ?? req.query?.p ?? '').trim();
    const customerPhone = String(overrides.c ?? req.query?.c ?? '').trim();

    const itemsPayload = await Promise.all(
      (snapshot.items || []).map(async (it) => {
        const imgUrl = await fivestarMenuService.resolveItemImageUrl(it);
        return {
          id: it.id,
          name: it.name,
          description: it.description || '',
          price: Number(it.price) || 0,
          category_id: it.category_id,
          category_name: it.category_name,
          isBestseller: recsIds.has(it.id),
          isVeg: Boolean(it.isVeg),
          image: fivestarMenuService.toProxyMediaUrl(imgUrl)
        };
      })
    );

    const addonPayload = await fivestarMenuService.pickAddonSuggestion(snapshot, '');
    const bootstrapData = {
      store_open: snapshot.store_open !== false,
      status_text: snapshot.status_text || 'Open Now',
      status_message: snapshot.message || '',
      user_id: userId,
      whatsapp_phone_id: phoneId,
      customer_phone: customerPhone,
      categories: snapshot.categories || [],
      items: itemsPayload,
      addon_item: addonPayload?.has_addon_suggestion
        ? {
            id: addonPayload.addon_id,
            name: addonPayload.addon_name,
            price: Number(addonPayload.addon_price) || 0,
            image: fivestarMenuService.toProxyMediaUrl(addonPayload.addon_image_url)
          }
        : null
    };

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Order Online — Five Star Chicken Nelamangala</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    body{margin:0;background:#0e0d0b;color:#f5efe6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding-bottom:92px;}
    .wrap{max-width:640px;margin:0 auto;padding:16px;}
    .cats{display:flex;gap:8px;overflow-x:auto;padding:10px 0;scrollbar-width:none;}
    .cat{background:#1b1711;border:1px solid #352d20;color:#e5dccb;padding:8px 14px;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer;}
    .cat.active{background:#eab308;color:#111;border-color:#eab308;}
    .card{display:flex;gap:12px;align-items:center;background:#171410;border:1px solid #2d261b;border-radius:14px;padding:12px;margin-bottom:10px;}
    .thumb{width:76px;height:76px;border-radius:10px;object-fit:cover;background:#241f18;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:26px;}
    .btn{background:#eab308;color:#111;border:none;border-radius:10px;padding:8px 14px;font-weight:800;cursor:pointer;}
    .btn-ghost{background:#211c14;color:#eab308;border:1px solid #4a3d28;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;}
    .qtybar{display:flex;align-items:center;gap:8px;background:#241f18;border:1px solid #4a3d28;border-radius:10px;padding:4px 8px;}
    .qbtn{background:none;border:none;color:#eab308;font-size:18px;font-weight:800;cursor:pointer;padding:0 6px;}
    .bar{position:fixed;bottom:0;left:0;right:0;background:#171410;border-top:1px solid #3a3123;padding:12px 16px;display:flex;justify-content:center;z-index:20;}
    .bar-in{max-width:640px;width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px;}
    .modal{position:fixed;inset:0;background:rgba(0,0,0,.78);display:none;align-items:flex-end;justify-content:center;z-index:50;}
    .sheet{background:#171410;border-top:1px solid #3a3123;border-radius:18px 18px 0 0;width:100%;max-width:640px;max-height:88vh;overflow-y:auto;padding:20px;box-sizing:border-box;}
    .upsell{display:flex;justify-content:space-between;align-items:center;gap:10px;background:#211b12;border:1px dashed #eab308;border-radius:12px;padding:10px 12px;margin-top:12px;}
    input,select{width:100%;box-sizing:border-box;background:#110e0b;border:1px solid #3a3123;color:#fff7e8;border-radius:10px;padding:10px 12px;font-size:14px;margin-top:6px;}
  </style>
</head>
<body>
  <div class="wrap">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
      <div>
        <div style="font-size:20px;font-weight:800;color:#eab308;">🍗 Five Star Chicken</div>
        <div style="font-size:12px;color:#b8ab96;">Nelamangala • Ready in ~12–15 mins • ${itemsPayload.length} Items</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <button class="btn-ghost" onclick="openTrackModal()">📦 Track Order</button>
        <span style="font-size:12px;font-weight:700;padding:5px 10px;border-radius:999px;background:${bootstrapData.store_open ? '#0f291e;color:#4ade80' : '#2d1515;color:#fecaca'};">${escapeHtml(bootstrapData.status_text)}</span>
      </div>
    </div>
    <input id="searchInput" placeholder="Search chicken, burgers, combos, coolers..." oninput="renderMenu()" style="margin-top:12px;" />
    <div id="catBar" class="cats"></div>
    <div id="menuList"></div>
  </div>

  <div id="cartBar" class="bar" style="display:none;">
    <div class="bar-in">
      <div>
        <div id="barCount" style="font-size:13px;color:#b8ab96;"></div>
        <div id="barTotal" style="font-size:18px;font-weight:800;color:#eab308;"></div>
      </div>
      <button class="btn" style="padding:12px 20px;font-size:15px;" onclick="openCart()">View Cart &amp; Pay →</button>
    </div>
  </div>

  <div id="cartModal" class="modal" onclick="if(event.target===this)closeCart()">
    <div class="sheet">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div style="font-size:18px;font-weight:800;color:#eab308;">🛒 Your Order Cart</div>
        <button onclick="closeCart()" style="background:none;border:none;color:#b8ab96;font-size:20px;cursor:pointer;">✕</button>
      </div>
      <div id="cartItemsWrap" style="margin-top:12px;"></div>
      <div id="addonUpsellWrap"></div>
      <div style="margin-top:14px;">
        <label style="font-size:12px;color:#b8ab96;">Order Type</label>
        <select id="orderTypeInput"><option value="takeaway">Takeaway</option><option value="dine-in">Dine-In</option></select>
      </div>
      <div style="margin-top:10px;">
        <label style="font-size:12px;color:#b8ab96;">Full Name</label>
        <input id="nameInput" placeholder="Enter your name" />
      </div>
      <div style="margin-top:10px;">
        <label style="font-size:12px;color:#b8ab96;">WhatsApp Phone</label>
        <input id="phoneInput" placeholder="10-digit or 91XXXXXXXXXX" />
      </div>
      <div id="payErr" style="color:#f87171;font-size:13px;margin-top:10px;"></div>
      <button id="sheetPayBtn" class="btn" style="width:100%;margin-top:14px;padding:14px;font-size:16px;" onclick="payNow()"></button>
    </div>
  </div>

  <div id="trackModal" class="modal" onclick="if(event.target===this)closeTrackModal()">
    <div class="sheet">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div style="font-size:18px;font-weight:800;color:#eab308;">📦 Live Order Status</div>
        <button onclick="closeTrackModal()" style="background:none;border:none;color:#b8ab96;font-size:20px;cursor:pointer;">✕</button>
      </div>
      <div style="margin-top:12px;">
        <label style="font-size:12px;color:#b8ab96;">WhatsApp Phone Number</label>
        <input id="trackPhoneInput" placeholder="91XXXXXXXXXX" />
      </div>
      <button class="btn" style="width:100%;margin-top:12px;padding:12px;" onclick="fetchTrackStatus()">Check Live Status</button>
      <div id="trackResult" style="margin-top:14px;font-size:14px;color:#e5dccb;"></div>
    </div>
  </div>

  <script>
    const DATA = ${JSON.stringify(bootstrapData)};
    let activeCat = 'all';
    const cart = new Map();
    document.getElementById('phoneInput').value = DATA.customer_phone || '';
    document.getElementById('trackPhoneInput').value = DATA.customer_phone || '';

    function renderCats() {
      const bar = document.getElementById('catBar');
      const pills = [
        { id: 'all', name: 'All (' + DATA.items.length + ')' },
        { id: 'recs', name: "⭐ Chef's Specials" },
        { id: 'under99', name: '🔥 Under ₹99' },
        ...DATA.categories
      ];
      bar.innerHTML = pills.map(c =>
        '<button class="cat ' + (activeCat === c.id ? 'active' : '') + '" onclick="setCat(\\'' + c.id.replace(/'/g, '') + '\\')">' + escapeJsHtml(c.name) + '</button>'
      ).join('');
    }
    function escapeJsHtml(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
    function setCat(id){ activeCat = id; renderCats(); renderMenu(); }
    function addQty(id, delta){
      const next = (cart.get(id) || 0) + delta;
      if (next <= 0) cart.delete(id); else cart.set(id, next);
      renderMenu(); updateBar(); if (document.getElementById('cartModal').style.display === 'flex') renderCartSheet();
    }
    function getCartArray(){
      const out = [];
      for (const [id, qty] of cart.entries()){
        const it = DATA.items.find(x => x.id === id);
        if (it) out.push({ ...it, quantity: qty });
      }
      return out;
    }
    function updateBar(){
      const items = getCartArray();
      const bar = document.getElementById('cartBar');
      if (!items.length){ bar.style.display = 'none'; return; }
      const count = items.reduce((a,b) => a + b.quantity, 0);
      const total = items.reduce((a,b) => a + b.price * b.quantity, 0);
      document.getElementById('barCount').textContent = count + ' item' + (count===1?'':'s') + ' added';
      document.getElementById('barTotal').textContent = '₹' + total;
      bar.style.display = 'flex';
    }
    function renderMenu(){
      const q = (document.getElementById('searchInput').value || '').trim().toLowerCase();
      const list = DATA.items.filter(it => {
        if (activeCat === 'recs' && !it.isBestseller) return false;
        if (activeCat === 'under99' && it.price > 99) return false;
        if (activeCat !== 'all' && activeCat !== 'recs' && activeCat !== 'under99' && it.category_id !== activeCat) return false;
        if (q && !it.name.toLowerCase().includes(q) && !(it.description||'').toLowerCase().includes(q)) return false;
        return true;
      });
      document.getElementById('menuList').innerHTML = list.map(it => {
        const qty = cart.get(it.id) || 0;
        const img = it.image ? '<img class="thumb" src="' + escapeJsHtml(it.image) + '" loading="lazy" />' : '<div class="thumb">🍗</div>';
        const ctrl = qty > 0
          ? '<div class="qtybar"><button class="qbtn" onclick="addQty(\\'' + it.id + '\\',-1)">−</button><span>' + qty + '</span><button class="qbtn" onclick="addQty(\\'' + it.id + '\\',1)">+</button></div>'
          : '<button class="btn" onclick="addQty(\\'' + it.id + '\\',1)">+ Add</button>';
        return '<div class="card">' + img + '<div style="flex:1;min-width:0;"><div style="font-weight:700;font-size:15px;">' + (it.isBestseller ? '⭐ ' : '') + escapeJsHtml(it.name) + '</div><div style="font-size:12px;color:#b8ab96;margin-top:2px;">' + escapeJsHtml(it.description || it.category_name) + '</div><div style="font-weight:800;color:#eab308;margin-top:6px;">₹' + it.price + '</div></div>' + ctrl + '</div>';
      }).join('') || '<div style="padding:24px;text-align:center;color:#999;">No matching dishes.</div>';
    }
    function openCart(){ renderCartSheet(); document.getElementById('cartModal').style.display = 'flex'; }
    function closeCart(){ document.getElementById('cartModal').style.display = 'none'; }
    function renderCartSheet(){
      const items = getCartArray();
      if (!items.length){ closeCart(); return; }
      const total = items.reduce((a,b) => a + b.price * b.quantity, 0);
      document.getElementById('cartItemsWrap').innerHTML = items.map(it =>
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #2a241b;"><div><div style="font-weight:600;">' + escapeJsHtml(it.name) + '</div><div style="font-size:12px;color:#b8ab96;">₹' + it.price + ' × ' + it.quantity + '</div></div><div style="display:flex;align-items:center;gap:10px;"><div class="qtybar"><button class="qbtn" onclick="addQty(\\'' + it.id + '\\',-1)">−</button><span>' + it.quantity + '</span><button class="qbtn" onclick="addQty(\\'' + it.id + '\\',1)">+</button></div><b>₹' + (it.price*it.quantity) + '</b></div></div>'
      ).join('');
      const addon = DATA.addon_item;
      const upsellWrap = document.getElementById('addonUpsellWrap');
      if (addon && !cart.has(addon.id)) {
        upsellWrap.innerHTML = '<div class="upsell"><div><div style="font-size:12px;color:#eab308;font-weight:700;">🍟 Complete Your Meal</div><div style="font-size:14px;font-weight:600;">' + escapeJsHtml(addon.name) + ' • ₹' + addon.price + '</div></div><button class="btn" onclick="addQty(\\'' + addon.id + '\\',1)">+ Add ₹' + addon.price + '</button></div>';
      } else {
        upsellWrap.innerHTML = '';
      }
      document.getElementById('sheetPayBtn').textContent = DATA.store_open ? ('Pay ₹' + total + ' with Razorpay') : 'Store Closed';
      document.getElementById('sheetPayBtn').disabled = !DATA.store_open;
    }
    async function payNow(){
      const errEl = document.getElementById('payErr');
      const btn = document.getElementById('sheetPayBtn');
      const name = (document.getElementById('nameInput').value || '').trim();
      const phone = (document.getElementById('phoneInput').value || '').trim();
      const order_type = document.getElementById('orderTypeInput').value;
      const items = getCartArray().map(it => ({ id: it.id, quantity: it.quantity }));
      if (!name || !phone || !items.length){ errEl.textContent = 'Please enter your name, phone, and at least 1 item.'; return; }
      errEl.textContent = ''; btn.disabled = true; btn.textContent = 'Opening Razorpay...';
      try {
        const res = await fetch('/api/fivestar/order/create-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: DATA.user_id, whatsapp_phone_id: DATA.whatsapp_phone_id, customer_name: name, customer_phone: phone, order_type, items })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not start checkout');

        if (typeof window.Razorpay !== 'function') {
          window.location.href = '/api/fivestar/checkout/' + encodeURIComponent(data.token);
          return;
        }

        const rzpOptions = {
          key: data.key_id,
          amount: data.amount_paise,
          currency: 'INR',
          name: 'Five Star Chicken Nelamangala',
          description: data.description,
          prefill: { name: data.customer_name, contact: data.customer_phone },
          theme: { color: '#eab308' },
          modal: {
            ondismiss: function () {
              btn.disabled = false;
              renderCartSheet();
            }
          },
          handler: async function (response) {
            btn.disabled = true;
            btn.textContent = 'Confirming order...';
            try {
              const completeRes = await fetch('/api/fivestar/checkout/' + encodeURIComponent(data.token) + '/complete', {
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
              window.location.href = '/api/fivestar/checkout/' + encodeURIComponent(data.token) + '?paid=1';
            } catch (err) {
              errEl.textContent = err.message || 'Order confirmation error';
              btn.disabled = false;
              renderCartSheet();
            }
          }
        };
        if (data.razorpay_order_id) rzpOptions.order_id = data.razorpay_order_id;
        const rzp = new window.Razorpay(rzpOptions);
        rzp.on('payment.failed', function (resp) {
          errEl.textContent = (resp && resp.error && resp.error.description) || 'Payment failed. Please try again.';
          btn.disabled = false;
          renderCartSheet();
        });
        rzp.open();
      } catch (e) {
        errEl.textContent = e.message || 'Error'; btn.disabled = false; renderCartSheet();
      }
    }
    function openTrackModal(){ document.getElementById('trackModal').style.display = 'flex'; }
    function closeTrackModal(){ document.getElementById('trackModal').style.display = 'none'; }
    async function fetchTrackStatus(){
      const phone = (document.getElementById('trackPhoneInput').value || '').trim();
      const box = document.getElementById('trackResult');
      if (!phone){ box.textContent = 'Enter your WhatsApp number.'; return; }
      box.textContent = 'Checking live kitchen status...';
      try {
        const res = await fetch('/api/fivestar/order/track?phone=' + encodeURIComponent(phone));
        const d = await res.json();
        if (d.ok) {
          box.innerHTML = '<div style="background:#110e0b;border:1px solid #352d20;border-radius:12px;padding:12px;">' +
            '<div><b>Order #:</b> ' + escapeJsHtml(d.order_number || '-') + '</div>' +
            '<div style="margin-top:4px;"><b>Status:</b> <span style="color:#4ade80;">' + escapeJsHtml(d.status || 'Active') + '</span></div>' +
            '<div style="margin-top:4px;"><b>Total:</b> ₹' + escapeJsHtml(d.total ?? '-') + '</div>' +
            (d.bill_url ? '<div style="margin-top:8px;"><a href="' + escapeJsHtml(d.bill_url) + '" style="color:#eab308;font-weight:700;">Open Live Bill →</a></div>' : '') +
            '</div>';
        } else {
          box.textContent = d.message || d.error || 'No active paid order found.';
        }
      } catch (e) {
        box.textContent = 'Unable to fetch order status right now.';
      }
    }
    renderCats(); renderMenu();
  </script>
</body>
</html>`;
    return res.status(200).type('html').send(html);
  } catch (error) {
    console.error('[FiveStarOrder] render error:', error);
    return res.status(500).send('Unable to load menu right now.');
  }
}

export async function trackFiveStarOrder(req, res) {
  try {
    const phone = String(req.query.phone || '').trim();
    if (!phone) {
      return res.status(400).json({ ok: false, error: 'Phone number is required.' });
    }
    const response = await fetch(
      `${FIVESTAR_API_BASE}?action=order_status&phone=${encodeURIComponent(phone)}`,
      { method: 'GET', signal: AbortSignal.timeout(6500) }
    );
    const data = await response.json().catch(() => ({}));
    if (response.ok && data?.ok) {
      return res.json({
        ...data,
        ok: true,
        bill_url: resolveBillHref(data.bill_url, data.order_number)
      });
    }
    return res.json({
      ok: false,
      message: data?.message || 'No active paid order found for this number.'
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message || 'Unable to check order status.' });
  }
}

export async function serveFiveStarMenuMedia(req, res) {
  try {
    const fileName = String(req.params.file || '').trim();
    let found = fivestarMenuService.getLocalCachedImagePath(fileName);

    if (!found && /^[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(fileName)) {
      const stem = fileName.replace(/\.(?:jpg|jpeg|png|webp)$/i, '');
      const snapshot = await fivestarMenuService.getMenuSnapshot().catch(() => null);
      const matched = (snapshot?.items || []).find(
        (it) => String(it.id || '').replace(/[^a-zA-Z0-9_-]/g, '_') === stem
      );
      if (matched) {
        await fivestarMenuService.resolveItemImageUrl(matched);
        found = fivestarMenuService.getLocalCachedImagePath(fileName);
      }
    }

    if (!found) {
      return res.status(404).send('Not found');
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).type(found.contentType).sendFile(found.absPath);
  } catch (error) {
    console.error('[FiveStarMedia] serve error:', error);
    return res.status(500).send('Unable to serve media.');
  }
}

export async function createFiveStarOrderSession(req, res) {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const customerName = String(req.body?.customer_name || '').trim();
    const customerPhone = String(req.body?.customer_phone || '').trim();
    const orderType = req.body?.order_type === 'dine-in' ? 'dine-in' : 'takeaway';

    if (!rawItems.length || !customerName || !customerPhone) {
      return res.status(400).json({ ok: false, error: 'Customer name, phone, and at least one item are required.' });
    }

    const snapshot = await fivestarMenuService.getMenuSnapshot(true);
    if (snapshot?.store_open === false) {
      return res.status(409).json({ ok: false, error: snapshot.message || 'Restaurant is currently closed.' });
    }

    const verifiedItems = [];
    for (const raw of rawItems) {
      const resolved = await fivestarMenuService.resolveSelectedItem(snapshot, raw?.id);
      if (!resolved.item_is_valid) continue;
      verifiedItems.push({
        id: resolved.selected_item_id,
        name: resolved.selected_item,
        price: Number(resolved.item_price) || 0,
        quantity: Math.max(1, parseInt(String(raw?.quantity || '1'), 10) || 1),
        image_url: resolved.item_image_url || ''
      });
    }

    if (!verifiedItems.length) {
      return res.status(400).json({ ok: false, error: 'Selected items are currently unavailable.' });
    }

    let userId = String(req.body?.user_id || '').trim();
    let whatsappPhoneId = String(req.body?.whatsapp_phone_id || '').trim();
    if (!userId || !whatsappPhoneId) {
      const fallbackPhone = await WhatsappPhoneNumber.findOne({ phone_number_id: '1415694178296038', deleted_at: null }).lean();
      if (fallbackPhone) {
        userId = userId || String(fallbackPhone.user_id);
        whatsappPhoneId = whatsappPhoneId || String(fallbackPhone._id);
      }
    }

    const cartState = fivestarMenuService.formatCartSummary(verifiedItems);
    const totalNum = Number(cartState.order_total) || 0;
    const token = crypto.randomBytes(16).toString('hex');

    const session = await FiveStarCheckoutSession.create({
      token,
      user_id: userId,
      whatsapp_phone_id: whatsappPhoneId || undefined,
      customer_phone: customerPhone,
      customer_name: customerName,
      order_type: orderType,
      items: cartState.cart_items,
      subtotal: totalNum,
      total: totalNum,
      status: 'pending_payment'
    });

    const prepared = await prepareRazorpayCheckoutParams(
      session || {
        token,
        user_id: userId,
        customer_phone: customerPhone,
        customer_name: customerName,
        items: cartState.cart_items,
        total: totalNum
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
    console.error('[FiveStarOrder] create-session error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to create checkout session.' });
  }
}
