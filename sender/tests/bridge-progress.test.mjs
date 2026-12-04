import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { database } from './helpers/database.mjs';
import { handleMcp } from '../lib/probe.mjs';
const token = '0:' + 'synthetic'.repeat(5), secret = 'synthetic_webhook_secret_0123456789abcdef';
const receiverUrl = 'https://receiver.example.com/telegram/webhook';
const now = Math.floor(Date.now() / 1000);
function receipt(changes = {}) {
  const proof = { v: 1, bot_id: 90001, chat_id: 10001, sender_id: 10001, message_id: 701, update_id: 501, message_date: now, received_at: now, text_sha256: createHash('sha256').update('hello').digest('hex'), ...changes };
  const encoded = Buffer.from(JSON.stringify(proof)).toString('base64url');
  return encoded + '.' + createHmac('sha256', secret).update('telegram-bridge-receipt-v1.' + encoded).digest('base64url');
}
function fixture(t, failure, hooks = {}) {
  const f = database(); t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO probe_owner VALUES (1,?)').run('owner-a');
  f.sql.prepare('INSERT INTO telegram_binding VALUES (1,?,?,?,?,?,?,?,?)').run('owner-a', 90001, 10001, 10001, 700, 500, '90001:500', now);
  f.sql.prepare('INSERT INTO telegram_bridge_config VALUES (1,?,?,?,?)').run('owner-a', receiverUrl, createHash('sha256').update(secret).digest('hex'), now);
  let time = now * 1000;
  const calls = [];
  const fetcher = async (url, options) => {
    const method = url.split('/').at(-1), body = JSON.parse(options.body); calls.push({ method, body });
    assert.equal(options.redirect, 'manual');
    await hooks.beforeRequest?.(method, body);
    if (failure === method) throw Error('not exposed ' + token);
    if (method === 'getMe') return Response.json({ ok: true, result: { id: 90001, is_bot: true } });
    if (['setMessageReaction', 'sendMessageDraft', 'sendChatAction'].includes(method)) return Response.json({ ok: true, result: true });
    if (['sendMessage', 'editMessageText'].includes(method)) return Response.json({ ok: true, result: { message_id: 702, chat: { id: 10001, type: 'private' }, text: body.text } });
    throw Error('unexpected method ' + method);
  };
  return { ...f, calls, tick: ms => { time += ms; }, call: async (name, args = { receipt: receipt() }, user = 'owner-a') => {
    const response = await handleMcp(new Request('https://example.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...(user ? { 'oai-authenticated-user-id': user } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), { DB: hooks.wrapDb?.(f.DB) ?? f.DB, TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret }, { bridge: { fetcher, receiverUrl, now: () => time } });
    return { status: response.status, body: await response.json() };
  } };
}
const data = r => r.body.result?.structuredContent;
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
test('post-read begin overlaps reaction and draft only after identity is verified, and holds the lease until both finish', async t => {
  const identity = Promise.withResolvers(), reaction = Promise.withResolvers(), draft = Promise.withResolvers();
  const f = fixture(t, null, { beforeRequest: method => ({ getMe: identity.promise, setMessageReaction: reaction.promise, sendMessageDraft: draft.promise })[method] });
  let settled = false;
  const pending = f.call('telegram_response_status',{action:'begin',receipt:receipt()}).then(value => { settled = true; return value; });
  t.after(async () => { identity.resolve(); reaction.resolve(); draft.resolve(); await pending; });
  await nextTurn();
  assert.deepEqual(f.calls.map(c => c.method), ['getMe']);
  identity.resolve();
  await nextTurn();
  assert.deepEqual(f.calls.map(c => c.method), ['getMe', 'setMessageReaction', 'sendMessageDraft']);
  assert.equal(settled, false);
  draft.resolve();
  await nextTurn();
  assert.equal(settled, false);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n, 1);
  assert.equal(data(await f.call('telegram_reply_to_bridge', { receipt: receipt(), text: 'Answer' }))?.code, 'bridge_operation_in_progress');
  reaction.resolve();
  assert.equal(data(await pending)?.ok, true);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n, 0);
});
test('ambiguous reaction is recorded independently of a successful draft and cannot be repeated', async t => {
  const f = fixture(t, 'setMessageReaction');
  const first = data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}));
  assert.equal(first.read_indication, 'ambiguous');
  assert.equal(first.thinking, 'sent');
  assert.equal(first.ok, false);
  const count = f.calls.length;
  const repeated = data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}));
  assert.equal(repeated.replayed, true);
  assert.equal(repeated.read_indication, 'ambiguous');
  assert.equal(f.calls.length, count);
});
test('reaction storage failure waits for the outstanding draft before releasing the operation lease', async t => {
  const draft = Promise.withResolvers();
  const f = fixture(t, null, {
    beforeRequest: method => method === 'sendMessageDraft' ? draft.promise : undefined,
    wrapDb: db => ({ prepare(query) {
      const statement = db.prepare(query);
      if (!query.startsWith('UPDATE telegram_bridge_progress SET reaction_state=')) return statement;
      return { bind: () => ({ run: async () => { throw Error('storage unavailable'); } }) };
    } }),
  });
  let settled = false;
  const pending = f.call('telegram_response_status',{action:'begin',receipt:receipt()}).then(value => { settled = true; return value; });
  t.after(async () => { draft.resolve(); await pending; });
  await nextTurn();
  assert.equal(f.calls.some(c => c.method === 'sendMessageDraft'), true);
  assert.equal(settled, false);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n, 1);
  draft.resolve();
  assert.equal(data(await pending)?.code, 'bridge_storage_unavailable');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n, 0);
  const calls = f.calls.length;
  assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}))?.replayed, true);
  assert.equal(f.calls.length, calls);
});
test('failed identity verification makes no reaction or draft requests', async t => {
  const f = fixture(t, 'getMe');
  assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}))?.ok, false);
  assert.deepEqual(f.calls.map(c => c.method), ['getMe']);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_progress').get().n, 0);
});
test('ambiguous draft preserves the confirmed reaction and cannot repeat either request', async t => {
  const f = fixture(t, 'sendMessageDraft');
  const first = data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}));
  assert.equal(first.read_indication, 'sent');
  assert.equal(first.thinking, 'ambiguous');
  const calls = f.calls.length;
  assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}))?.replayed, true);
  assert.equal(f.calls.length, calls);
});
test('post-read begin sets one bound reaction and one ephemeral draft without consuming reply slot', async t => {
  const f = fixture(t);
  assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}))?.ok, true);
  assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}))?.replayed, true);
  const reactions = f.calls.filter(c => c.method === 'setMessageReaction');
  assert.deepEqual(reactions.map(c => c.body), [{ chat_id: 10001, message_id: 701, reaction: [{ type: 'emoji', emoji: '👀' }], is_big: false }]);
  const drafts = f.calls.filter(c => c.method === 'sendMessageDraft');
  assert.equal(drafts.length, 1); assert.equal(drafts[0].body.chat_id, 10001); assert.equal(drafts[0].body.text, ''); assert.ok(drafts[0].body.draft_id > 0); assert.ok(!('can_stop' in drafts[0].body));
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_outbox').get().n, 0);
  const sent = data(await f.call('telegram_reply_to_bridge', { receipt: receipt(), text: 'Answer' })); assert.equal(sent.status, 'sent');
});
test('progress renewal requires begin, is rate bounded, and stops after final attempt', async t => {
  const f = fixture(t);
  assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt()}))?.code, 'response_not_started');
  await f.call('telegram_response_status',{action:'begin',receipt:receipt()});
  const count = f.calls.length; await f.call('telegram_response_status',{action:'keep',receipt:receipt()}); assert.equal(f.calls.length, count);
  f.tick(21_000); assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt()}))?.ok, true);
  assert.equal(f.calls.filter(c => c.method === 'sendMessageDraft').length, 2);
  await f.call('telegram_reply_to_bridge', { receipt: receipt(), text: 'Answer' });
  const after = f.calls.length; f.tick(21_000);
  assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt()}))?.code, 'response_already_finished'); assert.equal(f.calls.length, after);
});
test('progress rejects anonymous, wrong owners, destinations and invalid receipts', async t => {
  const f = fixture(t);
  for (const user of [null, 'other']) assert.equal((await f.call('telegram_response_status', {action:'begin', receipt: receipt() }, user)).status, user ? 403 : 401);
  assert.equal((await f.call('telegram_response_status', {action:'begin', receipt: receipt(), chat_id: 10002 })).body.error.code, -32602);
  assert.equal(data(await f.call('telegram_response_status', {action:'begin', receipt: receipt({ chat_id: 10002 }) }))?.ok, false);
  assert.equal(f.calls.length, 0);
});
test('completion can edit only the already-sent bridge reply once, without a new message', async t => {
  const f = fixture(t);
  assert.equal(data(await f.call('telegram_complete_bridge_request', { receipt: receipt(), text: 'Done' }))?.code, 'confirmed_reply_required');
  await f.call('telegram_reply_to_bridge', { receipt: receipt(), text: 'Working' });
  const args = { receipt: receipt(), text: 'Completed the requested work' };
  assert.equal(data(await f.call('telegram_complete_bridge_request', args))?.status, 'sent');
  assert.equal(data(await f.call('telegram_complete_bridge_request', args))?.replayed, true);
  assert.equal(f.calls.filter(c => c.method === 'sendMessage').length, 1);
  assert.deepEqual(f.calls.filter(c => c.method === 'editMessageText').map(c => c.body), [{ chat_id: 10001, message_id: 702, text: args.text, link_preview_options: { is_disabled: true } }]);
  assert.equal(data(await f.call('telegram_complete_bridge_request', { ...args, text: 'Another change' }))?.code, 'completion_already_attempted_with_other_text');
});
test('ambiguous completion edits cannot be automatically retried or changed', async t => {
  const f = fixture(t, 'editMessageText');
  await f.call('telegram_reply_to_bridge', { receipt: receipt(), text: 'Working' });
  const args = { receipt: receipt(), text: 'Done' };
  assert.equal(data(await f.call('telegram_complete_bridge_request', args))?.status, 'ambiguous');
  await f.call('telegram_complete_bridge_request', args);
  assert.equal(f.calls.filter(c => c.method === 'editMessageText').length, 1);
});

