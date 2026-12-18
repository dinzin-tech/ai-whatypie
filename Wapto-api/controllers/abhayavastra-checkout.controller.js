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
const scheduledVerifyTokens = new Set();

function normalizeRecipientPhone(rawPhone) {
  let digits = normalizeStoredPhone(rawPhone);
  if (!digits) return '';
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    digits = `91${digits}`;
  }
  return digits;
}

async function resolveAbhayaPhoneDoc(session) {
  try {
    if (session?.whatsapp_phone_id) {
      const byId = await WhatsappPhoneNumber.findById(session.whatsapp_phone_id)
        .populate('waba_id')
        .lean();
      if (byId) return byId;
    }
    return await WhatsappPhoneNumber.findOne({
      phone_number_id: ABHAYA_TARGET_PHONE_NUMBER_ID,
      deleted_at: null
    })
      .populate('waba_id')
      .lean();
  } catch {
    return null;
  }
}

async function sendAbhayaWhatsAppReceipt(session, orderNumber, trackingUrl) {
  if (!session) return { sent: false, error: 'Missing checkout session' };
  if (session.whatsapp_receipt_sent) {
    return { sent: true, already_sent: true };
  }

  const recipientNumber = normalizeRecipientPhone(session.customer_phone);
  if (!recipientNumber) {
    return { sent: false, error: 'Missing customer phone number' };
  }

  const phoneDoc = await resolveAbhayaPhoneDoc(session);
  const userId = String(session.user_id || phoneDoc?.user_id || '').trim();
  const whatsappPhoneNumberId = phoneDoc?._id
    ? String(phoneDoc._id)
    : session.whatsapp_phone_id
      ? String(session.whatsapp_phone_id)
      : '';

  if (!userId || !whatsappPhoneNumberId) {
    console.warn('[AbhayaCheckout] Cannot send WhatsApp confirmation: missing userId or whatsappPhoneNumberId', {
      token: session.token,
      userId,
      whatsappPhoneNumberId
    });
    return { sent: false, error: 'Missing WhatsApp phone configuration' };
  }

  const { cart_summary } = abhayaCatalogService.formatCartSummary(session.items);
  const receiptText =
    `✅ *Payment Successful & Order Confirmed!*\n\n` +
    `*Order #:* ${orderNumber}\n` +
    `*Paid Amount:* ₹${formatInr(session.total)}\n` +
    `*Deliver To:* ${session.customer_name}, ${session.address}, ${session.city} - ${session.zip}\n\n` +
    `*Items Ordered:*\n${cart_summary}\n\n` +
    `*Track Order:* ${trackingUrl}\n` +
    `Thank you for shopping with *Abhaya Vastra*! 🛍️`;

  try {
    const sendResult = await unifiedWhatsAppService.sendMessage(userId, {
      providerType: 'business_api',
      recipientNumber,
      whatsappPhoneNumberId,
      ...(phoneDoc ? { whatsappPhoneNumber: phoneDoc } : {}),
      messageText: receiptText,
      messageType: 'text'
    });

    if (sendResult && sendResult.success === false) {
      console.warn('[AbhayaCheckout] WhatsApp confirmation send returned failure:', sendResult.error || sendResult);
      return { sent: false, error: sendResult.error || 'WhatsApp send failed' };
    }

    session.whatsapp_receipt_sent = true;
    session.whatsapp_receipt_sent_at = new Date();
    if (typeof session.save === 'function') {
      await session.save();
    }
    return { sent: true, messageId: sendResult?.messageId || null };
  } catch (err) {
    console.error('[AbhayaCheckout] Failed to send WhatsApp confirmation:', err.message);
    return { sent: false, error: err.message };
  }
}

async function verifySessionPaymentFromServer(session) {
  if (!session?.razorpay_order_id) {
    return { paid: false };
  }

  try {
    const rzpConfig = await getRazorpayConfigForSession(session, null);
    if (rzpConfig.keyId && rzpConfig.keySecret) {
      const rz = new Razorpay({ key_id: rzpConfig.keyId, key_secret: rzpConfig.keySecret });
      const paymentsResp = await rz.orders.fetchPayments(session.razorpay_order_id);
      const payments = Array.isArray(paymentsResp?.items) ? paymentsResp.items : [];
      const captured = payments.find((p) => String(p?.status || '').toLowerCase() === 'captured');
      if (captured?.id) {
        return {
          paid: true,
          paymentId: String(captured.id),
          razorpayOrderId: String(session.razorpay_order_id),
          verifiedByServer: true
        };
      }
      const authorized = payments.find((p) => String(p?.status || '').toLowerCase() === 'authorized');
      if (authorized?.id) {
        try {
          await rz.payments.capture(authorized.id, authorized.amount, authorized.currency || 'INR');
        } catch (capErr) {
          console.warn('[AbhayaCheckout] Razorpay capture check warning:', capErr.message);
        }
        return {
          paid: true,
          paymentId: String(authorized.id),
          razorpayOrderId: String(session.razorpay_order_id),
          verifiedByServer: true
        };
      }
    }
  } catch (err) {
    console.warn('[AbhayaCheckout] Direct Razorpay verify warning:', err.message);
  }

  if (abhayaCatalogService.getBridgeSecret()) {
    try {
      const verifyRes = await fetch(`${abhayaCatalogService.getApiBase()}/whatsapp/razorpay/verify-order`, {
        method: 'POST',
        headers: abhayaCatalogService.getBridgeHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ razorpay_order_id: session.razorpay_order_id }),
        signal: AbortSignal.timeout(15000)
      });
      const vData = await verifyRes.json().catch(() => ({}));
      const pid = String(vData?.razorpay_payment_id || vData?.payment_id || '').trim();
      if (verifyRes.ok && vData?.paid && pid) {
        return {
          paid: true,
          paymentId: pid,
          razorpayOrderId: String(vData?.razorpay_order_id || session.razorpay_order_id),
          verifiedByServer: true
        };
      }
    } catch (err) {
      console.warn('[AbhayaCheckout] Bridge verify-order warning:', err.message);
    }
  }

  return { paid: false };
}

