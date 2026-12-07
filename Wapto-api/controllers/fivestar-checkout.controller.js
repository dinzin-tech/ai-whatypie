import crypto from 'crypto';
import Razorpay from 'razorpay';
import {
  FiveStarCheckoutSession,
  PaymentGatewayConfig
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
        const imgHtml =
          item.image_url && item.image_url.startsWith('/uploads/')
            ? `<img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.name)}" style="width:52px;height:52px;object-fit:cover;border-radius:8px;border:1px solid #3a3123;flex-shrink:0;" />`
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
    const totalCount = items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0);

    const actionArea = isPaid
      ? `<div style="background:#0f291e;border:1px solid #1f6f4a;border-radius:12px;padding:16px;text-align:center;margin-top:20px;">
          <div style="font-size:18px;font-weight:700;color:#4ade80;">Payment Completed &amp; Order Confirmed</div>
          <div style="margin-top:6px;color:#d1fae5;font-size:14px;">Order #: <b>${escapeHtml(session.pos_order_number || 'Confirmed')}</b></div>
          <a href="${escapeHtml(billHref)}" style="display:inline-block;margin-top:14px;background:#eab308;color:#111;font-weight:700;padding:12px 20px;border-radius:10px;text-decoration:none;">View Live Order / Bill</a>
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
              window.location.reload();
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
    if (snapshot?.store_open === false) {
      return res.status(409).json({
        ok: false,
        error: snapshot.message || 'Restaurant is currently closed and not accepting online orders.'
      });
    }
    if (snapshot?.payment_config?.razorpay_enabled === false) {
      return res.status(409).json({
        ok: false,
        error: 'Online payment is currently paused. Please try again shortly.'
      });
    }

    const { keyId, keySecret } = await getRazorpayConfigForSession(session, snapshot);
    if (!keyId) {
      return res.status(503).json({
        ok: false,
        error: 'Razorpay payment gateway is not configured.'
      });
    }

    const amountPaise = Math.round(Number(session.total) * 100);
    if (amountPaise <= 0) {
      return res.status(400).json({ ok: false, error: 'Invalid cart total amount.' });
    }

    let razorpayOrderId = session.razorpay_order_id || '';
    if (keySecret && !razorpayOrderId) {
      const rz = new Razorpay({ key_id: keyId, key_secret: keySecret });
      const rzOrder = await rz.orders.create({
        amount: amountPaise,
        currency: 'INR',
        receipt: `fs_${token.slice(0, 16)}`
      });
      razorpayOrderId = rzOrder.id;
      session.razorpay_order_id = razorpayOrderId;
      await session.save();
    }

    return res.json({
      ok: true,
      key_id: keyId,
      razorpay_order_id: razorpayOrderId || undefined,
      amount_paise: amountPaise,
      total: session.total,
      customer_name: session.customer_name,
      customer_phone: session.customer_phone,
      description: `Five Star Chicken (${session.items.length} item${session.items.length === 1 ? '' : 's'})`
    });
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

    return res.json({
      ok: true,
      order_number: orderNumber,
      bill_url: billUrl
    });
  } catch (error) {
    console.error('[FiveStarCheckout] complete error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to complete order.' });
  } finally {
    inFlightTokens.delete(token);
  }
}
