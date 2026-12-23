import axios from 'axios';
import crypto from 'crypto';
import QRCode from 'qrcode';
import {
  JathreConfig,
  WhatsappPhoneNumber,
  WhatsappWaba,
  CustomField
} from '../models/index.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';

const DEFAULT_JATHRE_PHONE_NUMBER_ID = process.env.JATHRE_PHONE_NUMBER_ID || '772106959316644';
const DEFAULT_JATHRE_PHONE_SUFFIX = String(process.env.JATHRE_PHONE_NUMBER || '917411001943').replace(/\D/g, '').slice(-10);

class JathreConfigService {
  async ensureConfig(userId) {
    let config = await JathreConfig.findOne({ user_id: userId });
    if (!config) {
      try {
        config = await JathreConfig.create({ user_id: userId });
      } catch (createErr) {
        if (createErr?.code === 11000) {
          config = await JathreConfig.findOne({ user_id: userId });
        } else {
          throw createErr;
        }
      }
    }

    if (!config.whatsapp_phone_number_id) {
      try {
        const candidatePhones = await WhatsappPhoneNumber.find({ user_id: userId, deleted_at: null }).lean();
        const matched = candidatePhones.find((p) => {
          const digits = normalizeStoredPhone(p.display_phone_number);
          return (
            String(p.phone_number_id || '').trim() === DEFAULT_JATHRE_PHONE_NUMBER_ID ||
            (DEFAULT_JATHRE_PHONE_SUFFIX && digits.endsWith(DEFAULT_JATHRE_PHONE_SUFFIX))
          );
        });
        if (matched) {
          config.whatsapp_phone_number_id = matched._id;
          config.configured_whatsapp_number = matched.display_phone_number || `+${process.env.JATHRE_PHONE_NUMBER || '917411001943'}`;
          await config.save();
        }
      } catch {
        // ignore if no phone doc yet
      }
    }
    // Also ensure Contact CustomField `language` exists for WhatyPie CRM integration
    await CustomField.findOneAndUpdate(
      { name: 'language', created_by: userId },
      {
        $setOnInsert: {
          name: 'language',
          label: 'Preferred Language',
          type: 'select',
          options: ['Kannada', 'English'],
          description: 'Jathre Sahayaka visitor preferred language',
          is_active: true,
          created_by: userId
        }
      },
      { upsert: true }
    ).catch(() => {});

    return config;
  }

  async checkWhatsAppHealth(userId, { probeGraph = true } = {}) {
    const config = await this.ensureConfig(userId);
    let phoneDoc = null;

    if (config.whatsapp_phone_number_id) {
      phoneDoc = await WhatsappPhoneNumber.findOne({
        _id: config.whatsapp_phone_number_id,
        deleted_at: null
      }).populate('waba_id').lean();
    }

    if (!phoneDoc) {
      config.last_health_check_at = new Date();
      config.last_health_status = 'unconfigured';
      config.last_health_message = 'WhatsApp phone number is not bound yet. Connect WABA and select a phone number to activate.';
      config.connection_tested = false;
      await config.save();
      return {
        status: 'unconfigured',
        connected: false,
        canGenerateQr: false,
        message: config.last_health_message,
        phoneNumber: null,
        webhookSubscribed: false
      };
    }

    const waba = phoneDoc.waba_id;
    const displayNum = phoneDoc.display_phone_number || config.configured_whatsapp_number || '';
    const hasToken = Boolean(waba?.access_token);
    const isActive = Boolean(phoneDoc.is_active && waba?.is_active);
    const webhookSubscribed = waba?.webhook_subscription_status === 'subscribed';

    if (!isActive || !hasToken) {
      config.last_health_check_at = new Date();
      config.last_health_status = 'unavailable';
      config.last_health_message = 'WhatsApp WABA token or phone number is inactive/unavailable.';
      config.connection_tested = false;
      await config.save();
      return {
        status: 'unavailable',
        connected: false,
        canGenerateQr: false,
        message: config.last_health_message,
        phoneNumber: displayNum,
        webhookSubscribed
      };
    }

    let graphOk = true;
    let graphDetail = 'WABA credentials present';

    if (probeGraph && phoneDoc.phone_number_id && waba.access_token) {
      try {
        const res = await axios.get(
          `https://graph.facebook.com/v22.0/${phoneDoc.phone_number_id}?fields=id,display_phone_number,verified_name,quality_rating`,
          {
            headers: { Authorization: `Bearer ${waba.access_token}` },
            timeout: 5000
          }
        );
        graphOk = Boolean(res.data?.id);
        graphDetail = res.data?.verified_name
          ? `Connected as ${res.data.verified_name} (${res.data.display_phone_number || displayNum})`
          : 'Graph API phone verification succeeded';
      } catch (err) {
        graphOk = false;
        graphDetail = err.response?.data?.error?.message || err.message || 'Graph API unreachable';
      }
    }

    const status = graphOk ? (webhookSubscribed ? 'healthy' : 'degraded') : 'unavailable';
    config.last_health_check_at = new Date();
    config.last_health_status = status;
    config.last_health_message = graphDetail;
    config.connection_tested = graphOk;
    if (displayNum && !config.configured_whatsapp_number) {
      config.configured_whatsapp_number = displayNum;
    }
    await config.save();

    return {
      status,
      connected: graphOk,
      canGenerateQr: Boolean(graphOk && displayNum),
      message: graphDetail,
      phoneNumber: displayNum,
      phoneNumberId: phoneDoc.phone_number_id,
      webhookSubscribed,
      wabaProvider: waba?.provider || 'business_api'
    };
  }