test('agent draft shows useful plain text and omitted keepalive preserves it', async t => {
  const f = fixture(t), text = 'I found the relevant result and am checking one detail.';
  assert.equal(data(await f.call('telegram_response_status', {action:'begin', receipt: receipt(), text }))?.ok, true);
  f.tick(21_000);
  assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt()}))?.ok, true);
  const drafts = f.calls.filter(c => c.method === 'sendMessageDraft');
  assert.deepEqual(drafts.map(c => c.body.text), [text, text]);
  assert.ok(drafts.every(c => !('parse_mode' in c.body) && !('can_stop' in c.body) && c.body.draft_id === 701));
  assert.equal(f.sql.prepare('SELECT last_draft_text FROM telegram_bridge_progress').get().last_draft_text, text);
});
test('agent draft updates after throttle window and never overwrites while throttled', async t => {
  const f = fixture(t);await f.call('telegram_response_status', {action:'begin', receipt: receipt(), text: 'First result.' });
  const count = f.calls.length;
  assert.equal(data(await f.call('telegram_response_status', {action:'keep', receipt: receipt(), text: 'Second result.' }))?.replayed, true);
  assert.equal(f.calls.length, count);
  assert.equal(f.sql.prepare('SELECT last_draft_text FROM telegram_bridge_progress').get().last_draft_text, 'First result.');
  f.tick(16_000);await f.call('telegram_response_status', {action:'keep', receipt: receipt(), text: 'Second result.' });
  f.tick(16_000);await f.call('telegram_response_status',{action:'keep',receipt:receipt()});
  assert.deepEqual(f.calls.filter(c => c.method === 'sendMessageDraft').map(c => c.body.text), ['First result.', 'Second result.', 'Second result.']);
});
test('agent draft input rejects invalid text and formatting/destination selectors', async t => {
  const f = fixture(t);
  for (const action of ['begin','keep']) for (const extra of [{text:null},{text:42},{text:'x'.repeat(4001)},{text:'Valid',parse_mode:'HTML'},{text:'Valid',chat_id:10002}]) {
    assert.equal((await f.call('telegram_response_status', {action, receipt:receipt(), ...extra})).body.error?.code, -32602);
  }
  assert.equal(f.calls.length,0);
});
test('agent draft accepts empty text and maximum-length plain Unicode text', async t => {
  const f=fixture(t);assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt(),text:''}))?.ok,true);
  f.tick(16_000);assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt(),text:'я'.repeat(4000)}))?.ok,true);
  assert.equal(f.calls.filter(c=>c.method==='sendMessageDraft').at(-1).body.text.length,4000);
});
test('ambiguous initial draft cannot be retried through keepalive', async t => {
  const f=fixture(t,'sendMessageDraft');await f.call('telegram_response_status',{action:'begin',receipt:receipt(),text:'Checking the result.'});
  const count=f.calls.length;f.tick(21_000);
  const result=data(await f.call('telegram_response_status',{action:'keep',receipt:receipt(),text:'Changed'}));
  assert.equal(result?.code,'draft_outcome_uncertain');assert.equal(result?.automatic_retry_allowed,false);
  assert.equal(f.calls.length,count);assert.equal(f.sql.prepare('SELECT last_draft_text FROM telegram_bridge_progress').get().last_draft_text,'');
});
test('failed refresh preserves last confirmed text and prevents later refresh attempts', async t => {
  let drafts=0;const f=fixture(t,null,{beforeRequest:method=>{if(method==='sendMessageDraft' && ++drafts===2)throw Error('network uncertain');}});
  await f.call('telegram_response_status',{action:'begin',receipt:receipt(),text:'Confirmed partial answer.'});
  f.tick(21_000);assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt(),text:'Unconfirmed update.'}))?.thinking,'ambiguous');
  assert.equal(f.sql.prepare('SELECT last_draft_text FROM telegram_bridge_progress').get().last_draft_text,'Confirmed partial answer.');
  const count=f.calls.length;f.tick(21_000);assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt()}))?.code,'draft_outcome_uncertain');assert.equal(f.calls.length,count);
  assert.equal(data(await f.call('telegram_reply_to_bridge',{receipt:receipt(),text:'Final answer.'}))?.status,'sent');
});
test('agent text draft cannot renew after final attempt or 30-minute limit', async t => {
  for(const terminal of ['final','expiry']){
    const f=fixture(t);await f.call('telegram_response_status',{action:'begin',receipt:receipt(),text:'Working on the result.'});
    if(terminal==='final')await f.call('telegram_reply_to_bridge',{receipt:receipt(),text:'Done.'});else f.tick(1_800_001);
    const count=f.calls.length;assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt(),text:'Do not send'}))?.code,terminal==='final'?'response_already_finished':'response_activity_expired');assert.equal(f.calls.length,count);
  }
});
test('existing bridge results include bounded sender timing without extra requests',async t=>{
  const f=fixture(t);const result=data(await f.call('telegram_response_status',{action:'begin',receipt:receipt()}));
  assert.ok(Number.isSafeInteger(result?.timing?.started_at_ms));
  assert.ok(Number.isSafeInteger(result?.timing?.finished_at_ms));
  assert.ok(result.timing.processing_ms>=0);
  assert.equal(result.timing.scope,'sender_tool_only');
  assert.deepEqual(f.calls.map(c=>c.method),['getMe','setMessageReaction','sendMessageDraft']);
});
test('all non-confirmed draft states stop renewal before networking',async t=>{
  for(const state of ['sending','rejected','ambiguous','not_started']){
    const f=fixture(t);await f.call('telegram_response_status',{action:'begin',receipt:receipt(),text:'Last confirmed.'});
    f.sql.prepare('UPDATE telegram_bridge_progress SET draft_state=?').run(state);f.tick(21_000);
    const count=f.calls.length;const result=data(await f.call('telegram_response_status',{action:'keep',receipt:receipt(),text:'Do not retry'}));
    assert.equal(result.code,'draft_outcome_uncertain');assert.equal(result.automatic_retry_allowed,false);assert.equal(f.calls.length,count);
  }
});
test('draft confirmation storage failure locks refresh but permits final reply',async t=>{
  const f=fixture(t,null,{wrapDb:db=>({prepare(query){
    if(query.startsWith('UPDATE telegram_bridge_progress SET draft_state=?,last_draft_text='))return {bind:()=>({run:async()=>{throw Error('storage acknowledgement lost');}})};
    return db.prepare(query);
  }})});
  assert.equal(data(await f.call('telegram_response_status',{action:'begin',receipt:receipt(),text:'Unconfirmed in storage.'}))?.code,'bridge_storage_unavailable');
  assert.equal(f.sql.prepare('SELECT draft_state FROM telegram_bridge_progress').get().draft_state,'sending');
  f.tick(21_000);const count=f.calls.length;assert.equal(data(await f.call('telegram_response_status',{action:'keep',receipt:receipt()}))?.code,'draft_outcome_uncertain');assert.equal(f.calls.length,count);
  assert.equal(data(await f.call('telegram_reply_to_bridge',{receipt:receipt(),text:'Final answer.'}))?.status,'sent');
});
