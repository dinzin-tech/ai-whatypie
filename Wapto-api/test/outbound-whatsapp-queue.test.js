import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  sendWhatsAppGraphMessage,
  isRetryableGraphError,
  getPairQueueKey,
  getPairNextAllowedAt,
  RetryableWhatsAppDeliveryError,
  __resetPairSendStateForTests
} from '../utils/whatsapp-api-sender.js';
import { processOutboundRetryJob } from '../queues/whatsapp-outbound-queue.js';
import { Message } from '../models/index.js';

const silentLogger = { warn() {}, error() {} };

beforeEach(() => {
  __resetPairSendStateForTests();
});

test('getPairQueueKey normalizes mixed phone formats to the same recipient queue', () => {
  assert.equal(
    getPairQueueKey('1415694178296038', '+91 9353333945'),
    getPairQueueKey('1415694178296038', '919353333945')
  );
  assert.notEqual(
    getPairQueueKey('1415694178296038', '919353333945'),
    getPairQueueKey('1415694178296038', '919886426278')
  );
});

test('6 back-to-back concurrent messages to same recipient execute strictly in FIFO order (concurrency=1)', async () => {
  let activeInFlight = 0;
  let maxInFlight = 0;
  const sentOrder = [];

  const mockFetch = async (_url, init) => {
    activeInFlight++;
    maxInFlight = Math.max(maxInFlight, activeInFlight);
    const body = JSON.parse(init.body);
    // Simulate variable network latency where earlier messages take longer than later ones
    const idx = Number(body.text.body.split('-')[1]);
    await new Promise((r) => setTimeout(r, (7 - idx) * 5));
    sentOrder.push(body.text.body);
    activeInFlight--;
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      async json() {
        return { messages: [{ id: `wamid.${idx}` }] };
      }
    };
  };

  const results = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((i) =>
      sendWhatsAppGraphMessage({
        phoneNumberId: '1415694178296038',
        accessToken: 'tok',
        apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
        payload: {
          messaging_product: 'whatsapp',
          to: i % 2 === 0 ? '+919353333945' : '919353333945',
          type: 'text',
          text: { body: `msg-${i}` }
        },
        options: {
          minIntervalMs: 0,
          fetchImpl: mockFetch,
          logger: silentLogger
        }
      })
    )
  );

  assert.equal(maxInFlight, 1);
  assert.deepEqual(sentOrder, ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6']);
  assert.equal(results.length, 6);
});

test('burst of 6 messages recovers when 2 hit Meta Pair Rate Limit (#131056) and HTTP 429', async () => {
  const attemptCounts = new Map();
  const delivered = [];

  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const text = body.text.body;
    const count = (attemptCounts.get(text) || 0) + 1;
    attemptCounts.set(text, count);

    // Simulate 5th message hitting #131056 twice and 6th hitting HTTP 429 once
    if (text === 'msg-5' && count <= 2) {
      return {
        ok: false,
        status: 400,
        headers: new Map(),
        async json() {
          return {
            error: {
              code: 131056,
              message: 'Pair rate limit hit',
              type: 'OAuthException',
              fbtrace_id: 'trace-pair-1'
            }
          };
        }
      };
    }

    if (text === 'msg-6' && count === 1) {
      return {
        ok: false,
        status: 429,
        headers: new Map(),
        async json() {
          return {
            error: {
              code: 130429,
              message: 'Throughput limit exceeded',
              fbtrace_id: 'trace-429'
            }
          };
        }
      };
    }

    delivered.push(text);
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      async json() {
        return { messages: [{ id: `wamid.${text}` }] };
      }
    };
  };

  const results = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((i) =>
      sendWhatsAppGraphMessage({
        phoneNumberId: '1415694178296038',
        accessToken: 'tok',
        apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
        payload: {
          messaging_product: 'whatsapp',
          to: '919353333945',
          type: 'text',
          text: { body: `msg-${i}` }
        },
        options: {
          minIntervalMs: 0,
          pairRetryDelaysMs: [5, 5, 5],
          retryDelaysMs: [5, 5, 5],
          fetchImpl: mockFetch,
          logger: silentLogger
        }
      })
    )
  );

  assert.equal(results.length, 6);
  assert.deepEqual(delivered, ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6']);
  assert.equal(attemptCounts.get('msg-5'), 3);
  assert.equal(attemptCounts.get('msg-6'), 2);
});

