import { normalizeStoredPhone } from './phone-normalization.js';
import { formatWhatsAppGraphError, logWhatsAppGraphError } from './whatsapp-graph-error.js';

export const DEFAULT_MIN_PAIR_INTERVAL_MS = 250;
export const DEFAULT_PAIR_RETRY_DELAYS_MS = [1500, 3000, 6000];
export const DEFAULT_RETRY_DELAYS_MS = [800, 1600, 3200];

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function getPairQueueKey(phoneNumberId, recipient) {
  const normalized = normalizeStoredPhone(recipient) || String(recipient || 'default').trim();
  return `${String(phoneNumberId || 'default')}:${normalized || 'default'}`;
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

function parseRetryAfterMs(headers, maxMs = 15000) {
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
 * inter-message pacing and automatic retry/backoff on Meta Pair Rate Limit (#131056),
 * HTTP 429, 5xx, and transient network errors.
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
    pairRetryDelaysMs = DEFAULT_PAIR_RETRY_DELAYS_MS,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    fetchImpl = fetch,
    logger = console
  } = options;

  const pairKey = getPairQueueKey(phoneNumberId, payload?.to);

  return enqueuePairSend(pairKey, async () => {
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
          return responseData;
        }

        const classification = isRetryableGraphError(response.status, responseData);
        const schedule = classification.isPairLimit ? pairRetryDelaysMs : retryDelaysMs;
        const hasRetryLeft = classification.retryable && attempt <= schedule.length;

        if (!hasRetryLeft) {
          logWhatsAppGraphError(context, responseData, response.status, {
            phone_number_id: phoneNumberId,
            to: payload?.to,
            templateName: payload?.template?.name,
            hasAccessToken: Boolean(accessToken),
            attempt
          });
          throw new Error(`WhatsApp API error: ${formatWhatsAppGraphError(responseData, response.status)}`);
        }

        const retryAfterMs = parseRetryAfterMs(response.headers);
        const delayMs = retryAfterMs ?? schedule[attempt - 1];
        logger.warn?.(
          `[WhatsAppAPI] Retryable Graph error (${classification.code || response.status}) for ${pairKey} on attempt ${attempt}/${schedule.length + 1}. Retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
      } catch (err) {
        // Non-retryable Graph API errors thrown above propagate directly
        if (String(err?.message || '').startsWith('WhatsApp API error:')) {
          throw err;
        }

        lastError = err;
        const hasNetworkRetry = isRetryableNetworkError(err) && attempt <= retryDelaysMs.length;
        if (!hasNetworkRetry) {
          throw err;
        }

        const delayMs = retryDelaysMs[attempt - 1];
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
}
