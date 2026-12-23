import fs from 'fs';
import path from 'path';
import {
  JathreConfig,
  JathreIncident,
  JathreLocation,
  Setting,
  WhatsappPhoneNumber
} from '../models/index.js';
import jathreConfigService from '../services/jathre-config.service.js';
import jathreTicketService from '../services/jathre-ticket.service.js';
import unifiedWhatsAppService from '../services/whatsapp/unified-whatsapp.service.js';
import { JATHRE_CATEGORIES } from '../models/jathre-incident.model.js';
import { JATHRE_LOCATION_CATEGORIES } from '../models/jathre-location.model.js';
import { MISSING_PERSON_MANDATORY_NOTICE, MISSING_PERSON_NOTICE_KN } from '../services/jathre-i18n.service.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';
import AWSStorage from '../utils/aws-storage.js';
import { getExtension, ensureDir } from '../utils/whatsapp-message-handler.js';

const DEFAULT_PHONE_ID = process.env.JATHRE_PHONE_NUMBER_ID || '772106959316644';
const DEFAULT_PHONE_SUFFIX = String(process.env.JATHRE_PHONE_NUMBER || '917411001943').replace(/\D/g, '').slice(-10);

async function resolvePublicContext() {
  const phones = await WhatsappPhoneNumber.find({ deleted_at: null })
    .sort({ is_active: -1, updatedAt: -1 })
    .populate('waba_id', 'provider connection_status is_active')
    .lean();

  const jathrePhone =
    phones.find((p) => String(p.phone_number_id || '') === DEFAULT_PHONE_ID) ||
    phones.find((p) => DEFAULT_PHONE_SUFFIX && normalizeStoredPhone(p.display_phone_number).endsWith(DEFAULT_PHONE_SUFFIX)) ||
    null;

  let config = null;
  if (jathrePhone?.user_id) {
    config = await JathreConfig.findOne({ user_id: jathrePhone.user_id }).lean();
  }
  if (!config) {
    config = await JathreConfig.findOne({ is_active: true }).sort({ updated_at: -1 }).lean();
  }

  const ownerUserId = config?.user_id || jathrePhone?.user_id || null;
  const boundPhone = jathrePhone || (config?.whatsapp_phone_number_id
    ? phones.find((p) => String(p._id) === String(config.whatsapp_phone_number_id))
    : null);

  return { ownerUserId, config, phoneDoc: boundPhone };
}

export const getPublicInit = async (req, res) => {
  try {
    const { config, phoneDoc } = await resolvePublicContext();
    const rawPhone = String(req.query.p || req.query.phone || '').trim();
    const sig = String(req.query.sig || '').trim();
    const verifiedPhone = jathreConfigService.verifyVisitorPhoneSignature(rawPhone, sig)
      ? normalizeStoredPhone(rawPhone)
      : '';

    return res.status(200).json({
      success: true,
      data: {
        project_name: config?.project_name || 'Jathre Sahayaka',
        tagline: config?.tagline || 'One WhatsApp message. One place to get help.',
        event_name: config?.event_name || 'Nelamangala Kadlekai Jathre',
        location_label: config?.location_label || 'Nelamangala, Karnataka, India',
        powered_by: config?.powered_by || 'Powered by WhatyPie | DinZin Technology Solutions Pvt. Ltd.',
        emergency_number: config?.emergency_number || '112',
        whatsapp_number: phoneDoc?.display_phone_number || config?.configured_whatsapp_number || '+917411001943',
        disclaimer_en:
          config?.disclaimer_en ||
          'Independent community initiative. Not an official police, government, medical, or festival organizer service. For emergencies in India, call 112.',
        disclaimer_kn:
          config?.disclaimer_kn ||
          'ಇದು ಸ್ವತಂತ್ರ ಸಮುದಾಯದ ಸಹಾಯ ಸೇವೆಯಾಗಿದೆ. ಅಧಿಕೃತ ಪೊಲೀಸ್, ಸರ್ಕಾರಿ ಅಥವಾ ವೈದ್ಯಕೀಯ ಸೇವೆಯಲ್ಲ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ 112 ಕರೆ ಮಾಡಿ.',
        verified_phone: verifiedPhone
      }
    });
  } catch (err) {
    console.error('[JathrePublic] getPublicInit error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load portal configuration' });
  }
};

export const getPublicLocations = async (req, res) => {
  try {
    const { ownerUserId } = await resolvePublicContext();
    if (!ownerUserId) {
      return res.status(200).json({ success: true, data: [] });
    }

    const query = {
      user_id: ownerUserId,
      verified: true,
      deleted_at: null
    };
    if (req.query.category && JATHRE_LOCATION_CATEGORIES.includes(String(req.query.category))) {
      query.category = String(req.query.category);
    }

    const locations = await JathreLocation.find(query)
      .select('name name_kn category description description_kn landmark latitude longitude verified updated_at')
      .sort({ category: 1, name: 1 })
      .lean();

    return res.status(200).json({ success: true, data: locations });
  } catch (err) {
    console.error('[JathrePublic] getPublicLocations error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch verified locations' });
  }
};

