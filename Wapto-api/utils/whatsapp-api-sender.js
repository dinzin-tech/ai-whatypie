import { normalizeStoredPhone } from './phone-normalization.js';
import { formatWhatsAppGraphError, logWhatsAppGraphError } from './whatsapp-graph-error.js';

export const DEFAULT_MIN_PAIR_INTERVAL_MS = 350;
export const DEFAULT_PAIR_COOLDOWN_MS = 6500;
export const DEFAULT_PAIR_RETRY_DELAYS_MS = [6500, 7000, 8500];
export const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 4000];
export const DEFAULT_MAX_INLINE_WAIT_MS = 12000;

// Meta WhatsApp Cloud API transient / rate-limit error codes that warrant retry
export const RETRYABLE_GRAPH_ERROR_CODES = new Set([
  131056, // Pair rate limit hit (same sender -> same recipient too fast)
  130429, // Cloud API throughput rate limit exceeded
  131016, // Service temporarily unavailable
  131048, // Spam rate limit (temporary)
  80007,  // WABA API call rate limit
  4,      // App request limit reached
  2,      // Temporary Graph API issue
  -1      // Unknown transient Graph API internal error
]);

const pairSendQueues = new Map();
const lastPairSentAt = new Map();
const pairNextAllowedAt = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class RetryableWhatsAppDeliveryError extends Error {
  constructor(message, { retryAfterMs = DEFAULT_PAIR_COOLDOWN_MS, isPairLimit = false, code = null, httpStatus = null } = {}) {
    super(message);
    this.name = 'RetryableWhatsAppDeliveryError';
    this.isRetryable = true;
    this.retryAfterMs = retryAfterMs;
    this.isPairLimit = isPairLimit;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function getPairQueueKey(phoneNumberId, recipient) {
  const normalized = normalizeStoredPhone(recipient) || String(recipient || 'default').trim();
  return `${String(phoneNumberId || 'default')}:${normalized || 'default'}`;
}

export function getPairNextAllowedAt(pairKey) {
  return pairNextAllowedAt.get(String(pairKey || 'default')) || 0;
}

/**
 * Serialize async tasks per (phoneNumberId, recipient) so back-to-back sends to the
 * same user execute strictly in FIFO order and do not collide at Meta's API.
 */
export function enqueuePairSend(pairKey, taskFn) {
  const key = String(pairKey || 'default');
  const prev = pairSendQueues.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(taskFn)
    .finally(() => {
      if (pairSendQueues.get(key) === next) {
        pairSendQueues.delete(key);
      }
    });
  pairSendQueues.set(key, next);
  return next;
}

export function isRetryableGraphError(httpStatus, responseData) {
  const code = Number(responseData?.error?.code);
  if (Number.isFinite(code) && RETRYABLE_GRAPH_ERROR_CODES.has(code)) {
    return { retryable: true, isPairLimit: code === 131056, code };
  }
  if (httpStatus === 429 || (httpStatus >= 500 && httpStatus < 600)) {
    return { retryable: true, isPairLimit: false, code: Number.isFinite(code) ? code : null };
  }
  return { retryable: false, isPairLimit: false, code: Number.isFinite(code) ? code : null };
}

export function isRetryableNetworkError(err) {
  if (!err) return false;
  const code = err.code || err.cause?.code || '';
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)) {
    return true;
  }
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('fetch failed') || msg.includes('network') || msg.includes('timeout') || msg.includes('socket');
}

function parseRetryAfterMs(headers, maxMs = 30000) {
  const raw = headers?.get?.('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, maxMs);
  }
  return null;
}

/**
 * Send a WhatsApp Graph API message serialized per (phoneNumberId, to) with gentle
 * inter-message pacing, adaptive #131056 cooldown tracking, and automatic retry/backoff.
 *
 * When `allowQueueFallback` is true and waiting for a Meta cooldown or exhausting inline
 * retries would stall the HTTP request, throws `RetryableWhatsAppDeliveryError` so callers
 * can persist the message as `pending` and hand off delivery to the persistent background queue.
 */