test('retries transient network errors (ECONNRESET) and 503 responses', async () => {
  let calls = 0;

  const mockFetch = async () => {
    calls++;
    if (calls === 1) {
      const err = new Error('fetch failed');
      err.code = 'ECONNRESET';
      throw err;
    }
    if (calls === 2) {
      return {
        ok: false,
        status: 503,
        headers: new Map(),
        async json() {
          return { error: { message: 'Service Unavailable' } };
        }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      async json() {
        return { messages: [{ id: 'wamid.recovered' }] };
      }
    };
  };

  const res = await sendWhatsAppGraphMessage({
    phoneNumberId: '1415694178296038',
    accessToken: 'tok',
    apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
    payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'hi' } },
    options: { minIntervalMs: 0, retryDelaysMs: [5, 5], pairRetryDelaysMs: [5, 5], fetchImpl: mockFetch, logger: silentLogger }
  });

  assert.equal(calls, 3);
  assert.equal(res.messages[0].id, 'wamid.recovered');
});

test('non-retryable client error (#131030) fails immediately and does not block subsequent queued messages', async () => {
  let callsMsg2 = 0;

  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.text.body === 'bad-2') {
      callsMsg2++;
      return {
        ok: false,
        status: 400,
        headers: new Map(),
        async json() {
          return {
            error: {
              code: 131030,
              message: 'Recipient phone number not in allowed list',
              fbtrace_id: 'trace-bad'
            }
          };
        }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      async json() {
        return { messages: [{ id: `wamid.${body.text.body}` }] };
      }
    };
  };

  const settled = await Promise.allSettled([
    sendWhatsAppGraphMessage({
      phoneNumberId: '1415694178296038',
      accessToken: 'tok',
      apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
      payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'ok-1' } },
      options: { minIntervalMs: 0, retryDelaysMs: [5, 5], pairRetryDelaysMs: [5, 5], fetchImpl: mockFetch, logger: silentLogger }
    }),
    sendWhatsAppGraphMessage({
      phoneNumberId: '1415694178296038',
      accessToken: 'tok',
      apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
      payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'bad-2' } },
      options: { minIntervalMs: 0, retryDelaysMs: [5, 5], pairRetryDelaysMs: [5, 5], fetchImpl: mockFetch, logger: silentLogger }
    }),
    sendWhatsAppGraphMessage({
      phoneNumberId: '1415694178296038',
      accessToken: 'tok',
      apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
      payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'ok-3' } },
      options: { minIntervalMs: 0, retryDelaysMs: [5, 5], pairRetryDelaysMs: [5, 5], fetchImpl: mockFetch, logger: silentLogger }
    })
  ]);

  assert.equal(callsMsg2, 1);
  assert.equal(settled[0].status, 'fulfilled');
  assert.equal(settled[1].status, 'rejected');
  assert.match(settled[1].reason.message, /#131030/);
  assert.equal(settled[2].status, 'fulfilled');
  assert.equal(isRetryableGraphError(400, { error: { code: 131030 } }).retryable, false);
});

