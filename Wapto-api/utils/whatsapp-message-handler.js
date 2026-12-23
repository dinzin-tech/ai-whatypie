import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { Setting } from '../models/index.js';
import AWSStorage from './aws-storage.js';
const writeFile = promisify(fs.writeFile);


export function parseIncomingMessage(message) {
  let content = null;
  let mediaId = null;
  let fileType = null;
  let mimeType = null;
  let interactiveId = null;
  let replyMessageId = null;
  let reactionMessageId = null;
  let reactionEmoji = null;

  if (message.context && message.context.id) {
    replyMessageId = message.context.id;
  }

  switch (message.type) {
    case "text":
      content = message.text.body;
      break;

    case "image":
      mediaId = message.image.id;
      mimeType = message.image.mime_type;
      content = message.image.caption || null;
      fileType = "image";
      break;

    case "video":
      mediaId = message.video.id;
      mimeType = message.video.mime_type;
      content = message.video.caption || null;
      fileType = "video";
      break;

    case "audio":
      mediaId = message.audio.id;
      mimeType = message.audio.mime_type;
      fileType = "audio";
      break;

    case "document":
      mediaId = message.document.id;
      mimeType = message.document.mime_type;
      content = message.document.filename;
      fileType = "document";
      break;

    case "location":
      content = JSON.stringify({
        latitude: message.location.latitude,
        longitude: message.location.longitude,
        name: message.location.name || null,
        address: message.location.address || null,
      });
      fileType = "location";
      break;

    case "interactive":
      console.log("message.interactive", message.interactive)
      if (message.interactive?.button_reply) {
        interactiveId = message.interactive.button_reply.id;
        content = message.interactive.button_reply.title;
        fileType = "button_reply";
      } else if (message.interactive?.list_reply) {
        interactiveId = message.interactive.list_reply.id;
        content = message.interactive.list_reply.title;
        fileType = "list_reply";
      } else if (message.interactive?.nfm_reply) {
        content = "Response sent";
        fileType = "nfm_reply";
      }

      else if (message.interactive?.call_permission_reply) {
        const permissionResponse = message.interactive.call_permission_reply;

        if (permissionResponse.response === "reject") {
          content = "call permission is rejected";
        }
        else if (permissionResponse.response === "accept") {
          content = permissionResponse.is_permanent
            ? "call permission is allowed permanently"
            : "call permission is allowed temporarily";
        }
      }
      console.log("content", content)
      break;

    case "reaction":
      reactionMessageId = message.reaction.message_id;
      reactionEmoji = message.reaction.emoji;
      content = message.reaction.emoji;
      fileType = "reaction";
      break;

    case "button":
      interactiveId = message.button?.payload || message.button?.text || null;
      content = message.button?.text || message.button?.payload || null;
      fileType = "button";
      break;

    case "sticker":
      mediaId = message.sticker?.id || null;
      mimeType = message.sticker?.mime_type || "image/webp";
      content = null;
      fileType = "sticker";
      break;

    case "contacts":
      content = message.contacts?.[0]?.name?.formatted_name || "[Contact shared]";
      fileType = "contacts";
      break;

    case "unsupported":
      content = message.errors?.[0]?.details || message.errors?.[0]?.title || "[Unsupported message]";
      fileType = "unsupported";
      break;

    default:
      content = `[${message.type || 'unknown'} message]`;
      fileType = "unknown";
  }

  let interactiveData = null;
  if (message.type === "interactive") {
    interactiveData = message.interactive;
  }

  return { content, mediaId, fileType, mimeType, interactiveId, interactiveData, replyMessageId, reactionMessageId, reactionEmoji };
}


export async function getWhatsAppMediaUrl(mediaId, access_token) {
  const res = await axios.get(
    `https://graph.facebook.com/v19.0/${mediaId}`,
    {
      headers: { Authorization: `Bearer ${access_token}` }
    }
  );

  return res.data.url;
}


export function getExtension(mimeType, fallback = "bin") {
  if (!mimeType) return fallback;
  const normalizedMime = String(mimeType).split(";")[0].trim().toLowerCase();

  const map = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "application/pdf": "pdf"
  };

  return map[normalizedMime] || normalizedMime.split("/")[1] || fallback;
}


export function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}