  async generateVisitorQrPayload(userId) {
    const config = await this.ensureConfig(userId);
    let rawNumber = config.configured_whatsapp_number || '';

    if (config.whatsapp_phone_number_id) {
      const phoneDoc = await WhatsappPhoneNumber.findById(config.whatsapp_phone_number_id).lean();
      if (phoneDoc?.display_phone_number) {
        rawNumber = phoneDoc.display_phone_number;
      }
    }

    const digits = normalizeStoredPhone(rawNumber);
    if (!digits || !config.connection_tested) {
      return {
        ready: false,
        reason: !digits
          ? 'WhatsApp phone number is not configured yet.'
          : 'WhatsApp connection must be tested and verified before generating public QR codes.',
        waUrl: null,
        qrDataUrl: null,
        config
      };
    }

    const waDigits = digits.startsWith('91') || digits.length > 10 ? digits : `91${digits}`;
    const waUrl = `https://wa.me/${waDigits}?text=HELP`;
    const qrDataUrl = await QRCode.toDataURL(waUrl, {
      width: 480,
      margin: 2,
      color: {
        dark: '#14532d',
        light: '#ffffff'
      }
    });

    const portalBase = this.resolvePublicPortalBaseUrl(config);
    const portalUrl = portalBase ? `${portalBase}/jathre` : '';

    return {
      ready: true,
      waUrl,
      portalUrl,
      displayNumber: `+${waDigits}`,
      qrDataUrl,
      config
    };
  }

  resolvePublicPortalBaseUrl(config = null) {
    const candidates = [
      config?.public_web_url,
      process.env.JATHRE_PUBLIC_URL,
      process.env.FRONTEND_URL,
      process.env.NEXTAUTH_URL,
      process.env.APP_URL
    ]
      .map((u) => String(u || '').trim().replace(/\/+$/, ''))
      .filter(Boolean);

    if (candidates.length === 0) return '';
    const nonLocal = candidates.find((u) => !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(u));
    return (nonLocal || candidates[0]).replace(/\/api$/i, '').replace(/\/+$/, '');
  }

  signVisitorPhone(phone) {
    const digits = normalizeStoredPhone(phone);
    if (!digits) return '';
    const secret = process.env.JWT_SECRET || process.env.ENCRYPTION_KEY || 'jathre-public-secret';
    return crypto.createHmac('sha256', secret).update(digits).digest('hex').slice(0, 16);
  }

  verifyVisitorPhoneSignature(phone, sig) {
    const digits = normalizeStoredPhone(phone);
    if (!digits || !sig) return false;
    const expected = this.signVisitorPhone(digits);
    const a = Buffer.from(String(expected));
    const b = Buffer.from(String(sig).trim());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  buildPublicPortalUrl({ phone = '', lang = 'en', config = null } = {}) {
    const base = this.resolvePublicPortalBaseUrl(config);
    if (!base) return '';
    const params = new URLSearchParams();
    params.set('lang', lang === 'kn' ? 'kn' : 'en');
    const digits = normalizeStoredPhone(phone);
    if (digits) {
      params.set('p', digits);
      const sig = this.signVisitorPhone(digits);
      if (sig) params.set('sig', sig);
    }
    return `${base}/jathre?${params.toString()}`;
  }
}

const jathreConfigService = new JathreConfigService();
export default jathreConfigService;