async function finalizeAbhayaPaidSession(
  session,
  { paymentId = '', razorpayOrderId = '', razorpaySignature = '', verifiedByServer = false } = {}
) {
  const token = String(session?.token || '').trim();
  if (!session) {
    return { ok: false, status: 404, error: 'Checkout session not found or expired.' };
  }

  if (session.status === 'paid') {
    const existingTracking = resolveTrackingHref(session.store_tracking_url, session.store_order_number);
    if (!session.whatsapp_receipt_sent) {
      await sendAbhayaWhatsAppReceipt(session, session.store_order_number, existingTracking);
    }
    const whatsappUrl = await resolveWhatsAppChatUrl(session);
    return {
      ok: true,
      already_paid: true,
      order_number: session.store_order_number,
      tracking_url: existingTracking,
      whatsapp_url: whatsappUrl,
      whatsapp_receipt_sent: Boolean(session.whatsapp_receipt_sent)
    };
  }

  const cleanPaymentId = String(paymentId || '').trim();
  const cleanOrderId = String(razorpayOrderId || session.razorpay_order_id || '').trim();
  const cleanSignature = String(razorpaySignature || '').trim();

  if (!cleanPaymentId) {
    return {
      ok: false,
      status: 400,
      error: 'Payment verification failed: missing Razorpay payment ID. No order was created.'
    };
  }

  if (!verifiedByServer && session.razorpay_order_id && session.user_id) {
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
        .update(`${session.razorpay_order_id}|${cleanPaymentId}`)
        .digest('hex');
      const sigBuf = Buffer.from(cleanSignature);
      const expBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return {
          ok: false,
          status: 400,
          error: 'Invalid Razorpay signature. Order was not submitted.'
        };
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
      razorpay_payment_id: cleanPaymentId,
      razorpay_order_id: cleanOrderId,
      razorpay_signature: cleanSignature
    };

    const storeRes = await fetch(`${abhayaCatalogService.getApiBase()}/whatsapp/checkout/submit-order`, {
      method: 'POST',
      headers: abhayaCatalogService.getBridgeHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(storePayload),
      signal: AbortSignal.timeout(45000)
    });

    storeData = await storeRes.json().catch(() => ({}));
    if (!storeRes.ok || !storeData?.ok) {
      return {
        ok: false,
        status: storeRes.status === 400 ? 400 : 502,
        error:
          storeData?.error ||
          'Store order confirmation failed after payment. Please contact Abhaya Vastra support with your Razorpay payment ID.'
      };
    }

    orderNumber = String(storeData.order_number || orderNumber);
    storeOrderId = String(storeData.order_id || '');
    trackingUrl = resolveTrackingHref(storeData.tracking_url, orderNumber);
  }

  session.status = 'paid';
  session.razorpay_payment_id = cleanPaymentId;
  session.razorpay_order_id = cleanOrderId;
  session.razorpay_signature = cleanSignature;
  session.store_order_id = storeOrderId;
  session.store_order_number = orderNumber;
  session.store_tracking_url = trackingUrl;
  session.store_response = storeData;
  session.paid_at = new Date();
  if (typeof session.save === 'function') {
    await session.save();
  }

  const waResult = await sendAbhayaWhatsAppReceipt(session, orderNumber, trackingUrl);
  const whatsappUrl = await resolveWhatsAppChatUrl(session);

  return {
    ok: true,
    order_number: orderNumber,
    tracking_url: trackingUrl,
    whatsapp_url: whatsappUrl,
    whatsapp_receipt_sent: Boolean(session.whatsapp_receipt_sent || waResult?.sent)
  };
}