export async function downloadAndStoreMedia(url, accessToken, mimeType, fileType, userId = null) {
  const ext = getExtension(mimeType);
  const filename = `${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}.${ext}`;

  const safeType = fileType || "other";
  const subfolder = `whatsapp/${safeType}`;

  const response = await axios.get(url, {
    responseType: "arraybuffer",
    headers: {
      Authorization: `Bearer ${accessToken}`
    }
  });

  const buffer = Buffer.from(response.data);

  const setting = await Setting.findOne().lean();
  const hasS3Settings = Boolean(setting && setting.is_aws_s3_enabled);
  const hasEnvBucket = Boolean(process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET || (process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID));

  if (hasS3Settings || hasEnvBucket) {
    try {
      const aws = new AWSStorage({
        accessKeyId: setting?.aws_access_key_id || setting?.aws_s3_access_key || process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: setting?.aws_secret_access_key || setting?.aws_s3_secret_key || process.env.AWS_SECRET_ACCESS_KEY,
        region: setting?.aws_region || setting?.aws_s3_region || process.env.AWS_REGION,
        bucket: setting?.aws_s3_bucket || process.env.AWS_S3_BUCKET || process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET,
        endpoint: process.env.AWS_S3_ENDPOINT || process.env.GCS_ENDPOINT,
        gcsBucket: process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET
      });
      if (aws.isConfigured()) {
        const s3Url = await aws.uploadFile({
          buffer: buffer,
          originalname: filename,
          mimetype: mimeType
        }, `uploads/${subfolder}`, userId);
        return s3Url;
      }
    } catch (err) {
      console.error('[WhatsAppHandler] Error uploading download to bucket, falling back to local:', err.message);
    }
  }

  const uploadDir = path.join(
    process.cwd(),
    "uploads",
    "whatsapp",
    safeType
  );

  ensureDir(uploadDir);

  const filePath = path.join(uploadDir, filename);
  await writeFile(filePath, buffer);

  return `/uploads/whatsapp/${safeType}/${filename}`;
}


export async function saveBufferLocally(buffer, mimeType, fileType, userId = null) {
  const ext = getExtension(mimeType);
  const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const safeType = fileType || 'other';
  const subfolder = `whatsapp/${safeType}`;

  const setting = await Setting.findOne().lean();
  const hasS3Settings = Boolean(setting && setting.is_aws_s3_enabled);
  const hasEnvBucket = Boolean(process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET || (process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID));

  if (hasS3Settings || hasEnvBucket) {
    try {
      const aws = new AWSStorage({
        accessKeyId: setting?.aws_access_key_id || setting?.aws_s3_access_key || process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: setting?.aws_secret_access_key || setting?.aws_s3_secret_key || process.env.AWS_SECRET_ACCESS_KEY,
        region: setting?.aws_region || setting?.aws_s3_region || process.env.AWS_REGION,
        bucket: setting?.aws_s3_bucket || process.env.AWS_S3_BUCKET || process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET,
        endpoint: process.env.AWS_S3_ENDPOINT || process.env.GCS_ENDPOINT,
        gcsBucket: process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET
      });
      if (aws.isConfigured()) {
        const s3Url = await aws.uploadFile({
          buffer: buffer,
          originalname: filename,
          mimetype: mimeType
        }, `uploads/${subfolder}`, userId);
        return s3Url;
      }
    } catch (err) {
      console.error('[WhatsAppHandler] Error uploading buffer to bucket, falling back to local:', err.message);
    }
  }

  const uploadDir = path.join(process.cwd(), 'uploads', 'whatsapp', safeType);
  ensureDir(uploadDir);

  const filePath = path.join(uploadDir, filename);
  await writeFile(filePath, buffer);

  return `/uploads/whatsapp/${safeType}/${filename}`;
}


export async function handleCallPermissionGranted(contactNumber, phoneNumberId, wabaId) {
  try {
    console.log(`📞 Call permission granted for ${contactNumber}, scheduling call...`);

    const Contact = (await import('../models/index.js')).Contact;
    const contact = await Contact.findOne({ phone_number: contactNumber });
    if (!contact) {
      console.warn(`Contact not found: ${contactNumber}`);
      return;
    }

    let agentId = contact.assigned_call_agent_id;

    if (!agentId) {
      const WhatsappCallSetting = (await import('../models/index.js')).WhatsappCallSetting;
      const settings = await WhatsappCallSetting.findOne({
        phone_number_id: phoneNumberId,
        deleted_at: null
      });
      if (settings?.fallback_agent_id) {
        agentId = settings.fallback_agent_id;
      }
    }

    if (!agentId) {
      console.warn(`No call agent configured for ${contactNumber}`);
      return;
    }

    const UserSetting = (await import('../models/index.js')).UserSetting;
    const userSettings = await UserSetting.findOne({ user_id: contact.created_by });
    const autoCallEnabled = userSettings?.call_automation_settings?.auto_call_on_permission_grant !== false;

    if (!autoCallEnabled) {
      console.log(`⏸️ Auto-call disabled for user ${contact.created_by}`);
      return;
    }

    const delaySeconds = userSettings?.call_automation_settings?.call_delay_seconds || 10;

    const { scheduleOutboundCall } = await import('../queues/outbound-call-queue.js');
    await scheduleOutboundCall({
      phoneNumberId,
      contactNumber,
      contactId: contact._id,
      agentId,
      userId: contact.created_by,
      wabaId,
      trigger_reason: 'permission_granted'
    }, delaySeconds);

    console.log(`✅ Call scheduled for ${contactNumber} in ${delaySeconds} seconds`);

  } catch (error) {
    console.error('Error handling call permission grant:', error);
  }
}