test('different recipients execute concurrently without blocking each other', async () => {
  let concurrent = 0;
  let maxConcurrent = 0;

  const mockFetch = async () => {
    concurrent++;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    await new Promise((r) => setTimeout(r, 20));
    concurrent--;
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      async json() {
        return { messages: [{ id: 'wamid.parallel' }] };
      }
    };
  };

  await Promise.all([
    sendWhatsAppGraphMessage({
      phoneNumberId: '1415694178296038',
      accessToken: 'tok',
      apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
      payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'a' } },
      options: { minIntervalMs: 0, fetchImpl: mockFetch, logger: silentLogger }
    }),
    sendWhatsAppGraphMessage({
      phoneNumberId: '1415694178296038',
      accessToken: 'tok',
      apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
      payload: { messaging_product: 'whatsapp', to: '919886426278', type: 'text', text: { body: 'b' } },
      options: { minIntervalMs: 0, fetchImpl: mockFetch, logger: silentLogger }
    })
  ]);

  assert.equal(maxConcurrent, 2);
});

test('allowQueueFallback sets adaptive #131056 cooldown and throws RetryableWhatsAppDeliveryError instead of timing out HTTP', async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 400,
    headers: new Map(),
    async json() {
      return {
        error: {
          code: 131056,
          message: 'Pair rate limit hit',
          fbtrace_id: 'trace-pair-cooldown'
        }
      };
    }
  });

  await assert.rejects(
    () =>
      sendWhatsAppGraphMessage({
        phoneNumberId: '1415694178296038',
        accessToken: 'tok',
        apiUrl: 'https://graph.facebook.com/v22.0/1415694178296038/messages',
        payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'burst-5' } },
        options: {
          minIntervalMs: 0,
          pairCooldownMs: 6500,
          pairRetryDelaysMs: [6500, 7000],
          maxInlineWaitMs: 3000,
          allowQueueFallback: true,
          fetchImpl: mockFetch,
          logger: silentLogger
        }
      }),
    (err) => err instanceof RetryableWhatsAppDeliveryError && err.isRetryable === true && err.isPairLimit === true && err.retryAfterMs >= 6500
  );

  const pairKey = getPairQueueKey('1415694178296038', '919353333945');
  assert.ok(getPairNextAllowedAt(pairKey) > Date.now() + 3000);
});

test('processOutboundRetryJob delivers queued pending message, updates DB to sent, and emits socket updates', async (t) => {
  const origFindByIdAndUpdate = Message.findByIdAndUpdate;
  t.after(() => {
    Message.findByIdAndUpdate = origFindByIdAndUpdate;
  });

  let updatedPayload = null;
  Message.findByIdAndUpdate = (_id, update) => {
    updatedPayload = update.$set;
    return {
      lean: async () => ({
        _id: 'msg_queued_1',
        sender_number: '+91 98864 26278',
        recipient_number: '919353333945',
        contact_id: 'contact_1',
        content: 'Queued message 5',
        message_type: 'text',
        direction: 'outbound',
        user_id: 'user_1',
        ...updatedPayload
      })
    };
  };

  const emitted = [];
  const mockIo = {
    emit(event, data) {
      emitted.push({ event, data });
    }
  };

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    headers: new Map(),
    async json() {
      return { messages: [{ id: 'wamid.queued_delivered_5' }] };
    }
  });

  const res = await processOutboundRetryJob(
    {
      messageId: 'msg_queued_1',
      phoneNumberId: '1415694178296038',
      accessToken: 'tok',
      whatsappPhoneNumberId: 'wpn_1',
      payload: { messaging_product: 'whatsapp', to: '919353333945', type: 'text', text: { body: 'Queued message 5' } }
    },
    { io: mockIo, fetchImpl: mockFetch, minIntervalMs: 0, pairCooldownMs: 0 }
  );

  assert.equal(res.waMessageId, 'wamid.queued_delivered_5');
  assert.equal(updatedPayload.delivery_status, 'sent');
  assert.equal(updatedPayload.wa_status, 'sent');
  assert.equal(emitted.some((e) => e.event === 'whatsapp:status' && e.data.wa_status === 'sent'), true);
  assert.equal(emitted.some((e) => e.event === 'whatsapp:message' && e.data.wa_message_id === 'wamid.queued_delivered_5'), true);
});