function scheduleBackgroundPaymentVerification(token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken || scheduledVerifyTokens.has(cleanToken)) return;
  scheduledVerifyTokens.add(cleanToken);

  const delays = [20000, 45000, 90000];
  let idx = 0;

  const runCheck = async () => {
    try {
      const session = await AbhayaVastraCheckoutSession.findOne({ token: cleanToken });
      if (!session || session.status === 'paid' || session.status === 'failed' || session.status === 'expired') {
        scheduledVerifyTokens.delete(cleanToken);
        return;
      }

      if (!inFlightTokens.has(cleanToken) && session.razorpay_order_id) {
        const verified = await verifySessionPaymentFromServer(session);
        if (verified.paid) {
          inFlightTokens.add(cleanToken);
          try {
            const freshSession = await AbhayaVastraCheckoutSession.findOne({ token: cleanToken });
            if (freshSession && freshSession.status !== 'paid') {
              await finalizeAbhayaPaidSession(freshSession, verified);
            }
          } finally {
            inFlightTokens.delete(cleanToken);
          }
          scheduledVerifyTokens.delete(cleanToken);
          return;
        }
      }
    } catch (err) {
      console.warn('[AbhayaCheckout] Background verify warning:', err.message);
    }

    idx += 1;
    if (idx < delays.length) {
      const nextTimer = setTimeout(runCheck, delays[idx]);
      if (typeof nextTimer.unref === 'function') nextTimer.unref();
    } else {
      scheduledVerifyTokens.delete(cleanToken);
    }
  };

  const firstTimer = setTimeout(runCheck, delays[0]);
  if (typeof firstTimer.unref === 'function') firstTimer.unref();
}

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
    const wantsJson =
      String(req.query?.format || '').toLowerCase() === 'json' ||
      String(req.headers?.accept || '').includes('application/json');

    if (!token) {
      return wantsJson ? res.status(400).json({ ok: false, error: 'Invalid checkout link.' }) : res.status(400).send('Invalid checkout link.');
    }

    const session = await AbhayaVastraCheckoutSession.findOne({ token }).lean();
    if (!session) {
      if (wantsJson) {
        return res.status(404).json({ ok: false, error: 'Checkout link not found or expired.' });
      }
      return res
        .status(404)
        .send(
          '<!DOCTYPE html><html><body style="font-family:sans-serif;background:#F7F2EA;color:#2B1A1C;padding:32px;text-align:center;"><h2>Checkout link not found or expired</h2><p>Please reply <b>shop</b> on WhatsApp to start a fresh order.</p></body></html>'
        );
    }

    if (wantsJson) {
      const whatsappUrl = await resolveWhatsAppChatUrl(session);
      return res.json({
        ok: true,
        whatsapp_url: whatsappUrl,
        session: {
          token: session.token,
          status: session.status,
          customer_name: session.customer_name,
          customer_phone: session.customer_phone,
          customer_email: session.customer_email || '',
          address: session.address,
          city: session.city,
          state: session.state || '',
          zip: session.zip,
          items: Array.isArray(session.items) ? session.items : [],
          subtotal: Number(session.subtotal) || 0,
          discount: Number(session.discount) || 0,
          shipping_charge: Number(session.shipping_charge) || 0,
          total: Number(session.total) || 0,
          coupon_code: session.coupon_code || '',
          store_order_number: session.store_order_number || '',
          store_tracking_url: resolveTrackingHref(session.store_tracking_url, session.store_order_number)
        }
      });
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
          ? `<img src="${escapeHtml(mediaSrc)}" alt="${escapeHtml(item.name)}" style="width:56px;height:68px;object-fit:cover;border-radius:8px;border:1px solid #E3D9C8;flex-shrink:0;" />`
          : `<div style="width:56px;height:68px;border-radius:8px;background:#F3EEE6;border:1px solid #E3D9C8;display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0;">🛍️</div>`;
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #E3D9C8;">
            <div style="display:flex;align-items:center;gap:12px;min-width:0;">
              ${imgHtml}
              <div style="min-width:0;">
                <div style="font-weight:600;color:#2B1A1C;font-size:15px;">${escapeHtml(item.name)}</div>
                ${attrs ? `<div style="font-size:12px;color:#4A111A;font-weight:600;margin-top:2px;">${escapeHtml(attrs)}</div>` : ''}
                <div style="font-size:13px;color:#6C5A55;">₹${escapeHtml(formatInr(item.price))} × ${escapeHtml(item.quantity)}</div>
              </div>
            </div>
            <div style="font-weight:700;color:#4A111A;white-space:nowrap;">₹${escapeHtml(formatInr(lineTotal))}</div>
          </div>`;
      })
      .join('');

    const isPaid = session.status === 'paid';
    const trackingHref = resolveTrackingHref(session.store_tracking_url, session.store_order_number);
    const whatsappHref = isPaid ? await resolveWhatsAppChatUrl(session) : '';
    const autoReturnWa = isPaid && String(req.query?.paid || '') === '1';
    const totalCount = items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0);

    const actionArea = isPaid
      ? `<div style="background:#EEF7F1;border:1px solid #B7DFC5;border-radius:10px;padding:16px;text-align:center;margin-top:20px;">
          <div style="font-size:18px;font-weight:700;color:#166534;">Payment Completed &amp; Order Confirmed</div>
          <div style="margin-top:6px;color:#14532D;font-size:14px;">Order #: <b>${escapeHtml(session.store_order_number || 'Confirmed')}</b></div>
          ${autoReturnWa ? '<div id="waRedirectNote" style="margin-top:8px;color:#15803D;font-size:13px;">Returning to WhatsApp chat automatically...</div>' : ''}
          <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:14px;">
            <a href="${escapeHtml(whatsappHref)}" style="display:inline-block;background:#4A111A;color:#FFFDFB;font-weight:700;padding:12px 18px;border-radius:6px;text-decoration:none;font-size:14px;">💬 Return to WhatsApp</a>
            <a href="${escapeHtml(trackingHref)}" style="display:inline-block;background:#C19A5B;color:#FFFDFB;font-weight:700;padding:12px 18px;border-radius:6px;text-decoration:none;font-size:14px;">Track Order</a>
          </div>
        </div>`
      : `<button id="payBtn" onclick="startCheckout()" style="width:100%;margin-top:20px;background:#4A111A;color:#FFFDFB;border:none;border-radius:6px;padding:15px 18px;font-size:15px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;cursor:pointer;">
          Pay ₹${escapeHtml(formatInr(session.total))} Securely
        </button>
        <div id="statusMsg" style="margin-top:12px;text-align:center;font-size:13px;color:#6C5A55;">Your order is confirmed &amp; dispatched only after payment succeeds.</div>`;

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#4A111A" />
  <title>Checkout — Abhaya Vastra</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" crossorigin>
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=DM+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
</head>
<body style="margin:0;background:#F7F2EA;color:#2B1A1C;font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:14px;">
  <div style="max-width:480px;margin:0 auto;background:#FFFDFB;border:1px solid #E3D9C8;border-radius:14px;padding:18px;box-shadow:0 8px 28px rgba(43,26,28,0.06);">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #E3D9C8;padding-bottom:14px;">
      <div>
        <div style="font-family:'Cormorant Garamond',Georgia,serif;font-size:22px;font-weight:700;color:#4A111A;letter-spacing:0.12em;">ABHAYA VASTRA</div>
        <div style="font-size:12px;color:#6C5A55;">Rooted in Heritage • Bag Checkout</div>
      </div>
      <span style="background:#F3EEE6;border:1px solid #D1C3AC;color:#4A111A;font-size:11px;font-weight:700;padding:5px 10px;border-radius:999px;text-transform:uppercase;letter-spacing:0.06em;">PREPAID</span>
    </div>

    <div style="margin-top:14px;background:#F3EEE6;border:1px solid #E3D9C8;border-radius:10px;padding:12px;font-size:13px;color:#2B1A1C;line-height:1.55;">
      <div><b>Customer:</b> ${escapeHtml(session.customer_name)} (${escapeHtml(session.customer_phone)})</div>
      ${session.customer_email ? `<div><b>Email:</b> ${escapeHtml(session.customer_email)}</div>` : ''}
      <div><b>Deliver To:</b> ${escapeHtml(session.address)}, ${escapeHtml(session.city)}${session.state ? `, ${escapeHtml(session.state)}` : ''} - ${escapeHtml(session.zip)}</div>
    </div>

    <div style="margin-top:16px;">
      <div style="font-size:14px;font-weight:700;color:#2B1A1C;margin-bottom:4px;">Your Bag (${escapeHtml(totalCount)})</div>
      ${itemsHtml || '<div style="padding:12px 0;color:#6C5A55;">No items found.</div>'}
    </div>

    <div style="margin-top:14px;font-size:13px;color:#6C5A55;line-height:1.7;">
      <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>₹${escapeHtml(formatInr(session.subtotal))}</span></div>
      ${Number(session.discount) > 0 ? `<div style="display:flex;justify-content:space-between;color:#166534;"><span>Discount${session.coupon_code ? ` (${escapeHtml(session.coupon_code)})` : ''}</span><span>-₹${escapeHtml(formatInr(session.discount))}</span></div>` : ''}
      ${Number(session.shipping_charge) > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Shipping</span><span>₹${escapeHtml(formatInr(session.shipping_charge))}</span></div>` : ''}
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding-top:12px;border-top:1px dashed #D1C3AC;">
      <div style="font-size:16px;font-weight:700;color:#2B1A1C;">Total Payable</div>
      <div style="font-size:22px;font-weight:800;color:#4A111A;">₹${escapeHtml(formatInr(session.total))}</div>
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
      status.style.color = '#6C5A55';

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
          theme: { color: '#4A111A' },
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
    scheduleBackgroundPaymentVerification(token);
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
    const result = await finalizeAbhayaPaidSession(session, {
      paymentId: req.body?.razorpay_payment_id,
      razorpayOrderId: req.body?.razorpay_order_id,
      razorpaySignature: req.body?.razorpay_signature,
      verifiedByServer: false
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({ ok: false, error: result.error });
    }
    return res.json(result);
  } catch (error) {
    console.error('[AbhayaCheckout] complete error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to complete order.' });
  } finally {
    inFlightTokens.delete(token);
  }
}

