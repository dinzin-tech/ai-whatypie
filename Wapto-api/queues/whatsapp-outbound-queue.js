import pkg from 'bullmq';
const { Queue, Worker, UnrecoverableError } = pkg;
import { createRedisConnection } from './redis-connection.js';
import { Message, WhatsappPhoneNumber } from '../models/index.js';
import {
  sendWhatsAppGraphMessage,
  RetryableWhatsAppDeliveryError,
  DEFAULT_PAIR_COOLDOWN_MS
} from '../utils/whatsapp-api-sender.js';

const WHATSAPP_API_VERSION = 'v22.0';
const WHATSAPP_GRAPH_API_APP_URL = 'https://graph.facebook.com';
const MAX_OUTBOUND_ATTEMPTS = 12;

let _redisConnection = null;
let _outboundQueue = null;
let _outboundWorker = null;
let _isInitialized = false;
let _redisErrorLogged = false;
let _redisReady = false;
let _io = null;

// Track per-pair spacing across queued background jobs so consecutive queued jobs
// for the same recipient also stay spaced past Meta's #131056 cooldown.
const inProcessTimers = new Set();

export const setWhatsappOutboundSocketIo = (io) => {
  _io = io;
};

function computeBackoffDelayMs(attemptNumber, retryAfterMs = null) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.max(retryAfterMs, DEFAULT_PAIR_COOLDOWN_MS);
  }
  const schedule = [6500, 6500, 7500, 9000, 11000, 14000, 18000, 22000, 26000, 30000, 30000];
  return schedule[Math.min(Math.max(0, attemptNumber - 1), schedule.length - 1)];
}

function buildSocketPayload(updatedMessage, whatsappPhoneNumberId = null) {
  return {
    id: updatedMessage._id.toString(),
    content: updatedMessage.content,
    interactiveData: updatedMessage.interactive_data || null,
    messageType: updatedMessage.message_type,
    fileUrl: updatedMessage.file_url || null,
    template: null,
    createdAt: updatedMessage.wa_timestamp || updatedMessage.created_at,
    can_chat: true,
    delivered_at: updatedMessage.delivered_at || null,
    delivery_status: updatedMessage.delivery_status || 'pending',
    is_delivered: updatedMessage.is_delivered || false,
    is_seen: updatedMessage.is_seen || false,
    seen_at: updatedMessage.seen_at || null,
    wa_status: updatedMessage.wa_status || null,
    wa_message_id: updatedMessage.wa_message_id || null,
    direction: updatedMessage.direction || 'outbound',
    contact_id: updatedMessage.contact_id?.toString(),
    sender: {
      id: updatedMessage.sender_number,
      name: updatedMessage.sender_number,
      contact_id: updatedMessage.contact_id?.toString()
    },
    recipient: {
      id: updatedMessage.recipient_number,
      name: updatedMessage.recipient_number
    },
    submission_id: updatedMessage.submission_id || null,
    fields: [],
    user_id: updatedMessage.user_id?.toString(),
    whatsapp_phone_number_id: whatsappPhoneNumberId
      ? String(whatsappPhoneNumberId)
      : (updatedMessage.metadata?.whatsappPhoneNumberId
        ? String(updatedMessage.metadata.whatsappPhoneNumberId)
        : null)
  };
}

async function resolveAccessToken(phoneNumberId, providedAccessToken) {
  if (providedAccessToken) return providedAccessToken;
  if (!phoneNumberId) return null;
  const phoneDoc = await WhatsappPhoneNumber.findOne({
    phone_number_id: phoneNumberId,
    deleted_at: null
  })
    .sort({ is_active: -1, updatedAt: -1 })
    .populate('waba_id')
    .lean();
  return phoneDoc?.waba_id?.access_token || null;
}