export const uploadPublicPhoto = async (req, res) => {
  try {
    const file = req.file;
    if (!file || !file.buffer) {
      return res.status(400).json({ success: false, message: 'Image file is required' });
    }
    if (!String(file.mimetype || '').startsWith('image/')) {
      return res.status(400).json({ success: false, message: 'Only image uploads are allowed' });
    }

    const { ownerUserId } = await resolvePublicContext();
    const ext = getExtension(file.mimetype, 'jpg');
    const filename = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const subfolder = 'whatsapp/image';

    const setting = await Setting.findOne().lean();
    const hasS3Settings = Boolean(setting && setting.is_aws_s3_enabled);
    const hasEnvBucket = Boolean(
      process.env.GCS_BUCKET ||
      process.env.GOOGLE_CLOUD_BUCKET ||
      (process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID)
    );

    if (hasS3Settings || hasEnvBucket) {
      try {
        const storage = new AWSStorage({
          accessKeyId: setting?.aws_access_key_id || setting?.aws_s3_access_key || process.env.AWS_ACCESS_KEY_ID,
          secretAccessKey: setting?.aws_secret_access_key || setting?.aws_s3_secret_key || process.env.AWS_SECRET_ACCESS_KEY,
          region: setting?.aws_region || setting?.aws_s3_region || process.env.AWS_REGION,
          bucket: setting?.aws_s3_bucket || process.env.AWS_S3_BUCKET || process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET,
          endpoint: process.env.AWS_S3_ENDPOINT || process.env.GCS_ENDPOINT,
          gcsBucket: process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET
        });
        if (storage.isConfigured()) {
          const url = await storage.uploadFile(
            { buffer: file.buffer, originalname: filename, mimetype: file.mimetype },
            `uploads/${subfolder}`,
            ownerUserId
          );
          return res.status(200).json({ success: true, data: { url } });
        }
      } catch (cloudErr) {
        console.warn('[JathrePublic] Cloud upload fallback to local disk:', cloudErr.message);
      }
    }

    const uploadDir = path.join(process.cwd(), 'uploads', subfolder);
    ensureDir(uploadDir);
    fs.writeFileSync(path.join(uploadDir, filename), file.buffer);
    return res.status(200).json({ success: true, data: { url: `/uploads/${subfolder}/${filename}` } });
  } catch (err) {
    console.error('[JathrePublic] uploadPublicPhoto error:', err);
    return res.status(500).json({ success: false, message: 'Failed to upload photo' });
  }
};

