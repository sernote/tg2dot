import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import * as bridge from '../lib/telegram-bridge.mjs';
const secret = 'fixture_secret', bound = { bot_id: 90001, chat_id: 10001, sender_id: 10001 };
const proof = v => ({ v, ...bound, message_id: 701, update_id: 501, message_date: Math.floor(Date.now() / 1000), received_at: Math.floor(Date.now() / 1000), text_sha256: 'a'.repeat(64), ...(v === 2 ? { route: { kind: 'topic', thread_id: 7 }, source: { kind: 'message' } } : {}) });
const signed = p => { const e = Buffer.from(JSON.stringify(p)).toString('base64url'); return e + '.' + createHmac('sha256', secret).update(`telegram-bridge-receipt-v${p.v}.` + e).digest('base64url'); };
test('dual receipt verifier preserves exact v1/v2 fields, rejects route omission/tampering and source smuggling', () => { assert.equal(typeof bridge.verifyBridgeReceipt, 'function'); for (const v of [1, 2]) {
  const p = proof(v);
  assert.deepEqual(bridge.verifyBridgeReceipt(signed(p), secret, bound), p);
} for (const mutate of [p => delete p.route, p => p.route.thread_id = 0, p => p.source.extra = true, p => p.extra = true]) {
  const p = proof(2);
  mutate(p);
  assert.throws(() => bridge.verifyBridgeReceipt(signed(p), secret, bound));
} const a = signed(proof(2)).split('.'), p = proof(2); p.route.thread_id = 8; assert.throws(() => bridge.verifyBridgeReceipt(Buffer.from(JSON.stringify(p)).toString('base64url') + '.' + a[1], secret, bound)); });