export async function processOutboundRetryJob(jobData, hooks = {}) {
  const {
    io = _io,
    fetchImpl = fetch,
    minIntervalMs,
    pairCooldownMs
  } = hooks;

  const {
    messageId,
    phoneNumberId,
    payload,
    whatsappPhoneNumberId = null
  } = jobData || {};

  if (!messageId || !phoneNumberId || !payload) {
    throw new Error('Missing required fields for outbound WhatsApp retry job');
  }

  const accessToken = await resolveAccessToken(phoneNumberId, jobData.accessToken);
  if (!accessToken) {
    throw new Error(`No access token available for phone_number_id=${phoneNumberId}`);
  }

  const apiUrl = `${WHATSAPP_GRAPH_API_APP_URL}/${WHATSAPP_API_VERSION}/${phoneNumberId}/messages`;

  const apiResponse = await sendWhatsAppGraphMessage({
    phoneNumberId,
    accessToken,
    payload,
    apiUrl,
    context: 'outboundQueueWorker',
    options: {
      allowQueueFallback: true,
      maxInlineWaitMs: 9000,
      ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
      ...(pairCooldownMs !== undefined ? { pairCooldownMs } : {}),
      fetchImpl
    }
  });

  const waMessageId = apiResponse?.messages?.[0]?.id || null;
  const sentAt = new Date();

  const updatedMessage = await Message.findByIdAndUpdate(
    messageId,
    {
      $set: {
        wa_message_id: waMessageId,
        delivery_status: 'sent',
        wa_status: 'sent',
        wa_timestamp: sentAt,
        metadata: apiResponse
      }
    },
    { returnDocument: 'after' }
  ).lean();

  if (io && updatedMessage) {
    const socketPayload = buildSocketPayload(updatedMessage, whatsappPhoneNumberId);
    io.emit('whatsapp:status', socketPayload);
    io.emit('whatsapp:message', socketPayload);
  }

  return { success: true, messageId: String(messageId), waMessageId, apiResponse };
}

async function markOutboundMessageFailed(messageId, errorMessage, whatsappPhoneNumberId = null, io = _io) {
  try {
    const updatedMessage = await Message.findByIdAndUpdate(
      messageId,
      {
        $set: {
          delivery_status: 'failed',
          wa_status: 'failed',
          'metadata.queued': false,
          'metadata.send_error': String(errorMessage || 'Failed to deliver message')
        }
      },
      { returnDocument: 'after' }
    ).lean();

    if (io && updatedMessage) {
      io.emit('whatsapp:status', buildSocketPayload(updatedMessage, whatsappPhoneNumberId));
    }
  } catch (updateErr) {
    console.error(`[OutboundQueue] Failed to mark message ${messageId} as failed:`, updateErr.message);
  }
}

function scheduleInProcessRetry(data, delayMs, attemptNumber = 1, hooks = {}) {
  const timer = setTimeout(async () => {
    inProcessTimers.delete(timer);
    try {
      await processOutboundRetryJob(data, hooks);
    } catch (err) {
      const isRetryable = err instanceof RetryableWhatsAppDeliveryError || err?.isRetryable;
      if (isRetryable && attemptNumber < MAX_OUTBOUND_ATTEMPTS) {
        const nextDelay = computeBackoffDelayMs(attemptNumber + 1, err.retryAfterMs);
        console.warn(`[OutboundQueue:fallback] Retrying message ${data.messageId} (attempt ${attemptNumber + 1}/${MAX_OUTBOUND_ATTEMPTS}) in ${nextDelay}ms`);
        scheduleInProcessRetry(data, nextDelay, attemptNumber + 1, hooks);
      } else {
        console.error(`[OutboundQueue:fallback] Permanent failure for message ${data.messageId}:`, err.message);
        await markOutboundMessageFailed(data.messageId, err.message, data.whatsappPhoneNumberId, hooks.io ?? _io);
      }
    }
  }, Math.max(0, delayMs || DEFAULT_PAIR_COOLDOWN_MS));

  timer.unref?.();
  inProcessTimers.add(timer);
  return timer;
}

