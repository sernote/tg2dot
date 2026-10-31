import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { webcrypto, createHash } from 'node:crypto';
import { SCHEMA } from '../../tgcloud/lib/schema-init.js';
import { initializeUx } from '../../tgcloud/lib/ux-schema.js';
import { canonicalJson, compilePayload } from '../../tgcloud/lib/ux-contract.js';
import { projectQuestionContent } from '../../tgcloud/lib/ux-rich.js';
import { createRuntime } from '../../tgcloud/lib/dotBridge.js';
export const T = 1792926000;
export const binding = {
  owner_id: 'owner-a',
  bot_id: 90001,
  chat_id: 10001,
  sender_id: 10001
};
export const route = {
  kind: 'topic',
  thread_id: 7
};
export const content = (strong = true, text = 'Answer') => ({
  kind: 'rich',
  blocks: [{
    type: 'paragraph',
    text: strong ? [{
      type: 'strong',
      children: [{
        type: 'text',
        text
      }]
    }] : [{
      type: 'text',
      text
    }]
  }]
});
class BotApiError extends Error {
  constructor() {
    super('private');
    this.code = 403;
  }
}
export async function fixture(t, {
  richSupported = true,
  mode,
  wrapDb
} = {}) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  for (const s of SCHEMA) sql.exec(s.sql);
  sql.prepare('INSERT INTO dot_bridge_config VALUES(1,?,?,?,?,1)').run(...Object.values(binding));
  const raw = {
    async get(q, p = {}) {
      return sql.prepare(q).get(p) ?? null;
    },
    async all(q, p = {}) {
      return sql.prepare(q).all(p);
    },
    async run(q, p = {}) {
      return {
        rowsAffected: Number(sql.prepare(q).run(p).changes)
      };
    }
  };
  const db = wrapDb ? wrapDb(raw) : raw,
    calls = [];
  const invoke = async (method, p) => {
    calls.push({
      method,
      p
    });
    if (method === 'getMe') return {
      id: 90001,
      is_bot: true
    };
    if (mode === 'timeout') throw Error('timeout');
    if (mode === 'reject') throw new BotApiError();
    return {
      message_id: p.message_id ?? 900,
      date: T,
      chat: {
        id: 10001,
        type: 'private'
      },
      ...(p.message_thread_id ? {
        message_thread_id: p.message_thread_id
      } : {}),
      ...(p.rich_message ? {
        rich_message: mode === 'malformed' ? {
          blocks: []
        } : {
          blocks: p.rich_message.blocks
        }
      } : {
        text: p.text
      })
    };
  };
  const api = Object.fromEntries(['getMe', 'sendMessage', 'sendRichMessage', 'editMessageText'].map(m => [m, p => invoke(m, p)]));
  const ctx = {
    contract: 'dot-bridge-management-v1',
    owner_id: 'owner-a',
    bot_id: 90001
  };
  assert.equal((await initializeUx({
    db,
    api
  }, ctx)).ok, true);
  sql.exec(`UPDATE dot_bridge_ux_config SET enabled=1,question_admission_enabled=1,topic_activation_at=${T - 1}`);
  sql.prepare('INSERT INTO dot_bridge_topics(thread_id,topic_key,owner_id,bot_id,chat_id,name,state,created_at,updated_at,lifecycle_message_id,name_updated_at,name_message_id) VALUES(?,?,?,?,?,?,?,?,?,201,1,201)').run(7, 'telegram_topic_7', 'owner-a', 90001, 10001, 'Inbox', 'open', T * 1000, T * 1000);
  const update = {
    update_id: 501,
    message: {
      message_id: 701,
      date: T,
      chat: {
        id: 10001,
        type: 'private'
      },
      from: {
        id: 10001,
        is_bot: false
      },
      message_thread_id: 7,
      is_topic_message: true,
      text: 'Hello'
    }
  };
  sql.prepare("INSERT INTO dot_bridge_ux_inbox(update_id,payload_json,payload_sha256,state,created_at,accepted_at) VALUES(?,?,?,'accepted',?,1)").run(501, canonicalJson({
    v: 2,
    update,
    route,
    choice: null
  }), 'a'.repeat(64), T * 1000);
  const proof = {
    v: 2,
    ...Object.fromEntries(Object.entries(binding).filter(([k]) => k !== 'owner_id')),
    message_id: 701,
    update_id: 501,
    message_date: T,
    received_at: T,
    text_sha256: createHash('sha256').update('Hello').digest('hex'),
    route,
    source: {
      kind: 'message'
    }
  };
  const runtime = createRuntime({
    db,
    api,
    BotApiError,
    crypto: webcrypto,
    now: () => T * 1000,
    richSupported
  });
  calls.length = 0;
  const call = async (operation = 'reply', c = content(), changes = {}) => {
    const payload = {
      v: 2,
      operation,
      request_key: operation === 'notify' ? 'fixed' : '90001:501',
      route,
      reply_message_id: operation === 'notify' ? null : operation === 'complete' ? 900 : 701,
      content: c,
      question: null,
      ...changes
    };
    if(payload.question)payload.content=projectQuestionContent(payload.content);
    const compiled = await compilePayload(payload);
    return runtime({
      operation,
      args: {
        payload,
        payload_sha256: compiled.payload_sha256
      }
    }, operation === 'notify' ? ctx : {
      ...ctx,
      receipt_proof: proof
    });
  };
  return {
    sql,
    db,
    api,
    calls,
    call,
    runtime,
    ctx,
    proof
  };
}
