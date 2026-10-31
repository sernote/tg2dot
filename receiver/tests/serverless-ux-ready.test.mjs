import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import * as receiver from '../worker/index.js';
import { eventLifecycle, armReceiver, readBridgeMessage } from '../worker/lib/callback.mjs';
import { database } from './helpers/database.mjs';

const secret = 'fixture_only_ux_readiness_secret_abcdefghijklmnopqrstuvwxyz';
const T = 1_790_800_001;
const nonce = 'fresh_ux_readiness_nonce_0123456789_abcdef';
const delivery = { mode: 'webhook', url: 'https://callback.example.com/existing', secret: 'whsec_' + Buffer.alloc(32, 7).toString('base64') };
const request = (args = { nonce }, token = secret, path = '/bridge/serverless/ux-ready') => new Request('https://receiver.test' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': token }, body: JSON.stringify(args),
});
const ready = (...args) => {
  assert.equal(typeof receiver.handleServerlessUxReady, 'function', 'The fixed authenticated UX readiness endpoint must exist');
  return receiver.handleServerlessUxReady(...args);
};
async function fixture(t, { registered = true, at = T } = {}) {
  const f = database(); t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO receiver_owner VALUES(1,?,?,1)').run('existing-owner', at - 1);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Cloudflare');
  Object.defineProperty(globalThis, 'Cloudflare', { value: { compatibilityFlags: { global_fetch_strictly_public: true } }, configurable: true });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'Cloudflare', previous); else delete globalThis.Cloudflare; });
  let now = at * 1000; const calls = [];
  const events = { now: () => now, fetcher: async (url, options) => {
    assert.equal(url, delivery.url); const body = JSON.parse(options.body);
    if (body.type === 'verification') return Response.json({ challenge: body.challenge });
    calls.push(body); return new Response(null, { status: 204 });
  } };
  const ctx = { ...events, db: f.DB, userId: 'existing-owner', webhookSecret: secret };
  const sub = (await eventLifecycle('events/subscribe', { name: 'telegram.message', arguments: {}, delivery }, ctx)).value;
  assert.ok(sub?.id); assert.equal((await armReceiver({ activate_approved: true }, ctx)).ok, true);
  const register = () => eventLifecycle('events/subscribe', { name: 'telegram.choice', arguments: {}, delivery }, ctx);
  if (registered) { const registeredChoice = (await register()).value; assert.ok(registeredChoice?.id); assert.notEqual(registeredChoice.id, sub.id); }
  return { ...f, events, ctx, sub, register, calls, env: { DB: f.DB, TELEGRAM_WEBHOOK_SECRET: secret }, options: { ...events, publicMode: true }, tick: ms => { now += ms; } };
}
async function assertFailure(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('X-Dot-Serverless-Ux-Readiness'), null);
  assert.equal(response.headers.get('X-Dot-Serverless-Readiness'), null);
  assert.deepEqual(await response.json(), { v: 2, ready: false });
}
async function assertCompatible(response, choice = true, challenge = nonce, at = T) {
  assert.equal(response.status, 200);
  const raw = await response.text();
  assert.equal(raw, `{"v":2,"ready":${choice},"bot_id":100000002,"chat_id":100000001,"sender_id":100000001,"accept_after":${at},"relay_enabled":true,"subscription_active":true,"choice_registration_active":${choice},"schema_version":2,"catalog_version":2,"relay_version":2,"receipt_version":2,"nonce":"${challenge}"}`);
  assert.equal(response.headers.get('X-Dot-Serverless-Ux-Readiness'), createHmac('sha256', secret).update('dot-serverless-ux-readiness-v2.' + raw).digest('hex'));
  assert.equal(response.headers.get('X-Dot-Serverless-Readiness'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(Buffer.byteLength(raw) < 1024);
  for (const forbidden of [secret, 'existing-owner', delivery.url, delivery.secret, 'agent_wake']) assert.ok(!raw.includes(forbidden));
  return raw;
}
const snapshot = f => JSON.stringify(['receiver_owner', 'receiver_control', 'receiver_subscription', 'receiver_choice_subscription', 'receiver_lease', 'telegram_updates', 'telegram_ux_event_metadata', 'telegram_ux_event_registrations'].map(name => f.sql.prepare(`SELECT * FROM ${name}`).all()));

test('UX readiness signs the exact fixed v2 contract without changing any receiver state', async t => {
  const f = await fixture(t), before = snapshot(f);
  await assertCompatible(await ready(request(), { ...f.env, TELEGRAM_WEBHOOK_SECRET: ' ' + secret + '\n' }, f.options));
  const fresh = 'another_ux_readiness_nonce_0123456789_abcdef';
  const first = await ready(request(), f.env, f.options), second = await ready(request({ nonce: fresh }), f.env, f.options);
  assert.notEqual(first.headers.get('X-Dot-Serverless-Ux-Readiness'), second.headers.get('X-Dot-Serverless-Ux-Readiness'));
  await assertCompatible(second, true, fresh);
  assert.equal(snapshot(f), before); assert.equal(f.calls.length, 0);
});

test('UX readiness ignores legacy registration bits and requires an active verified independent owner, parent, URL, ID and expiry', async t => {
  const f = await fixture(t, { registered: false }), original = snapshot(f);
  await assertCompatible(await ready(request(), f.env, f.options), false);
  assert.equal(snapshot(f), original);
  f.sql.prepare("INSERT INTO telegram_ux_event_registrations VALUES(?,'telegram.choice','active',2)").run(f.sub.id);
  await assertCompatible(await ready(request(), f.env, f.options), false);
  assert.notEqual((await f.register()).value?.id, f.sub.id);
  await assertCompatible(await ready(request(), f.env, f.options));
  const row = { ...f.sql.prepare('SELECT * FROM receiver_choice_subscription').get() };
  for (const [column,value] of [['state','closed'],['user_id','foreign'],['message_subscription_id','foreign'],['url',delivery.url+'?other=1'],['id','foreign'],['expires_at',1],['verified_at',null],['verified_at',T*1000+1],['secret',null]]) {
    f.sql.prepare(`UPDATE receiver_choice_subscription SET ${column}=?`).run(value);
    await assertCompatible(await ready(request(), f.env, f.options), false);
    f.sql.prepare(`UPDATE receiver_choice_subscription SET ${column}=?`).run(row[column]);
  }
  f.tick(86400000);await assertFailure(await ready(request(),f.env,f.options),503);
  assert.equal(f.sql.prepare('SELECT id FROM receiver_subscription').get().id, f.sub.id);
  assert.equal(f.calls.length, 0);
});

test('UX readiness rejects missing, foreign and retired secrets before any storage access', async () => {
  const env = { TELEGRAM_WEBHOOK_SECRET: secret, DB: { prepare() { assert.fail('Unauthenticated readiness must not access storage'); } } };
  for (const token of ['', 'wrong', 'retired_fixture_secret_abcdefghijklmnopqrstuvwxyz', 'x'.repeat(257)]) {
    await assertFailure(await ready(request(undefined, token), env, { publicMode: true }), 403);
  }
  await assertFailure(await ready(request(), { DB: env.DB }, { publicMode: true }), 503);
  await assertFailure(await ready(request(), env), 503);
  await assertFailure(await ready(new Request('https://receiver.test/bridge/serverless/ux-ready'), env, { publicMode: true }), 405);
});

test('UX readiness accepts only bounded nonce-only JSON, never caller-selected capability, binding, storage or destination', async () => {
  const env = { TELEGRAM_WEBHOOK_SECRET: secret, DB: { prepare() { assert.fail('Invalid nonce-only request must not access storage'); } } };
  for (const args of [{}, [], null, { nonce: 'short' }, { nonce: 'x'.repeat(129) }, { nonce: '!'.repeat(32) },
    ...['ready', 'choice_registration_active', 'relay_enabled', 'schema_version', 'project', 'source', 'sql', 'destination', 'key', 'bot_id', 'chat_id', 'sender_id', 'accept_after'].map(key => ({ nonce, [key]: true }))]) {
    await assertFailure(await ready(request(args), env, { publicMode: true }), 400);
  }
  await assertFailure(await ready(request({ nonce: 'x'.repeat(2000) }), env, { publicMode: true }), 413);
  for (const [body, contentType, status] of [['{', 'application/json', 400], [Buffer.from([255]), 'application/json', 400], ['{}', 'text/plain', 415], ['{}', 'application/jsonx', 415]]) {
    await assertFailure(await ready(new Request('https://receiver.test/bridge/serverless/ux-ready', { method: 'POST', headers: { 'content-type': contentType, 'X-Telegram-Bot-Api-Secret-Token': secret }, body }), env, { publicMode: true }), status);
  }
});

test('UX readiness fails closed on stale or unverified base subscription, foreign owner, invalid cutoff and callback transport', async t => {
  const f = await fixture(t), check = () => ready(request(), f.env, f.options);
  for (const [mutate, restore] of [
    ["UPDATE receiver_owner SET bootstrap_sealed=0", "UPDATE receiver_owner SET bootstrap_sealed=1"],
    ["UPDATE receiver_owner SET user_id='foreign'", "UPDATE receiver_owner SET user_id='existing-owner'"],
    ["UPDATE receiver_owner SET user_id=''; UPDATE receiver_control SET user_id=''; UPDATE receiver_subscription SET user_id=''", "UPDATE receiver_owner SET user_id='existing-owner'; UPDATE receiver_control SET user_id='existing-owner'; UPDATE receiver_subscription SET user_id='existing-owner'"],
    ["UPDATE receiver_control SET user_id='foreign'", "UPDATE receiver_control SET user_id='existing-owner'"],
    ['UPDATE receiver_control SET accept_after=0', `UPDATE receiver_control SET accept_after=${T}`],
    ["UPDATE receiver_subscription SET user_id='foreign'", "UPDATE receiver_subscription SET user_id='existing-owner'"],
    ["UPDATE receiver_subscription SET state='pending'", "UPDATE receiver_subscription SET state='active'"],
    ['UPDATE receiver_subscription SET expires_at=1', `UPDATE receiver_subscription SET expires_at=${T * 1000 + 60000}`],
    ['UPDATE receiver_subscription SET verified_at=NULL', `UPDATE receiver_subscription SET verified_at=${T * 1000}`],
    ["UPDATE receiver_subscription SET secret=NULL", `UPDATE receiver_subscription SET secret='${delivery.secret}'`],
    ["UPDATE receiver_subscription SET url=NULL", `UPDATE receiver_subscription SET url='${delivery.url}'`],
  ]) { f.sql.exec(mutate); await assertFailure(await check(), 503); f.sql.exec(restore); }
  globalThis.Cloudflare.compatibilityFlags.global_fetch_strictly_public = false;
  await assertFailure(await check(), 503);
  globalThis.Cloudflare.compatibilityFlags.global_fetch_strictly_public = true;
  f.tick(60_001); await assertFailure(await check(), 503);
  assert.equal(f.calls.length, 0);
});

test('UX readiness inspects both additive UX tables and the existing v1 schema, constraints and unique event identity', async t => {
  for (const mutation of [
    'DROP TABLE telegram_ux_event_metadata', 'DROP TABLE telegram_ux_event_registrations', 'DROP TABLE receiver_choice_subscription',
    'ALTER TABLE receiver_choice_subscription ADD extra TEXT',
    'ALTER TABLE telegram_ux_event_metadata ADD extra TEXT',
    'ALTER TABLE telegram_updates RENAME COLUMN context_json TO wrong_context',
    'DROP INDEX telegram_update_event_id',
    "DROP INDEX telegram_update_event_id; CREATE INDEX telegram_update_event_id ON telegram_updates(event_id)",
    "DROP TABLE telegram_ux_event_metadata; CREATE TABLE telegram_ux_event_metadata(update_id TEXT PRIMARY KEY NOT NULL,route_json TEXT NOT NULL,source_json TEXT NOT NULL,choice_json TEXT)",
    "DROP TABLE telegram_ux_event_registrations; CREATE TABLE telegram_ux_event_registrations(subscription_id TEXT NOT NULL,event_name TEXT NOT NULL,state TEXT DEFAULT 'disabled' NOT NULL,version INTEGER DEFAULT 2 NOT NULL)",
    "DROP TABLE telegram_ux_event_registrations; CREATE TABLE telegram_ux_event_registrations(subscription_id TEXT NOT NULL,event_name TEXT NOT NULL,state TEXT DEFAULT 'active' NOT NULL,version INTEGER DEFAULT 2 NOT NULL,PRIMARY KEY(subscription_id,event_name))",
    'ALTER TABLE receiver_lease RENAME COLUMN expires_at TO wrong_expiry',
  ]) {
    const f = await fixture(t); f.sql.exec(mutation);
    await assertFailure(await ready(request(), f.env, f.options), 503);
  }
});

test('new UX readiness route is fixed and authenticated while v1 readiness and message receipt wires remain unchanged', async t => {
  const f = await fixture(t, { registered: false }), before = snapshot(f);
  const v1 = await receiver.handleServerlessReady(request({ nonce }, secret, '/bridge/serverless/ready'), f.env, f.options);
  const raw = await v1.text();
  assert.equal(raw, '{"v":1,"ready":true,"bot_id":100000002,"chat_id":100000001,"sender_id":100000001,"accept_after":1790800001,"relay_enabled":true,"subscription_active":true,"nonce":"fresh_ux_readiness_nonce_0123456789_abcdef"}');
  assert.equal(v1.headers.get('X-Dot-Serverless-Readiness'), createHmac('sha256', secret).update('dot-serverless-readiness-v1.' + raw).digest('hex'));
  assert.equal(v1.headers.get('X-Dot-Serverless-Ux-Readiness'), null);
  await assertCompatible(await ready(request(), f.env, f.options), false); assert.equal(snapshot(f), before);
  await assertFailure(await receiver.default.fetch(request(undefined, 'foreign'), f.env), 403);
  const update = { update_id: 21, message: { message_id: 22, date: T, from: { id: 100000001, is_bot: false }, chat: { id: 100000001, type: 'private' }, text: 'Legacy receipt fixture' } };
  const body = JSON.stringify({ v: 1, update, issued_at: T }), key = createHmac('sha256', secret).update('dot-serverless-relay-key-v1').digest();
  const accepted = await receiver.acceptServerlessUpdate(new Request('https://receiver.test/bridge/serverless/events', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Dot-Relay-Signature': createHmac('sha256', key).update('dot-serverless-relay-v1.' + body).digest('hex') }, body }), f.env, f.events);
  assert.equal(accepted.status, 200); assert.equal(f.calls[0].name, 'telegram.message');
  const read = await readBridgeMessage({ event_id: f.calls[0].eventId }, f.ctx), [encoded, signature] = read.receipt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64url')), { v: 1, bot_id: 100000002, chat_id: 100000001, sender_id: 100000001, message_id: 22, update_id: 21, message_date: T, received_at: T, text_sha256: '0d2cd5c827d4d923f4c08362a6ac9bc6f1ce7044ecb4189e99348ed9bb48fa90' });
  assert.equal(signature, createHmac('sha256', secret).update('telegram-bridge-receipt-v1.' + encoded).digest('base64url'));
});

test('built Worker and real D1 ignore the legacy registration bit and attest only independent verified choice readiness without outbound calls', async t => {
  const mf = new Miniflare({ modules: true, scriptPath: new URL('../dist/server/index.js', import.meta.url).pathname, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'], bindings: { TELEGRAM_WEBHOOK_SECRET: secret }, d1Databases: ['DB'], cf: false,
    outboundService: async () => assert.fail('Readiness must not call any external destination') });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const { readdirSync } = await import('node:fs');
  for (const file of readdirSync(new URL('../drizzle/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()) for (const sql of readFileSync(new URL('../drizzle/' + file, import.meta.url), 'utf8').split('--> statement-breakpoint').filter(q => q.trim())) await db.prepare(sql.trim()).run();
  const now = Date.now(), at = Math.floor(now / 1000);
  await db.prepare('INSERT INTO receiver_owner VALUES(1,?,?,1)').bind('existing-owner', at - 1).run();
  await db.prepare('INSERT INTO receiver_control VALUES(1,?,?,?)').bind('existing-owner', at, at).run();
  await db.prepare("INSERT INTO receiver_subscription VALUES(1,?,?,?, ?,NULL,NULL,'active',?,?,?,1)").bind('existing-owner', 'sub_existing_runtime', delivery.url, delivery.secret, now, now + 60000, now).run();
  const dispatch = () => mf.dispatchFetch('http://worker.test/bridge/serverless/ux-ready', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret }, body: JSON.stringify({ nonce }) });
  await assertCompatible(await dispatch(), false, nonce, at);
  await db.prepare("INSERT INTO telegram_ux_event_registrations VALUES('sub_existing_runtime','telegram.choice','active',2)").run();
  await assertCompatible(await dispatch(), false, nonce, at);
  const { createHash } = await import('node:crypto');
  const choiceId='sub_'+createHash('sha256').update(JSON.stringify(['existing-owner',delivery.url,'telegram.choice',{}])).digest('hex');
  await db.prepare("INSERT INTO receiver_choice_subscription(id,user_id,message_subscription_id,url,secret,state,verification_window_started_at,expires_at,verified_at,verification_attempts) VALUES(?,?,?,?,?,'active',?,?,?,1)").bind(choiceId,'existing-owner','sub_existing_runtime',delivery.url,delivery.secret,now,now+60000,now).run();
  await assertCompatible(await dispatch(), true, nonce, at);
});
