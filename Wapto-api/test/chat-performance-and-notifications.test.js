import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import BusinessAPIProvider from '../services/whatsapp/providers/business-api.provider.js';
import db from '../models/index.js';

const { Message, Contact } = db;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '../../Wapto-frontend');

test('BusinessAPIProvider.getRecentChats uses 2 batch aggregations (no N+1 findOne) and merges +/- variants', async (t) => {
  const originalAggregate = Message.aggregate;
  const originalFindOne = Message.findOne;
  const originalDistinct = Message.distinct;

  let aggregateCalls = 0;
  let findOneCalls = 0;

  t.after(() => {
    Message.aggregate = originalAggregate;
    Message.findOne = originalFindOne;
    Message.distinct = originalDistinct;
  });

  Message.findOne = () => {
    findOneCalls++;
    throw new Error('getRecentChats should not trigger N+1 Message.findOne queries');
  };
  Message.distinct = () => {
    throw new Error('getRecentChats should not trigger Message.distinct queries');
  };

  Message.aggregate = async (pipeline) => {
    aggregateCalls++;
    const match = pipeline?.[0]?.$match || {};
    if (Array.isArray(match.sender_number?.$in)) {
      // Outbound latest messages (including own number echo which must be excluded and a variant of customer 1)
      return [
        {
          _id: '+919353333945',
          doc: {
            _id: '690000000000000000000001',
            content: 'Older outbound',
            message_type: 'text',
            file_url: null,
            direction: 'outbound',
            from_me: true,
            wa_timestamp: new Date('2026-12-10T10:00:00Z'),
            is_seen: true,
            read_status: 'read'
          }
        },
        {
          _id: '919886426278',
          doc: {
            _id: '690000000000000000000099',
            content: 'Self echo should be ignored',
            message_type: 'text',
            file_url: null,
            direction: 'outbound',
            from_me: true,
            wa_timestamp: new Date('2026-12-10T12:00:00Z'),
            is_seen: true,
            read_status: 'read'
          }
        }
      ];
    }
    // Inbound latest messages (newer inbound for 919353333945 + customer 2)
    return [
      {
        _id: '919353333945',
        doc: {
          _id: '690000000000000000000002',
          content: 'Newer inbound',
          message_type: 'text',
          file_url: null,
          direction: 'inbound',
          from_me: false,
          wa_timestamp: new Date('2026-12-10T11:00:00Z'),
          is_seen: false,
          read_status: 'unread'
        }
      },
      {
        _id: '919535046200',
        doc: {
          _id: '690000000000000000000003',
          content: 'Customer two',
          message_type: 'text',
          file_url: null,
          direction: 'inbound',
          from_me: false,
          wa_timestamp: new Date('2026-12-10T11:30:00Z'),
          is_seen: false,
          read_status: 'unread'
        }
      }
    ];
  };

  const provider = new BusinessAPIProvider();
  const chats = await provider.getRecentChats('user_1', {
    registred_phone_number: '+91 98864 26278',
    display_phone_number: '+91 98864 26278'
  });

  assert.equal(aggregateCalls, 2);
  assert.equal(findOneCalls, 0);
  assert.equal(chats.length, 2);
  assert.equal(chats[0].contact.number, '919535046200');
  assert.equal(chats[1].lastMessage.content, 'Newer inbound');
});

test('BusinessAPIProvider.getMessages avoids extra lastInbound DB query when unfiltered and preserves 24h can_chat', async (t) => {
  const originalContactFindOne = Contact.findOne;
  const originalMessageFind = Message.find;
  const originalMessageFindOne = Message.findOne;

  let messageFindOneCalls = 0;
  let capturedTemplateSelect = null;

  t.after(() => {
    Contact.findOne = originalContactFindOne;
    Message.find = originalMessageFind;
    Message.findOne = originalMessageFindOne;
  });

  Contact.findOne = async () => ({ _id: 'contact_abc', phone_number: '919353333945' });

  Message.findOne = () => {
    messageFindOneCalls++;
    throw new Error('Unfiltered getMessages should not issue an extra lastInbound Message.findOne');
  };

  const recentInboundTime = new Date(Date.now() - 60 * 60 * 1000);
  const chain = {
    sort() { return this; },
    populate(arg) {
      if (arg && typeof arg === 'object' && arg.path === 'template_id') {
        capturedTemplateSelect = arg.select;
      }
      return this;
    },
    lean: async () => [
      {
        _id: 'msg_1',
        sender_number: '919353333945',
        recipient_number: '919886426278',
        direction: 'inbound',
        wa_timestamp: recentInboundTime,
        content: 'Hi'
      }
    ]
  };
  Message.find = () => chain;

  const provider = new BusinessAPIProvider();
  const messages = await provider.getMessages('user_1', '919353333945', {
    display_phone_number: '+91 98864 26278',
    registred_phone_number: '+91 98864 26278'
  });

  assert.equal(messageFindOneCalls, 0);
  assert.ok(capturedTemplateSelect && capturedTemplateSelect.includes('template_name'));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].can_chat, true);
  assert.equal(messages[0].contact_id, 'contact_abc');
});

test('All notification tone files defined in notifications.ts exist on disk (no 404 audio)', () => {
  const notifTs = fs.readFileSync(path.join(FRONTEND_DIR, 'src/constants/notifications.ts'), 'utf8');
  const fileMatches = [...notifTs.matchAll(/file:\s*"([^"]+)"/g)].map((m) => m[1]);

  assert.ok(fileMatches.length >= 10, 'Expected notification tone list');
  for (const relUrl of fileMatches) {
    const absPath = path.join(FRONTEND_DIR, 'public', relUrl.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(absPath), `Missing sound asset on disk: ${absPath}`);
  }
});