export async function sendWhatsAppGraphMessage({
  phoneNumberId,
  accessToken,
  payload,
  apiUrl,
  context = 'sendWhatsAppAPIMessage',
  options = {}
}) {
  const {
    minIntervalMs = DEFAULT_MIN_PAIR_INTERVAL_MS,
    pairCooldownMs = DEFAULT_PAIR_COOLDOWN_MS,
    pairRetryDelaysMs = DEFAULT_PAIR_RETRY_DELAYS_MS,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    maxInlineWaitMs = DEFAULT_MAX_INLINE_WAIT_MS,
    allowQueueFallback = false,
    fetchImpl = fetch,
    logger = console
  } = options;

  const pairKey = getPairQueueKey(phoneNumberId, payload?.to);

  // If this pair already has a long cooldown (e.g. from an earlier #131056 burst), hand off
  // to the durable background queue immediately instead of stalling the HTTP caller.
  if (allowQueueFallback) {
    const cooldownRemainingMs = getPairNextAllowedAt(pairKey) - Date.now();
    if (cooldownRemainingMs > 2000) {
      throw new RetryableWhatsAppDeliveryError(
        `Pair rate-limit cooldown active for ${pairKey}; deferred to background delivery queue`,
        { retryAfterMs: cooldownRemainingMs, isPairLimit: true, code: 131056 }
      );
    }
  }

  const startedAt = Date.now();

  return enqueuePairSend(pairKey, async () => {
    const cooldownWait = getPairNextAllowedAt(pairKey) - Date.now();
    if (cooldownWait > 0) {
      if (allowQueueFallback && (Date.now() - startedAt + cooldownWait) > maxInlineWaitMs) {
        throw new RetryableWhatsAppDeliveryError(
          `Pair cooldown wait (${cooldownWait}ms) exceeded inline budget; deferred to queue`,
          { retryAfterMs: cooldownWait, isPairLimit: true, code: 131056 }
        );
      }
      await sleep(cooldownWait);
    }

    if (minIntervalMs > 0) {
      const lastSent = lastPairSentAt.get(pairKey) || 0;
      const elapsed = Date.now() - lastSent;
      if (lastSent > 0 && elapsed < minIntervalMs) {
        await sleep(minIntervalMs - elapsed);
      }
    }

    const maxAttempts = Math.max(pairRetryDelaysMs.length, retryDelaysMs.length) + 1;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let response;
      let responseData = null;

      try {
        response = await fetchImpl(apiUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        });

        try {
          responseData = await response.json();
        } catch {
          responseData = {};
        }

        if (response.ok) {
          lastPairSentAt.set(pairKey, Date.now());
          pairNextAllowedAt.delete(pairKey);
          return responseData;
        }

        const classification = isRetryableGraphError(response.status, responseData);
        const schedule = classification.isPairLimit ? pairRetryDelaysMs : retryDelaysMs;
        const formattedErr = `WhatsApp API error: ${formatWhatsAppGraphError(responseData, response.status)}`;

        if (!classification.retryable) {
          logWhatsAppGraphError(context, responseData, response.status, {
            phone_number_id: phoneNumberId,
            to: payload?.to,
            templateName: payload?.template?.name,
            hasAccessToken: Boolean(accessToken),
            attempt
          });
          throw new Error(formattedErr);
        }

        const retryAfterMs = parseRetryAfterMs(response.headers);
        const baseDelay = retryAfterMs ?? schedule[attempt - 1] ?? pairCooldownMs;

        if (classification.isPairLimit) {
          const nextSafeTime = Date.now() + Math.max(baseDelay, pairCooldownMs);
          pairNextAllowedAt.set(pairKey, nextSafeTime);
        }

        if (allowQueueFallback) {
          const elapsedTotal = Date.now() - startedAt;
          if (attempt > schedule.length || elapsedTotal + baseDelay > maxInlineWaitMs) {
            throw new RetryableWhatsAppDeliveryError(formattedErr, {
              retryAfterMs: Math.max(baseDelay, classification.isPairLimit ? pairCooldownMs : baseDelay),
              isPairLimit: classification.isPairLimit,
              code: classification.code,
              httpStatus: response.status
            });
          }
        }

        if (attempt > schedule.length) {
          logWhatsAppGraphError(context, responseData, response.status, {
            phone_number_id: phoneNumberId,
            to: payload?.to,
            templateName: payload?.template?.name,
            hasAccessToken: Boolean(accessToken),
            attempt
          });
          throw new Error(formattedErr);
        }

        logger.warn?.(
          `[WhatsAppAPI] Retryable Graph error (${classification.code || response.status}) for ${pairKey} on attempt ${attempt}/${schedule.length + 1}. Retrying in ${baseDelay}ms...`
        );
        await sleep(baseDelay);
      } catch (err) {
        if (err instanceof RetryableWhatsAppDeliveryError) {
          throw err;
        }
        if (String(err?.message || '').startsWith('WhatsApp API error:')) {
          throw err;
        }

        lastError = err;
        const retryableNet = isRetryableNetworkError(err);
        if (!retryableNet) {
          throw err;
        }

        const delayMs = retryDelaysMs[attempt - 1] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 2000;
        if (allowQueueFallback && (attempt > retryDelaysMs.length || (Date.now() - startedAt + delayMs) > maxInlineWaitMs)) {
          throw new RetryableWhatsAppDeliveryError(err.message || 'Transient WhatsApp network error', {
            retryAfterMs: delayMs,
            isPairLimit: false,
            code: err.code || null
          });
        }

        if (attempt > retryDelaysMs.length) {
          throw err;
        }

        logger.warn?.(
          `[WhatsAppAPI] Transient network error (${err.code || err.message}) for ${pairKey} on attempt ${attempt}/${retryDelaysMs.length + 1}. Retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
      }
    }

    throw lastError || new Error('WhatsApp API error: Failed after retries');
  });
}

export function __resetPairSendStateForTests() {
  pairSendQueues.clear();
  lastPairSentAt.clear();
  pairNextAllowedAt.clear();
}