const initializeQueueSystem = () => {
  if (_isInitialized) {
    return { queue: _outboundQueue, worker: _outboundWorker, redisConnection: _redisConnection };
  }

  try {
    _redisConnection = createRedisConnection();
    _redisReady = _redisConnection?.status === 'ready';
    _redisConnection.on?.('ready', () => {
      _redisReady = true;
      _redisErrorLogged = false;
    });
    _redisConnection.on?.('close', () => {
      _redisReady = false;
    });
    _redisConnection.on?.('end', () => {
      _redisReady = false;
    });
    _redisConnection.on?.('error', (err) => {
      _redisReady = false;
      if (!_redisErrorLogged) {
        console.warn('[OutboundQueue] Redis error (using in-process retry fallback when offline):', err?.message || err);
        _redisErrorLogged = true;
      }
    });

    _outboundQueue = new Queue('whatsapp-outbound', {
      connection: _redisConnection,
      defaultJobOptions: {
        attempts: MAX_OUTBOUND_ATTEMPTS,
        backoff: {
          type: 'custom'
        },
        removeOnComplete: { count: 500, age: 86400 },
        removeOnFail: { count: 500, age: 7 * 86400 }
      }
    });

    _outboundWorker = new Worker(
      'whatsapp-outbound',
      async (job) => {
        try {
          return await processOutboundRetryJob(job.data, { io: _io });
        } catch (err) {
          if (err instanceof RetryableWhatsAppDeliveryError || err?.isRetryable) {
            throw err;
          }
          throw new UnrecoverableError(err?.message || 'Non-retryable WhatsApp error');
        }
      },
      {
        connection: _redisConnection,
        concurrency: 10,
        settings: {
          backoffStrategy: (attemptsMade, _type, err) =>
            computeBackoffDelayMs(attemptsMade, err?.retryAfterMs)
        }
      }
    );

    _outboundWorker.on('failed', async (job, err) => {
      const isFinalAttempt = !job || err instanceof UnrecoverableError || job.attemptsMade >= (job.opts?.attempts || MAX_OUTBOUND_ATTEMPTS);
      if (isFinalAttempt && job?.data?.messageId) {
        console.error(`[OutboundQueue] Permanent failure for message ${job.data.messageId}:`, err?.message);
        await markOutboundMessageFailed(
          job.data.messageId,
          err?.message,
          job.data.whatsappPhoneNumberId,
          _io
        );
      }
    });

    _isInitialized = true;
  } catch (error) {
    if (!_redisErrorLogged) {
      console.warn('[OutboundQueue] Redis unavailable, using in-process background retry scheduler:', error.message);
      _redisErrorLogged = true;
    }

    _outboundQueue = {
      add: async (_name, data, options = {}) => {
        const delayMs = options.delay || DEFAULT_PAIR_COOLDOWN_MS;
        scheduleInProcessRetry(data, delayMs, 1, { io: _io });
        return { id: options.jobId || `inproc-wa-${data.messageId}` };
      }
    };

    _outboundWorker = null;
    _redisConnection = null;
    _isInitialized = true;
  }

  return { queue: _outboundQueue, worker: _outboundWorker, redisConnection: _redisConnection };
};

export const getWhatsappOutboundQueue = () => initializeQueueSystem().queue;
export const getWhatsappOutboundWorker = () => initializeQueueSystem().worker;