export const createPublicIncident = async (req, res) => {
  try {
    const { ownerUserId, phoneDoc } = await resolvePublicContext();
    if (!ownerUserId) {
      return res.status(503).json({ success: false, message: 'Jathre Sahayaka workspace is not initialized yet.' });
    }

    const {
      whatsapp_number,
      visitor_name = '',
      language = 'en',
      category,
      subcategory = '',
      description,
      location_text = '',
      latitude = null,
      longitude = null,
      photo_url = null,
      is_immediate_danger = false,
      is_medical_emergency = false,
      metadata = {}
    } = req.body || {};

    const cleanPhone = normalizeStoredPhone(whatsapp_number);
    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Valid 10+ digit WhatsApp / mobile number is required so you can track your ticket.'
      });
    }
    if (!JATHRE_CATEGORIES.includes(category)) {
      return res.status(400).json({ success: false, message: 'Invalid complaint category' });
    }
    if (!description || !String(description).trim()) {
      return res.status(400).json({ success: false, message: 'Description is required' });
    }

    const latNum = latitude !== null && latitude !== '' ? Number(latitude) : null;
    const lngNum = longitude !== null && longitude !== '' ? Number(longitude) : null;
    const validLat = Number.isFinite(latNum) && latNum >= -90 && latNum <= 90 ? latNum : null;
    const validLng = Number.isFinite(lngNum) && lngNum >= -180 && lngNum <= 180 ? lngNum : null;

    const isCritical = category === 'MISSING_PERSON' || Boolean(is_immediate_danger) || Boolean(is_medical_emergency);
    const { incident, assignedVolunteer, isDuplicate } = await jathreTicketService.createIncident({
      userId: ownerUserId,
      whatsappPhoneNumberId: phoneDoc?._id || null,
      whatsappNumber: cleanPhone,
      visitorName: String(visitor_name || '').trim().slice(0, 100),
      language: language === 'kn' ? 'kn' : 'en',
      category,
      subcategory: String(subcategory || '').trim().slice(0, 120),
      description: String(description).trim().slice(0, 2000),
      locationText: String(location_text || '').trim().slice(0, 500),
      latitude: validLat,
      longitude: validLng,
      photoUrl: photo_url ? String(photo_url).trim().slice(0, 1000) : null,
      isImmediateDanger: Boolean(is_immediate_danger),
      isMedicalEmergency: Boolean(is_medical_emergency),
      skipDuplicateCheck: category === 'MISSING_PERSON',
      performedBy: 'Web Visitor',
      metadata: {
        ...(metadata && typeof metadata === 'object' ? metadata : {}),
        source: 'web_portal',
        ...(category === 'MISSING_PERSON' ? { restricted_visibility: true } : {})
      }
    });

    // Best-effort confirmation back to visitor WhatsApp if WABA is active (non-blocking)
    if (phoneDoc?._id && !isDuplicate) {
      const langKn = language === 'kn';
      const confirmText =
        category === 'MISSING_PERSON'
          ? (langKn
            ? `🚨 *ತುರ್ತು ಟಿಕೆಟ್ ದಾಖಲಾಗಿದೆ: ${incident.ticket_id}*\nಸ್ಥಿತಿ: ESCALATED (CRITICAL)\n\n${MISSING_PERSON_NOTICE_KN}\n\n${MISSING_PERSON_MANDATORY_NOTICE}`
            : `🚨 *CRITICAL Incident Logged: ${incident.ticket_id}*\nStatus: ESCALATED (CRITICAL)\n\n${MISSING_PERSON_MANDATORY_NOTICE}`)
          : (langKn
            ? `✅ *ಜಾತ್ರೆ ಸಹಾಯಕ — ವರದಿ ದಾಖಲಾಗಿದೆ*\n🎫 ಟಿಕೆಟ್ ಸಂಖ್ಯೆ: *${incident.ticket_id}*\n📂 ವರ್ಗ: ${incident.category}\n👥 ತಂಡ: ${incident.assigned_team}\n🏷️ ಸ್ಥಿತಿ: ${incident.status}`
            : `✅ *Jathre Sahayaka — Request Recorded*\n🎫 Ticket ID: *${incident.ticket_id}*\n📂 Category: ${incident.category}\n👥 Team: ${incident.assigned_team}\n🏷️ Status: ${incident.status}`);

      unifiedWhatsAppService
        .sendMessage(ownerUserId, {
          recipientNumber: cleanPhone,
          whatsappPhoneNumberId: phoneDoc._id.toString(),
          whatsappPhoneNumber: phoneDoc,
          providerType: phoneDoc?.waba_id?.provider || 'business_api',
          messageType: 'text',
          messageText: confirmText
        })
        .catch((waErr) => {
          console.warn('[JathrePublic] Optional WhatsApp confirmation skipped:', waErr.message);
        });
    }

    return res.status(isDuplicate ? 200 : 201).json({
      success: true,
      data: {
        ticket_id: incident.ticket_id,
        category: incident.category,
        department: incident.department,
        priority: incident.priority,
        status: incident.status,
        assigned_team: incident.assigned_team,
        assigned_volunteer_name: assignedVolunteer?.name || null,
        is_duplicate: Boolean(isDuplicate),
        notice:
          category === 'MISSING_PERSON'
            ? (language === 'kn' ? `${MISSING_PERSON_NOTICE_KN} (${MISSING_PERSON_MANDATORY_NOTICE})` : MISSING_PERSON_MANDATORY_NOTICE)
            : isCritical
            ? 'Marked HIGH/CRITICAL urgency. For immediate danger or medical emergency in India, call 112.'
            : null
      }
    });
  } catch (err) {
    console.error('[JathrePublic] createPublicIncident error:', err);
    return res.status(500).json({ success: false, message: 'Failed to submit report' });
  }
};

export const checkPublicTicketStatus = async (req, res) => {
  try {
    const { ownerUserId } = await resolvePublicContext();
    if (!ownerUserId) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }

    const ticketId = String(req.query.ticket_id || '').trim().toUpperCase();
    const phone = normalizeStoredPhone(req.query.phone || req.query.p || '');
    if (!/^JSH-\d{8}-\d{4,}$/.test(ticketId)) {
      return res.status(400).json({ success: false, message: 'Invalid Ticket ID format (expected JSH-YYYYMMDD-0001)' });
    }
    if (!phone || phone.length < 10) {
      return res.status(400).json({ success: false, message: 'Enter the phone number used when filing the ticket.' });
    }

    const incident = await JathreIncident.findOne({
      user_id: ownerUserId,
      ticket_id: ticketId,
      deleted_at: null
    })
      .select('ticket_id whatsapp_number category status updated_at created_at public_resolution_message assigned_team')
      .lean();

    const ownerPhone = normalizeStoredPhone(incident?.whatsapp_number);
    if (!incident || !ownerPhone || ownerPhone !== phone) {
      return res.status(404).json({
        success: false,
        message: 'No matching ticket found for that Ticket ID and phone number.'
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        ticket_id: incident.ticket_id,
        category: incident.category,
        status: incident.status,
        assigned_team: incident.assigned_team,
        updated_at: incident.updated_at || incident.created_at,
        public_resolution_message: incident.public_resolution_message || ''
      }
    });
  } catch (err) {
    console.error('[JathrePublic] checkPublicTicketStatus error:', err);
    return res.status(500).json({ success: false, message: 'Failed to check ticket status' });
  }
};