export async function getAbhayaCheckoutStatus(req, res) {
  const token = String(req.params.token || '').trim();
  if (!token) {
    return res.status(400).json({ ok: false, error: 'Checkout token is required.' });
  }

  try {
    let session = await AbhayaVastraCheckoutSession.findOne({ token });
    if (!session) {
      return res.status(404).json({ ok: false, error: 'Checkout session not found or expired.' });
    }

    if (session.status === 'paid') {
      const trackingUrl = resolveTrackingHref(session.store_tracking_url, session.store_order_number);
      if (!session.whatsapp_receipt_sent && !inFlightTokens.has(token)) {
        await sendAbhayaWhatsAppReceipt(session, session.store_order_number, trackingUrl);
      }
      const whatsappUrl = await resolveWhatsAppChatUrl(session);
      return res.json({
        ok: true,
        status: 'paid',
        order_number: session.store_order_number,
        tracking_url: trackingUrl,
        whatsapp_url: whatsappUrl,
        whatsapp_receipt_sent: Boolean(session.whatsapp_receipt_sent)
      });
    }

    if (session.status === 'pending_payment' && session.razorpay_order_id && !inFlightTokens.has(token)) {
      const verified = await verifySessionPaymentFromServer(session);
      if (verified.paid) {
        inFlightTokens.add(token);
        try {
          session = await AbhayaVastraCheckoutSession.findOne({ token });
          if (session) {
            const finalized = await finalizeAbhayaPaidSession(session, verified);
            if (finalized.ok) {
              return res.json({
                ok: true,
                status: 'paid',
                recovered: true,
                order_number: finalized.order_number,
                tracking_url: finalized.tracking_url,
                whatsapp_url: finalized.whatsapp_url,
                whatsapp_receipt_sent: Boolean(finalized.whatsapp_receipt_sent)
              });
            }
          }
        } finally {
          inFlightTokens.delete(token);
        }
      }
    }

    const whatsappUrl = await resolveWhatsAppChatUrl(session);
    return res.json({
      ok: true,
      status: session.status || 'pending_payment',
      whatsapp_url: whatsappUrl
    });
  } catch (error) {
    console.error('[AbhayaCheckout] status check error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to check checkout status.' });
  }
}

export async function razorpayCallbackRedirect(req, res) {
  const token = String(req.params.token || '').trim();
  const storeUrl = abhayaCatalogService.getStoreUrl();
  const fallbackRedirect = token ? `${storeUrl}/wa-checkout/${encodeURIComponent(token)}` : `${storeUrl}/wa-shop`;

  if (!token) {
    return res.redirect(302, fallbackRedirect);
  }

  try {
    const session = await AbhayaVastraCheckoutSession.findOne({ token });
    if (session && session.status !== 'paid' && !inFlightTokens.has(token)) {
      const pid = String(req.body?.razorpay_payment_id || req.query?.razorpay_payment_id || '').trim();
      const oid = String(req.body?.razorpay_order_id || req.query?.razorpay_order_id || session.razorpay_order_id || '').trim();
      const sig = String(req.body?.razorpay_signature || req.query?.razorpay_signature || '').trim();

      let verification = null;
      if (pid) {
        verification = { paymentId: pid, razorpayOrderId: oid, razorpaySignature: sig, verifiedByServer: false };
      } else {
        const serverCheck = await verifySessionPaymentFromServer(session);
        if (serverCheck.paid) verification = serverCheck;
      }

      if (verification) {
        inFlightTokens.add(token);
        try {
          const fresh = await AbhayaVastraCheckoutSession.findOne({ token });
          if (fresh) {
            await finalizeAbhayaPaidSession(fresh, verification);
          }
        } finally {
          inFlightTokens.delete(token);
        }
      }
    }
  } catch (err) {
    console.warn('[AbhayaCheckout] callback redirect warning:', err.message);
  }

  return res.redirect(302, fallbackRedirect);
}