export async function enqueueOutboundRetry({
  messageId,
  phoneNumberId,
  payload,
  whatsappPhoneNumberId = null,
  delayMs = DEFAULT_PAIR_COOLDOWN_MS
}) {
  const queue = getWhatsappOutboundQueue();
  const safeDelay = Math.max(250, Number(delayMs) || DEFAULT_PAIR_COOLDOWN_MS);
  const jobId = `wa-msg-${String(messageId)}`;
  const jobData = {
    messageId: String(messageId),
    phoneNumberId: String(phoneNumberId),
    payload,
    whatsappPhoneNumberId: whatsappPhoneNumberId ? String(whatsappPhoneNumberId) : null
  };
  // Never block sender queues waiting for offline Redis; use immediate in-process retry timer when Redis isn't ready.
  if (_redisConnection && !_redisReady && _redisConnection.status !== 'ready') {
    console.warn(`[OutboundQueue] Redis not ready (${_redisConnection.status || 'disconnected'}), scheduling in-process retry for ${jobId}`);
    scheduleInProcessRetry(jobData, safeDelay, 1, { io: _io });
    return { id: `inproc-${jobId}` };
  }

  let timeoutId = null;
  try {
    const addPromise = queue.add('deliver-whatsapp-message', jobData, {
      jobId,
      delay: safeDelay
    });
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Redis queue.add timed out after 1500ms')), 1500);
      timeoutId.unref?.();
    });
    return await Promise.race([addPromise, timeoutPromise]);
  } catch (queueErr) {
    console.warn(`[OutboundQueue] Queue.add failed for ${jobId}, falling back to in-process retry:`, queueErr.message);
    scheduleInProcessRetry(jobData, safeDelay, 1, { io: _io });
    return { id: `fallback-${jobId}` };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Re-enqueue any outbound messages left in `delivery_status: 'pending'` with `metadata.queued === true`
 * across process restarts (ensures zero dropped messages even when Redis restarts or is absent).
 */
export async function recoverPendingOutboundMessages() {
  try {
    const staleCutoff = new Date(Date.now() - 5000);
    const pendingMsgs = await Message.find({
      direction: 'outbound',
      delivery_status: 'pending',
      'metadata.queued': true,
      created_at: { $lte: staleCutoff },
      deleted_at: null
    })
      .sort({ created_at: 1 })
      .limit(200)
      .lean();

    if (!pendingMsgs.length) return 0;

    let recovered = 0;
    for (let i = 0; i < pendingMsgs.length; i++) {
      const m = pendingMsgs[i];
      const phoneNumberId = m.metadata?.phone_number_id;
      const payload = m.metadata?.whatsappPayload;
      if (!phoneNumberId || !payload) continue;

      await enqueueOutboundRetry({
        messageId: m._id.toString(),
        phoneNumberId,
        payload,
        whatsappPhoneNumberId: m.metadata?.whatsappPhoneNumberId || null,
        delayMs: 1000 + i * DEFAULT_PAIR_COOLDOWN_MS
      });
      recovered++;
    }

    if (recovered > 0) {
      console.log(`[OutboundQueue] Recovered ${recovered} pending queued outbound message(s)`);
    }
    return recovered;
  } catch (err) {
    console.warn('[OutboundQueue] Recovery scan skipped:', err.message);
    return 0;
  }
}

export function __clearInProcessRetryTimersForTests() {
  for (const timer of inProcessTimers) {
    clearTimeout(timer);
  }
  inProcessTimers.clear();
}

export async function __closeOutboundQueueForTests() {
  __clearInProcessRetryTimersForTests();
  try {
    _redisConnection?.disconnect?.(false);
  } catch {
    // ignore
  }
  try {
    const workerClient = await Promise.race([
      Promise.resolve(_outboundWorker?.client).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 100))
    ]);
    workerClient?.disconnect?.(false);
  } catch {
    // ignore
  }
  try {
    const blockingClient = await Promise.race([
      Promise.resolve(_outboundWorker?.blockingConnection).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 100))
    ]);
    blockingClient?.disconnect?.(false);
  } catch {
    // ignore
  }
  try {
    const queueClient = await Promise.race([
      Promise.resolve(_outboundQueue?.client).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 100))
    ]);
    queueClient?.disconnect?.(false);
  } catch {
    // ignore
  }
  try {
    await Promise.race([
      _outboundWorker?.close?.(true),
      new Promise((r) => setTimeout(r, 200))
    ]);
  } catch {
    // ignore
  }
  try {
    await Promise.race([
      _outboundQueue?.close?.(),
      new Promise((r) => setTimeout(r, 200))
    ]);
  } catch {
    // ignore
  }
  _outboundWorker = null;
  _outboundQueue = null;
  _redisConnection = null;
  _isInitialized = false;
  _redisReady = false;
}

export default {
  setWhatsappOutboundSocketIo,
  getWhatsappOutboundQueue,
  getWhatsappOutboundWorker,
  enqueueOutboundRetry,
  processOutboundRetryJob,
  recoverPendingOutboundMessages,
  __clearInProcessRetryTimersForTests
};
