import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers/ux-outbound-fixture.mjs';

// Characterization only: SDK fulfillment is simulated, not proof of live delivery.
// The evidence gap must not be fixed by relaxing verification or enabling retry.
const plainReply = f => f.runtime({ operation: 'reply', args: { text: 'Answer' } },
  { ...f.ctx, receipt_proof: f.proof });
const evidence = row => ({ state: row.state, result_code: row.result_code,
  telegram_message_id: row.telegram_message_id, telegram_http_status: row.telegram_http_status,
  rejection_reason: row.rejection_reason });
const ambiguous = { state: 'ambiguous', result_code: 'telegram_response_uncertain',
  telegram_message_id: null, telegram_http_status: null, rejection_reason: null };

for (const [name, change] of [
  ['missing ID', m => { delete m.message_id; }],
  ['string ID', m => { m.message_id = '900'; }],
  ['wrong chat ID', m => { m.chat.id = 20002; }],
  ['wrong chat type', m => { m.chat.type = 'group'; }],
  ['missing thread', m => { delete m.message_thread_id; }],
  ['wrong thread', m => { m.message_thread_id = 8; }],
  ['changed text', m => { m.text += '!'; }],
  ['wrong supplied reply target', m => { m.reply_to_message = { message_id: 702 }; }],
  ['null supplied reply target', m => { m.reply_to_message = null; }],
]) test(`native fulfilled plain reply with ${name} loses distinguishing evidence and remains fenced`, async t => {
  const f = await fixture(t), send = f.api.sendMessage;
  let candidate;
  f.api.sendMessage = async p => { candidate = await send(p); change(candidate); return candidate; };
  const result = await plainReply(f);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.automatic_retry_allowed, false);
  assert.equal(result.telegram_message_id, null);
  assert.deepEqual(evidence(f.sql.prepare('SELECT * FROM dot_bridge_attempts').get()), ambiguous);
  assert.equal((await plainReply(f)).replayed, true);
  assert.equal(f.calls.filter(c => c.method === 'sendMessage').length, 1);
  if (!['missing ID', 'string ID'].includes(name)) assert.equal(candidate.message_id, 900);
});

test('unclassified native SDK BotApiError persists exactly the same evidence as fulfilled response mismatch', async t => {
  const f = await fixture(t, { mode: 'reject' }), send = f.api.sendMessage;
  f.api.sendMessage = async p => {
    try { return await send(p); } catch (error) { error.code = 500; throw error; }
  };
  assert.equal((await plainReply(f)).status, 'ambiguous');
  assert.deepEqual(evidence(f.sql.prepare('SELECT * FROM dot_bridge_attempts').get()), ambiguous);
  assert.equal((await plainReply(f)).replayed, true);
  assert.equal(f.calls.filter(c => c.method === 'sendMessage').length, 1);
});

test('matching native plain response confirms ID even when optional reply target evidence is absent', async t => {
  const f = await fixture(t);
  const result = await plainReply(f);
  assert.equal(result.status, 'sent');
  assert.equal(result.telegram_message_id, 900);
  assert.equal(f.calls.filter(c => c.method === 'sendMessage').length, 1);
});