export async function getAbhayaSessionInfo(req, res) {
  try {
    const code = String(req.params.code || '').trim();
    if (!code) {
      return res.status(400).json({ ok: false, error: 'Session code is required.' });
    }
    const botSession = await AbhayaVastraBotSession.findOne({ short_code: code }).lean();
    if (!botSession) {
      return res.status(404).json({ ok: false, error: 'Session not found.' });
    }
    const whatsappUrl = await resolveWhatsAppChatUrl(botSession);
    return res.json({
      ok: true,
      short_code: code,
      user_id: String(botSession.user_id || ''),
      whatsapp_phone_id: String(botSession.whatsapp_phone_id || ''),
      customer_phone: String(botSession.customer_phone || ''),
      customer_name: String(botSession.customer_name || ''),
      customer_email: botSession.customer_email === '__skipped__' ? '' : String(botSession.customer_email || ''),
      address: String(botSession.customer_address || ''),
      city: String(botSession.customer_city || ''),
      state: String(botSession.customer_state || ''),
      zip: String(botSession.customer_zip || ''),
      whatsapp_url: whatsappUrl
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message || 'Unable to fetch session info.' });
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
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover" />
  <meta name="theme-color" content="#4A111A" />
  <title>Abhaya Vastra | Rooted in Heritage. Made for Today.</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" crossorigin>
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,500&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600;9..40,700&display=swap" rel="stylesheet">
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    :root{
      --av-ivory:#F7F2EA;
      --av-sand:#F3EEE6;
      --av-white:#FFFDFB;
      --av-burgundy:#4A111A;
      --av-burgundy-dark:#380B12;
      --av-ink:#2B1A1C;
      --av-muted:#6C5A55;
      --av-gold:#C19A5B;
      --av-gold-hover:#AE8748;
      --av-border:#E3D9C8;
      --av-border-strong:#D1C3AC;
    }
    *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
    html,body{margin:0;padding:0;max-width:100vw;overflow-x:hidden;background:var(--av-ivory);color:var(--av-ink);font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased;}
    body{padding-bottom:calc(96px + env(safe-area-inset-bottom));}
    .ribbon{background:var(--av-burgundy);color:var(--av-ivory);text-align:center;font-size:11px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase;padding:7px 12px;}
    .topbar{position:sticky;top:0;z-index:30;background:rgba(255,253,251,.95);backdrop-filter:blur(10px);border-bottom:1px solid var(--av-border);}
    .topbar-in{max-width:960px;margin:0 auto;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:8px;}
    .brand-title{font-family:'Cormorant Garamond',Georgia,serif;font-size:21px;font-weight:700;color:var(--av-burgundy);letter-spacing:0.12em;line-height:1.1;}
    .brand-sub{font-size:11px;color:var(--av-muted);margin-top:2px;}
    .wrap{max-width:960px;margin:0 auto;padding:12px 12px 16px;}
    .hero{position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--av-border);margin-bottom:12px;min-height:175px;background:var(--av-burgundy-dark);}
    .hero-img{width:100%;height:190px;object-fit:cover;display:block;filter:brightness(.76);}
    @media(min-width:640px){.hero-img{height:240px;}}
    .hero-overlay{position:absolute;inset:0;background:linear-gradient(180deg,rgba(43,26,28,.12) 0%,rgba(56,11,18,.86) 100%);display:flex;flex-direction:column;justify-content:flex-end;padding:16px;}
    .hero-tag{display:inline-block;align-self:flex-start;background:rgba(193,154,91,.24);border:1px solid var(--av-gold);color:#F7F2EA;font-size:10px;font-weight:700;letter-spacing:0.12em;padding:3px 9px;border-radius:999px;margin-bottom:6px;text-transform:uppercase;}
    .hero-title{font-family:'Cormorant Garamond',Georgia,serif;font-size:24px;font-weight:600;color:#FFFDFB;line-height:1.15;}
    .hero-sub{font-size:12px;color:#F3EEE6;margin-top:4px;line-height:1.35;}
    .controls{display:flex;gap:8px;align-items:stretch;}
    .controls input{flex:1;min-width:0;margin-top:0;}
    .controls select{width:132px;flex-shrink:0;margin-top:0;}
    .cats{display:flex;gap:8px;overflow-x:auto;padding:12px 0 6px;scrollbar-width:none;-webkit-overflow-scrolling:touch;}
    .cats::-webkit-scrollbar{display:none;}
    .cat{background:var(--av-white);border:1px solid var(--av-border-strong);color:var(--av-ink);padding:8px 14px;border-radius:999px;font-size:12.5px;font-weight:600;white-space:nowrap;cursor:pointer;flex-shrink:0;}
    .cat.active{background:var(--av-burgundy);color:var(--av-white);border-color:var(--av-burgundy);}
    .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px;}
    @media(min-width:680px){.grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;}}
    .pcard{background:var(--av-white);border:1px solid var(--av-border);border-radius:10px;overflow:hidden;display:flex;flex-direction:column;min-width:0;box-shadow:0 2px 10px rgba(43,26,28,.04);}
    .pimg-wrap{position:relative;aspect-ratio:4/5;background:var(--av-sand);cursor:pointer;overflow:hidden;}
    .pimg{width:100%;height:100%;object-fit:cover;display:block;}
    .pbadge{position:absolute;top:6px;left:6px;background:rgba(74,17,26,.9);color:var(--av-ivory);font-size:10px;font-weight:700;padding:3px 7px;border-radius:999px;letter-spacing:.03em;}
    .pdisc{position:absolute;top:6px;right:6px;background:var(--av-gold);color:#FFFDFB;font-size:10px;font-weight:800;padding:3px 7px;border-radius:999px;}
    .pbody{padding:10px;display:flex;flex-direction:column;flex:1;justify-content:space-between;gap:8px;min-width:0;}
    .pcat{font-size:10.5px;color:var(--av-muted);text-transform:uppercase;letter-spacing:.06em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pname{font-family:'Cormorant Garamond',Georgia,serif;font-weight:600;font-size:16px;line-height:1.22;color:var(--av-ink);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer;margin-top:2px;}
    .pmeta{font-size:11px;color:var(--av-muted);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pfoot{display:flex;flex-direction:column;gap:7px;margin-top:2px;}
    .pprice-row{display:flex;align-items:baseline;flex-wrap:wrap;gap:5px;}
    .pprice{font-weight:700;color:var(--av-burgundy);font-size:15px;}
    .pmrp{text-decoration:line-through;color:var(--av-muted);font-size:11.5px;font-weight:400;}
    .btn{background:var(--av-burgundy);color:var(--av-white);border:1px solid var(--av-burgundy);border-radius:6px;padding:10px 12px;font-weight:700;cursor:pointer;font-size:12.5px;letter-spacing:.05em;text-transform:uppercase;text-align:center;}
    .btn-card{width:100%;padding:9px 10px;font-size:11.5px;}
    .btn-gold{background:var(--av-gold);border-color:var(--av-gold);color:#FFFDFB;}
    .btn:disabled{opacity:.6;cursor:not-allowed;}
    .btn-ghost{background:var(--av-sand);color:var(--av-burgundy);border:1px solid var(--av-border-strong);border-radius:999px;padding:6px 11px;font-size:12px;font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}
    .pill-wrap{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;}
    .pill{display:inline-flex;align-items:center;justify-content:center;min-width:46px;min-height:38px;padding:7px 14px;border-radius:6px;border:1px solid var(--av-border-strong);background:var(--av-ivory);color:var(--av-ink);font-size:13px;font-weight:600;cursor:pointer;}
    .pill.active{background:var(--av-burgundy);color:var(--av-white);border-color:var(--av-burgundy);}
    .qtybar{display:inline-flex;align-items:center;gap:8px;background:var(--av-sand);border:1px solid var(--av-border-strong);border-radius:6px;padding:4px 8px;}
    .qbtn{background:none;border:none;color:var(--av-burgundy);font-size:18px;font-weight:700;cursor:pointer;padding:2px 8px;}
    .bar{position:fixed;bottom:0;left:0;right:0;background:rgba(255,253,251,.98);backdrop-filter:blur(8px);border-top:1px solid var(--av-border-strong);padding:10px 14px calc(10px + env(safe-area-inset-bottom));display:flex;justify-content:center;z-index:25;box-shadow:0 -4px 18px rgba(43,26,28,.08);}
    .bar-in{max-width:960px;width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px;}
    .modal{position:fixed;inset:0;background:rgba(43,26,28,.55);backdrop-filter:blur(2px);display:none;align-items:flex-end;justify-content:center;z-index:50;}
    .sheet{background:var(--av-white);border-top:2px solid var(--av-gold);border-radius:18px 18px 0 0;width:100%;max-width:640px;max-height:92vh;overflow-y:auto;padding:18px 16px calc(20px + env(safe-area-inset-bottom));-webkit-overflow-scrolling:touch;}
    .sheet-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding-bottom:10px;border-bottom:1px solid var(--av-border);}
    .upsell{display:flex;justify-content:space-between;align-items:center;gap:10px;background:var(--av-sand);border:1px dashed var(--av-gold);border-radius:10px;padding:10px 12px;margin-top:12px;}
    input,select{width:100%;background:var(--av-ivory);border:1px solid var(--av-border-strong);color:var(--av-ink);border-radius:8px;padding:10px 12px;font-size:16px;font-family:inherit;margin-top:5px;outline:none;}
    input:focus,select:focus{border-color:var(--av-burgundy);background:var(--av-white);}
    .grid2{display:grid;grid-template-columns:1fr;gap:10px;}
    @media(min-width:440px){.grid2{grid-template-columns:1fr 1fr;}}
    .gmain{width:100%;max-height:240px;object-fit:contain;border-radius:10px;background:var(--av-sand);margin-top:12px;display:block;}
    .gstrip{display:flex;gap:8px;overflow-x:auto;margin-top:8px;padding-bottom:4px;}
    .gthumb{width:54px;height:68px;border-radius:6px;object-fit:cover;border:2px solid var(--av-border);cursor:pointer;flex-shrink:0;}
    .gthumb.active{border-color:var(--av-burgundy);}
    .lbl{display:block;font-size:12px;font-weight:600;color:var(--av-muted);text-transform:uppercase;letter-spacing:.05em;}
  </style>
</head>
<body>
  <div class="ribbon">✨ Abhaya Vastra • Up to 30% OFF Across Collections${bootstrapData.shipping_charge > 0 ? ' • Delivery ₹' + bootstrapData.shipping_charge : ''}</div>
  <div class="topbar">
    <div class="topbar-in">
      <div style="min-width:0;">
        <div class="brand-title">ABHAYA VASTRA</div>
        <div class="brand-sub">${itemsPayload.length} Curated Styles</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
        <button class="btn-ghost" onclick="openTrackModal()">📦 Track</button>
        <a class="btn-ghost" href="${escapeHtml(whatsappUrl)}">💬 Chat</a>
      </div>
    </div>
  </div>

  <div class="wrap">
    ${bannerHtml}
    <div class="controls">
      <input id="searchInput" placeholder="Search sarees, t-shirts, tops..." oninput="renderMenu()" />
      <select id="sortSelect" onchange="renderMenu()">
        <option value="featured">Featured</option>
        <option value="bestseller">Bestsellers</option>
        <option value="price_asc">Low to High</option>
        <option value="price_desc">High to Low</option>
      </select>
    </div>
    <div id="catBar" class="cats"></div>
    <div id="menuList" class="grid"></div>
  </div>

  <div id="cartBar" class="bar" style="display:none;">
    <div class="bar-in">
      <div>
        <div id="barCount" style="font-size:12px;color:var(--av-muted);font-weight:600;"></div>
        <div id="barTotal" style="font-size:19px;font-weight:800;color:var(--av-burgundy);"></div>
      </div>
      <button class="btn" style="padding:12px 18px;font-size:13px;" onclick="openCart()">View Bag &amp; Pay →</button>
    </div>
  </div>

  <div id="variantModal" class="modal" onclick="if(event.target===this)closeVariantModal()">
    <div class="sheet">
      <div class="sheet-head">
        <div style="min-width:0;">
          <div id="varTitle" style="font-family:'Cormorant Garamond',Georgia,serif;font-size:21px;font-weight:700;color:var(--av-ink);line-height:1.18;"></div>
          <div id="varMeta" style="font-size:14px;font-weight:700;color:var(--av-burgundy);margin-top:4px;"></div>
        </div>
        <button onclick="closeVariantModal()" aria-label="Close" style="background:var(--av-sand);border:1px solid var(--av-border);border-radius:999px;width:34px;height:34px;color:var(--av-ink);font-size:16px;cursor:pointer;flex-shrink:0;">✕</button>
      </div>
      <img id="varMainImg" class="gmain" alt="" style="display:none;" />
      <div id="varGallery" class="gstrip"></div>
      <div id="varDesc" style="font-size:13px;color:var(--av-muted);margin-top:10px;line-height:1.45;"></div>
      <div id="varColorWrap" style="margin-top:14px;"></div>
      <div id="varSizeWrap" style="margin-top:14px;"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;padding-top:12px;border-top:1px solid var(--av-border);">
        <span class="lbl" style="margin:0;">Quantity</span>
        <div class="qtybar">
          <button class="qbtn" onclick="changePickerQty(-1)">−</button>
          <span id="pickerQty" style="font-weight:700;min-width:22px;text-align:center;">1</span>
          <button class="qbtn" onclick="changePickerQty(1)">+</button>
        </div>
      </div>
      <button id="varAddBtn" class="btn" style="width:100%;margin-top:16px;padding:14px;font-size:14px;" onclick="confirmVariantAdd()">Add to Bag</button>
    </div>
  </div>

  <div id="cartModal" class="modal" onclick="if(event.target===this)closeCart()">
    <div class="sheet">
      <div class="sheet-head">
        <div style="font-family:'Cormorant Garamond',Georgia,serif;font-size:21px;font-weight:700;color:var(--av-burgundy);">🛍️ Your Shopping Bag</div>
        <button onclick="closeCart()" aria-label="Close" style="background:var(--av-sand);border:1px solid var(--av-border);border-radius:999px;width:34px;height:34px;color:var(--av-ink);font-size:16px;cursor:pointer;">✕</button>
      </div>
      <div id="cartItemsWrap" style="margin-top:10px;"></div>
      <div id="addonUpsellWrap"></div>

      <div style="display:flex;gap:8px;margin-top:12px;align-items:stretch;">
        <input id="couponInput" placeholder="Coupon code (optional)" style="margin-top:0;flex:1;min-width:0;" />
        <button class="btn-ghost" onclick="applyCoupon()" style="border-radius:8px;padding:0 16px;">Apply</button>
      </div>
      <div id="couponMsg" style="font-size:12px;margin-top:4px;"></div>

      <div style="margin-top:14px;">
        <label class="lbl">Full Name *</label>
        <input id="nameInput" placeholder="Enter your full name" />
      </div>
      <div class="grid2" style="margin-top:10px;">
        <div>
          <label class="lbl">WhatsApp Phone *</label>
          <input id="phoneInput" type="tel" placeholder="91XXXXXXXXXX" />
        </div>
        <div>
          <label class="lbl">Email (for invoice)</label>
          <input id="emailInput" type="email" placeholder="you@example.com" />
        </div>
      </div>
      <div style="margin-top:10px;">
        <label class="lbl">Delivery Address *</label>
        <input id="addressInput" placeholder="House/Flat No, Street, Area" />
      </div>
      <div class="grid2" style="margin-top:10px;">
        <div>
          <label class="lbl">City *</label>
          <input id="cityInput" placeholder="City" />
        </div>
        <div>
          <label class="lbl">Pincode *</label>
          <input id="zipInput" inputmode="numeric" placeholder="6-digit pincode" />
        </div>
      </div>
      <div style="margin-top:10px;">
        <label class="lbl">State</label>
        <input id="stateInput" placeholder="State (e.g. Karnataka)" />
      </div>

      <div id="totalsBreakdown" style="margin-top:14px;padding-top:10px;border-top:1px dashed var(--av-border-strong);font-size:13px;color:var(--av-muted);"></div>
      <div id="payErr" style="color:#B91C1C;font-size:13px;margin-top:8px;font-weight:600;"></div>
      <button id="sheetPayBtn" class="btn" style="width:100%;margin-top:12px;padding:15px;font-size:14px;" onclick="payNow()"></button>
    </div>
  </div>

  <div id="trackModal" class="modal" onclick="if(event.target===this)closeTrackModal()">
    <div class="sheet">
      <div class="sheet-head">
        <div style="font-family:'Cormorant Garamond',Georgia,serif;font-size:21px;font-weight:700;color:var(--av-burgundy);">📦 Track Your Order</div>
        <button onclick="closeTrackModal()" aria-label="Close" style="background:var(--av-sand);border:1px solid var(--av-border);border-radius:999px;width:34px;height:34px;color:var(--av-ink);font-size:16px;cursor:pointer;">✕</button>
      </div>
      <div style="margin-top:12px;">
        <label class="lbl">WhatsApp Phone or Order # (AVW-... / ORD-...)</label>
        <input id="trackPhoneInput" placeholder="91XXXXXXXXXX or AVW-XXXXXX" />
      </div>
      <button class="btn" style="width:100%;margin-top:12px;padding:13px;" onclick="fetchTrackStatus()">Check Order Status</button>
      <div id="trackResult" style="margin-top:14px;font-size:14px;color:var(--av-ink);"></div>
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
      const mainImg = document.getElementById('varMainImg');
      if (imgs.length) {
        mainImg.src = imgs[activePicker.imgIdx] || imgs[0];
        mainImg.style.display = 'block';
      } else {
        mainImg.style.display = 'none';
      }
      document.getElementById('varGallery').innerHTML = imgs.length > 1
        ? imgs.map((src, idx) =>
            '<img src="' + escapeJsHtml(src) + '" class="gthumb ' + (activePicker.imgIdx === idx ? 'active' : '') + '" onclick="activePicker.imgIdx=' + idx + ';renderVariantPicker()" />'
          ).join('')
        : '';
      document.getElementById('varDesc').textContent = it.description || '';
      const colors = it.colors && it.colors.length ? it.colors : [];
      document.getElementById('varColorWrap').innerHTML = colors.length
        ? '<span class="lbl">Select Color</span><div class="pill-wrap">' + colors.map(c =>
            '<button class="pill ' + (activePicker.color === c ? 'active' : '') + '" onclick="pickColor(\\'' + escapeJsHtml(c).replace(/'/g, '') + '\\')">' + escapeJsHtml(c) + '</button>'
          ).join('') + '</div>'
        : '';

      if (it.is_combo) {
        const ms = it.male_sizes && it.male_sizes.length ? it.male_sizes : ['S','M','L','XL','XXL'];
        const fs = it.female_sizes && it.female_sizes.length ? it.female_sizes : ['XS','S','M','L','XL'];
        document.getElementById('varSizeWrap').innerHTML =
          '<span class="lbl">Men\\'s Size</span><div class="pill-wrap">' + ms.map(s => '<button class="pill ' + (activePicker.mSize===s?'active':'') + '" onclick="activePicker.mSize=\\''+s+'\\';renderVariantPicker()">'+s+'</button>').join('') + '</div>' +
          '<span class="lbl" style="margin-top:12px;">Women\\'s Size</span><div class="pill-wrap">' + fs.map(s => '<button class="pill ' + (activePicker.fSize===s?'active':'') + '" onclick="activePicker.fSize=\\''+s+'\\';renderVariantPicker()">'+s+'</button>').join('') + '</div>';
      } else {
        const sizes = it.sizes && it.sizes.length ? it.sizes : ['Free'];
        document.getElementById('varSizeWrap').innerHTML =
          '<span class="lbl">Select Size</span><div class="pill-wrap">' + sizes.map(s =>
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
            (meta ? '<div class="pmeta">' + escapeJsHtml(meta) + '</div>' : '') + '</div>' +
            '<div class="pfoot">' +
              '<div class="pprice-row"><span class="pprice">₹' + fmt(it.price) + '</span>' + mrpHtml + '</div>' +
              '<button class="btn btn-card" onclick="openVariantPicker(\\'' + it.id + '\\', true)">' + btnLabel + '</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('') || '<div style="grid-column:1/-1;padding:32px;text-align:center;color:#6C5A55;">No matching styles found.</div>';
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
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid #E3D9C8;"><div style="min-width:0;flex:1;"><div style="font-weight:600;color:#2B1A1C;">' + escapeJsHtml(it.name) + '</div><div style="font-size:12px;color:#6C5A55;">' + escapeJsHtml([it.color, it.size].filter(Boolean).join(' • ')) + ' • ₹' + fmt(it.price) + ' × ' + it.quantity + '</div></div><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;"><div class="qtybar"><button class="qbtn" onclick="adjustLine(\\'' + escapeJsHtml(it.key) + '\\',-1)">−</button><span>' + it.quantity + '</span><button class="qbtn" onclick="adjustLine(\\'' + escapeJsHtml(it.key) + '\\',1)">+</button></div><b style="color:#4A111A;">₹' + fmt(it.price*it.quantity) + '</b></div></div>'
      ).join('');
      const addon = DATA.addon_item;
      const upsellWrap = document.getElementById('addonUpsellWrap');
      const hasAddon = addon && items.some(x => x.product_id === addon.id);
      if (addon && !hasAddon) {
        upsellWrap.innerHTML = '<div class="upsell"><div><div style="font-size:11px;color:#4A111A;font-weight:700;text-transform:uppercase;letter-spacing:.05em;">✨ Complete Your Look</div><div style="font-size:14px;font-weight:600;color:#2B1A1C;">' + escapeJsHtml(addon.name) + ' • ₹' + fmt(addon.price) + '</div></div><button class="btn btn-gold" onclick="openVariantPicker(\\'' + addon.id + '\\', true)">+ Add ₹' + fmt(addon.price) + '</button></div>';
      } else {
        upsellWrap.innerHTML = '';
      }
      const t = computeTotals();
      document.getElementById('totalsBreakdown').innerHTML =
        '<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>Subtotal</span><span>₹' + fmt(t.subtotal) + '</span></div>' +
        (t.discount > 0 ? '<div style="display:flex;justify-content:space-between;color:#166534;margin-bottom:4px;"><span>Coupon Discount</span><span>-₹' + fmt(t.discount) + '</span></div>' : '') +
        (t.ship > 0 ? '<div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span>Shipping</span><span>₹' + fmt(t.ship) + '</span></div>' : '') +
        '<div style="display:flex;justify-content:space-between;font-weight:800;color:#4A111A;font-size:17px;margin-top:6px;"><span>Total Payable</span><span>₹' + fmt(t.total) + '</span></div>';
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
          msg.style.color = '#166534';
          msg.textContent = 'Coupon applied: -₹' + fmt(appliedCoupon.discount);
          renderCartSheet();
        } else {
          appliedCoupon = null;
          msg.style.color = '#B91C1C';
          msg.textContent = d.message || 'Invalid coupon';
          renderCartSheet();
        }
      } catch {
        msg.style.color = '#B91C1C'; msg.textContent = 'Unable to check coupon right now.';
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
          theme: { color: '#4A111A' },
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
          box.innerHTML = '<div style="background:#F3EEE6;border:1px solid #D1C3AC;border-radius:10px;padding:12px;">' +
            '<div><b>Order #:</b> ' + escapeJsHtml(d.order_number || '-') + '</div>' +
            '<div style="margin-top:4px;"><b>Status:</b> <span style="color:#166534;font-weight:700;">' + escapeJsHtml(d.status || 'Processing') + '</span></div>' +
            '<div style="margin-top:4px;"><b>Total:</b> ₹' + escapeJsHtml(fmt(d.total ?? 0)) + '</div>' +
            (d.shiprocket_awb_code ? '<div style="margin-top:4px;"><b>AWB:</b> ' + escapeJsHtml(d.shiprocket_awb_code) + '</div>' : '') +
            (d.tracking_url ? '<div style="margin-top:8px;"><a href="' + escapeJsHtml(d.tracking_url) + '" style="color:#4A111A;font-weight:700;">Track Shipment →</a></div>' : '') +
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

    scheduleBackgroundPaymentVerification(token);

    return res.json({
      ...prepared.payload,
      token
    });
  } catch (error) {
    console.error('[AbhayaShop] create-session error:', error);
    return res.status(500).json({ ok: false, error: error.message || 'Failed to create checkout session.' });
  }
}
