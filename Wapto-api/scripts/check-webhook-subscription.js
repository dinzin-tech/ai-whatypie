import 'dotenv/config';
import axios from 'axios';
import mongoose from 'mongoose';
import { connectDB, WhatsappPhoneNumber } from '../models/index.js';
import { parseCliArgs } from './seed-jathre-flow.js';

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const phoneNumberId = String(args['phone-number-id'] || process.env.JATHRE_PHONE_NUMBER_ID || '772106959316644').trim();
  const shouldFix = args.fix === true || args.fix === 'true';

  await connectDB();
  try {
    const phoneDoc = await WhatsappPhoneNumber.findOne({ phone_number_id: phoneNumberId, deleted_at: null })
      .populate('waba_id')
      .lean();

    if (!phoneDoc || !phoneDoc.waba_id) {
      throw new Error(`No active WhatsappPhoneNumber / WABA found for phone_number_id=${phoneNumberId}`);
    }

    const waba = phoneDoc.waba_id;
    const accessToken = waba.access_token;
    const wabaMetaId = waba.waba_id;
    const graphApiVersion = process.env.WHATSAPP_API_VERSION || 'v22.0';

    console.log('[check-webhook] Phone record:', {
      phone_number_id: phoneDoc.phone_number_id,
      display_phone_number: phoneDoc.display_phone_number,
      owner_user_id: String(phoneDoc.user_id),
      waba_meta_id: wabaMetaId,
      waba_workspace_id: waba.workspace_id ? String(waba.workspace_id) : null,
      webhook_subscription_status: waba.webhook_subscription_status || 'unknown',
      is_active: phoneDoc.is_active
    });

    const subRes = await axios.get(
      `https://graph.facebook.com/${graphApiVersion}/${wabaMetaId}/subscribed_apps`,
      { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 10000 }
    );
    const apps = subRes.data?.data || [];
    console.log('[check-webhook] Meta subscribed_apps:', JSON.stringify(apps));

    if (shouldFix || apps.length === 0) {
      console.log('[check-webhook] Subscribing WABA to app webhooks via Graph API...');
      const fixRes = await axios.post(
        `https://graph.facebook.com/${graphApiVersion}/${wabaMetaId}/subscribed_apps`,
        {},
        { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 10000 }
      );
      console.log('[check-webhook] subscribed_apps POST result:', JSON.stringify(fixRes.data));
    }

    const phoneStatusRes = await axios.get(
      `https://graph.facebook.com/${graphApiVersion}/${phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating,webhook_configuration,platform_type,status`,
      { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 10000 }
    );
    console.log('[check-webhook] Meta phone status:', JSON.stringify(phoneStatusRes.data));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('[check-webhook] Error:', err.response?.data || err.message);
  process.exit(1);
});
