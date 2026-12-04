import {deliverySchema} from '../tgcloud/lib/delivery-state.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createInitializer, createSetEnabled } from '../tgcloud/lib/schema-init.js';
import { createIngressHandler, createIngressManagement } from '../tgcloud/lib/dotIngress.js';
const implementation = await import('../tgcloud/lib/dotRelay.js').catch(() => ({}));
const key = '12'.repeat(32), otherKey = '34'.repeat(32); // Synthetic fixtures only.
const binding = { owner_id: 'owner-a', bot_id: 90001, chat_id: 10001, sender_id: 10001 };
const ctx = { contract: 'dot-bridge-management-v1', owner_id: 'owner-a', bot_id: 90001 };
const now = 1792831000000, cutoff = 1792829600;
const url = 'https://receiver.example.invalid/bridge/serverless/events';
const update = id => ({ update_id: id, message: { message_id: id + 100, date: 1792830900, chat: { id: 10001, type: 'private' }, from: { id: 10001, is_bot: false }, text: 'Привет 👀' } });
const sign = (prefix, body) => createHmac('sha256', Buffer.from(key, 'hex')).update(prefix + body).digest('hex');
const operation = (f, name, args = {}, context = ctx) => f.relay({ operation: name, args }, context);
function response(body, options = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const header = options.signature ?? sign('dot-serverless-ack-v1.', text);
  return { ok: options.ok ?? true, status: options.status ?? 200, url: options.url ?? url, headers: { get(name) { return name.toLowerCase() === 'x-dot-relay-ack' ? header : name.toLowerCase() === 'content-type' ? 'application/json' : null; } }, body: { async *[Symbol.asyncIterator]() { const bytes = Buffer.from(text); for (let i = 0; i < bytes.length; i += 13) yield bytes.subarray(i, i + 13); } } };
}
async function fixture(t, options = {}) {
  assert.equal(typeof implementation.createRelay, 'function', 'native relay factory must exist');
  let clock=now;
  const sql = new DatabaseSync(':memory:'); t.after(() => sql.close()); const network = [], apiCalls = [];
  const db = { async get(q, p = {}) { return sql.prepare(q).get(p) ?? null; }, async all(q, p = {}) { return sql.prepare(q).all(p); }, async run(q, p = {}) { const r = sql.prepare(q).run(p); return { rowsAffected: Number(r.changes), rows: [], lastInsertRowid: Number(r.lastInsertRowid) }; } };
  const api = { async getMe() { apiCalls.push('getMe'); return { id: 90001, is_bot: true }; } };
  const seen = new Set(); let delivered = 0;
  const fetcher = async (target, request) => {
    if(target.endsWith('/delivery-status')){const p=JSON.parse(request.body),raw=JSON.stringify({...p,state:options.statusState??'accepted',reason:options.statusState==='absent'?'not_found':options.statusState==='ambiguous'?'callback_outcome_uncertain':'accepted',retry_after_ms:0,...options.statusPatch});assert.equal(request.headers['X-Dot-Relay-Status-Signature'],sign('dot-serverless-delivery-status-v1.',request.body));return {ok:true,status:200,url:target,headers:{get(n){return n.toLowerCase()==='content-type'?'application/json':n==='X-Dot-Delivery-Status'?(Object.hasOwn(options,'statusSignature')?options.statusSignature:sign('dot-serverless-delivery-status-ack-v1.',raw)):null;}},body:(async function*(){yield Buffer.from(raw);})()};}
    network.push({ target, request }); assert.equal(target, url); assert.equal(request.redirect, 'error'); assert.equal(request.method, 'POST');
    const envelope = JSON.parse(request.body); assert.deepEqual(Object.keys(envelope).sort(), ['issued_at', 'update', 'v']); assert.equal(envelope.v, 1); assert.equal(envelope.issued_at, Math.floor(clock / 1000));
    assert.equal(request.headers['X-Dot-Relay-Signature'], sign('dot-serverless-relay-v1.', request.body));
    assert.ok(sql.prepare('SELECT update_id FROM dot_bridge_inbox WHERE update_id=?').get(envelope.update.update_id), 'storage precedes authenticated delivery');
    assert.ok(!JSON.stringify(request).includes(key));
    if (!seen.has(envelope.update.update_id)) { seen.add(envelope.update.update_id); delivered++; }
    const ack = { ok: true, update_id: envelope.update.update_id, payload_sha256: createHash('sha256').update(JSON.stringify(envelope.update)).digest('hex'), accepted: true };
    if (options.networkError) throw Error('sensitive upstream detail ' + key);
    if (options.respond) return options.respond(ack, network.length, request);
    return response(ack);
  };
  await createInitializer({ db, api })(binding, ctx); await createSetEnabled({ db, api })({ enabled: 1 }, ctx);
  const ingress = createIngressManagement({ db, api, now: () => now }); assert.equal((await ingress({ operation: 'initialize', args: { accept_after: cutoff } }, ctx)).ok, true);
  await deliverySchema(db,true);
  const deps = { db, api, fetch: fetcher, crypto: webcrypto, now: () => clock };
  const f = { sql, db, api, network, apiCalls, ingress, deps, relay: implementation.createRelay(deps), delivered: () => delivered, tick:ms=>{clock+=ms;} };
  f.handler = createIngressHandler({ db, api, crypto: webcrypto, now: () => now });
  f.integrated = createIngressHandler({ db, api, crypto: webcrypto, now: () => now, relay: f.relay });
  return f;
}
const queue = async (f, id) => { const value = update(id); return f.handler(value.message, { update: value }); };
const initialize = async f => { assert.equal((await operation(f, 'configure', { relay_key_hex: key })).ok, true); assert.equal((await operation(f, 'enable')).ok, true); };

test('relay configuration is immutable, initially disabled, exact-owner only and entirely redacted', async t => {
  const f = await fixture(t);
  for (const context of [{}, { ...ctx, owner_id: 'other' }, { ...ctx, bot_id: 2 }, { ...ctx, initData: {} }]) assert.equal((await operation(f, 'configure', { relay_key_hex: key }, context)).ok, false);
  for (const args of [{}, { relay_key_hex: 'x'.repeat(64) }, { relay_key_hex: key, url }, { relay_key_hex: key, sql: 'DROP' }]) assert.equal((await operation(f, 'configure', args)).ok, false);
  const configured = await operation(f, 'configure', { relay_key_hex: key }); assert.equal(configured.ok, true); assert.equal(configured.enabled, false);
  assert.equal((await operation(f, 'configure', { relay_key_hex: key })).already_configured, true); assert.equal((await operation(f, 'configure', { relay_key_hex: otherKey })).code, 'relay_configuration_mismatch');
  for (const result of [configured, await operation(f, 'status'), await operation(f, 'enable'), await operation(f, 'disable')]) { assert.ok(!JSON.stringify(result).includes(key)); assert.ok(!JSON.stringify(result).includes('relay_key')); }
  assert.equal(f.sql.prepare('SELECT enabled FROM dot_bridge_relay_config').get().enabled, 0); assert.equal(f.network.length, 0);
});

test('HMAC-authenticated fixed delivery validates signed acceptance and settles the exact stored hash', async t => {
  const f = await fixture(t); await initialize(f); await queue(f, 1);
  const result = await operation(f, 'drain'); assert.equal(result.ok, true); assert.equal(result.accepted_count, 1); assert.equal(result.rejected_count, 0); assert.equal(result.failed_count, 0); assert.equal(f.delivered(), 1);
  assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'accepted'); assert.equal((await operation(f, 'drain')).attempted_count, 0); assert.equal(f.network.length, 1);
});

test('lost ACK leaves pending and exact replay is deduplicated remotely before native settlement', async t => {
  const f = await fixture(t, { respond(ack, count) { if (count === 1) throw Error('ACK lost'); return response(ack); } }); await initialize(f); await queue(f, 1);
  assert.equal((await operation(f, 'drain')).failed_count, 1); assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'pending');
  f.tick(1000);assert.equal((await operation(f, 'drain')).accepted_count, 1); assert.equal(f.network.length, 1); assert.equal(f.delivered(), 1);
});

test('redirects, unsigned or mismatched ACKs, malformed envelopes and oversize responses never acknowledge', async t => {
  const variants = [
    ack => response(ack, { url: 'https://evil.example/' }), ack => response(ack, { status: 307, ok: false }), ack => response(ack, { signature: '0'.repeat(64) }), ack => response({ ...ack, update_id: 2 }), ack => response({ ...ack, payload_sha256: '0'.repeat(64) }), ack => response({ ...ack, secret: 'extra' }), () => response('x'.repeat(4097)), () => response('{not-json'), () => response({ ok: true, accepted: false }),
  ];
  for (const respond of variants) { const f = await fixture(t, { respond }); await initialize(f); await queue(f, 1); const result = await operation(f, 'drain'); assert.equal(result.ok, false); assert.equal(result.failed_count, 1); assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'pending'); assert.ok(!JSON.stringify(result).includes(key)); }
});

test('signed terminal rejection is distinct from accepted and preserves a bounded reason', async t => {
  const f = await fixture(t, { respond(ack) { return response({ ...ack, accepted: false, rejected: true, reason: 'unsupported_update' }); } }); await initialize(f); await queue(f, 1);
  const result = await operation(f, 'drain'); assert.equal(result.ok, true); assert.equal(result.rejected_count, 1); assert.equal(result.accepted_count, 0);
  const row = f.sql.prepare('SELECT * FROM dot_bridge_inbox').get(); assert.equal(row.state, 'rejected'); assert.equal(row.accepted_at, null); assert.equal(row.rejection_reason, 'unsupported_update');
  assert.equal((await operation(f, 'drain')).attempted_count, 0);
});

test('drain is fixed to three oldest pending rows and refuses caller-selected batches or endpoints', async t => {
  const f = await fixture(t); await initialize(f); for (let id = 7; id >= 1; id--) await queue(f, id);
  for (const args of [{ limit: 7 }, { update_id: 7 }, { url }, { source: 'evil' }]) assert.equal((await operation(f, 'drain', args)).ok, false);
  assert.equal((await operation(f, 'drain')).accepted_count, 3); assert.deepEqual(f.network.map(n => JSON.parse(n.request.body).update.update_id), [1, 2, 3]);
  assert.equal((await operation(f, 'disable')).enabled, false); assert.equal((await operation(f, 'drain')).ok, false); assert.equal(f.network.length, 3);
});

test('native handler persists first then drains without any empty wake or invented retry guarantee', async t => {
  const f = await fixture(t); await initialize(f); const value = update(1); const result = await f.integrated(value.message, { update: value });
  assert.equal(result.ok, true); assert.equal(result.queued, false); assert.equal(result.delivery.accepted_count, 1); assert.equal(result.automatic_retry_allowed, false); assert.equal(f.network.length, 1); assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'accepted');
  const failed = await fixture(t, { networkError: true }); await initialize(failed); const other = update(2); const pending = await failed.integrated(other.message, { update: other });
  assert.equal(pending.queued, true); assert.equal(pending.delivery.ok, false); assert.equal(failed.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'pending'); assert.ok(!JSON.stringify(pending).includes(key));
});

test('SDK entrypoints resolve per-invocation crypto and verify Node-compatible HMAC without Node or text codecs', async t => {
  const f = await fixture(t); const context = vm.createContext({});
  const sdk = new vm.SyntheticModule(['db', 'api', 'fetch'], function () { this.setExport('db', f.db); this.setExport('api', f.api); this.setExport('fetch', async (target, request) => { const value = JSON.parse(request.body); assert.equal(target, url); assert.equal(request.redirect, 'error'); assert.equal(request.headers['X-Dot-Relay-Signature'], sign('dot-serverless-relay-v1.', request.body)); return response({ ok: true, update_id: value.update.update_id, payload_sha256: createHash('sha256').update(JSON.stringify(value.update)).digest('hex'), accepted: true }); }); }, { context, identifier: 'sdk' });
  const modules = new Map([['sdk', sdk]]);
  async function load(name) { if (modules.has(name)) return modules.get(name); const mod = new vm.SourceTextModule(readFileSync(new URL('../tgcloud/' + name + '.js', import.meta.url), 'utf8'), { context, identifier: name }); modules.set(name, mod); return mod; }
  const entry=async name=>{const m=await load(name);if(m.status==='unlinked')await m.link((specifier,importer)=>specifier==='sdk'?sdk:load(new URL(specifier,'file:///'+importer.identifier+'.js').pathname.slice(1,-3)));await m.evaluate();return m;};
  const endpoint = await entry('endpoints/dotRelay'); const handler = await entry('handlers/message');
  assert.equal(vm.runInContext('typeof crypto+":"+typeof Buffer+":"+typeof TextEncoder+":"+typeof TextDecoder', context), 'undefined:undefined:undefined:undefined'); context.crypto = webcrypto;
  assert.equal((await endpoint.namespace.default({ operation: 'configure', args: { relay_key_hex: key } }, ctx)).ok, true); assert.equal((await endpoint.namespace.default({ operation: 'enable', args: {} }, ctx)).ok, true);
  const value = update(20); const result = await handler.namespace.default(value.message, { update: value }); assert.equal(result.queued, false); assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'accepted');
});

test('relay schema drift and triggers fail closed without reconfiguration or network', async t => {
  const bad = await fixture(t); bad.sql.exec('CREATE TABLE dot_bridge_relay_config(singleton INTEGER,relay_key_hex TEXT)');
  assert.equal((await operation(bad, 'configure', { relay_key_hex: key })).code, 'existing_schema_mismatch'); assert.equal(bad.sql.prepare('SELECT count(*) n FROM dot_bridge_relay_config').get().n, 0);
  const f = await fixture(t); await initialize(f); await queue(f, 1); f.sql.exec("CREATE TRIGGER relay_side_effect AFTER UPDATE ON dot_bridge_relay_config BEGIN UPDATE dot_bridge_config SET enabled=0; END");
  assert.equal((await operation(f, 'disable')).code, 'existing_schema_mismatch'); assert.equal((await operation(f, 'drain')).ok, false); assert.equal(f.network.length, 0); assert.equal(f.sql.prepare('SELECT enabled FROM dot_bridge_config').get().enabled, 1);
});



test('response streaming is bounded before untrusted payload parsing and closes an oversized body', async t => {
  let closed = false, yielded = 0;
  const f = await fixture(t, { respond(ack) { const r = response(ack); r.body = { async *[Symbol.asyncIterator]() { try { while (true) { yielded++; yield new Uint8Array(1024).fill(120); } } finally { closed = true; } } }; return r; } }); await initialize(f); await queue(f, 1);
  assert.equal((await operation(f, 'drain')).failed_count, 1); assert.equal(closed, true); assert.equal(yielded, 5); assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state, 'pending');
});







test('configure proves native HMAC with a fixed synthetic vector before creating any key storage', async t => {
  const variants = [
    {},
    { subtle: { async importKey() { throw Error('unavailable ' + key); } } },
    { subtle: { async importKey() { return {}; }, async sign() { throw Error('unsupported ' + key); } } },
    { subtle: { async importKey() { return {}; }, async sign() { return new Uint8Array(32).buffer; } } },
  ];
  for (const crypto of variants) {
    const f = await fixture(t); f.relay = implementation.createRelay({ ...f.deps, crypto });
    const result = await operation(f, 'configure', { relay_key_hex: key }); assert.equal(result.code, 'relay_crypto_unavailable');
    assert.equal(f.sql.prepare("SELECT name FROM sqlite_master WHERE name='dot_bridge_relay_config'").get(), undefined); assert.equal(f.network.length, 0); assert.ok(!JSON.stringify(result).includes(key));
  }
  const f = await fixture(t); let imports = 0, signs = 0;
  f.relay = implementation.createRelay({ ...f.deps, crypto: { subtle: {
    async importKey(format, raw, algorithm, extractable, usages) { imports++; assert.equal(format, 'raw'); assert.equal(Buffer.from(raw).toString(), 'key'); assert.deepEqual(algorithm, { name: 'HMAC', hash: 'SHA-256' }); assert.equal(extractable, false); assert.deepEqual(usages, ['sign']); assert.equal(f.sql.prepare("SELECT name FROM sqlite_master WHERE name='dot_bridge_relay_config'").get(), undefined); return webcrypto.subtle.importKey(format, raw, algorithm, extractable, usages); },
    async sign(algorithm, syntheticKey, data) { signs++; assert.equal(Buffer.from(data).toString(), 'The quick brown fox jumps over the lazy dog'); return webcrypto.subtle.sign(algorithm, syntheticKey, data); },
  } } });
  assert.equal((await operation(f, 'configure', { relay_key_hex: key })).ok, true); assert.equal(imports, 1); assert.equal(signs, 1);
});

// Delivery repair: catches whole-message drops at the former 4096-unit seam.
test('delivery repair stores ordinary 4097, 6568 and 16384-unit Unicode text without truncation', async t => {
  const f = await fixture(t);
  for (const [id,text] of [[901,'я'.repeat(4097)],[902,'я😀'.repeat(2189)+'я'],[903,'😀'.repeat(8192)]]) {
    const value=update(id);value.message.text=text;
    assert.equal((await f.handler(value.message,{update:value})).ok,true);
    assert.equal(JSON.parse(f.sql.prepare('SELECT payload_json FROM dot_bridge_inbox WHERE update_id=?').get(id).payload_json).message.text,text);
  }
});
// Delivery repair: catches count-based fairness overtaking an unresolved scope head.
test('delivery repair unresolved head blocks newer same-scope messages across ticks', async t => {
  const f=await fixture(t,{networkError:true});await initialize(f);for(let id=1;id<=4;id++)await queue(f,id);
  await operation(f,'drain');await operation(f,'drain');
  assert.deepEqual(f.network.map(n=>JSON.parse(n.request.body).update.update_id),[1]);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_inbox WHERE state='pending'").get().n,4);
});
test('delivery repair oversized owner text records one fixed notice and never admits truncated content',async t=>{
 const f=await fixture(t);const sent=[];f.api.sendMessage=async p=>{sent.push(p);return {message_id:99,chat:{id:10001,type:'private'},text:p.text};};
 for(const text of ['x'.repeat(16385),'\u0000'.repeat(16384)]){
  const u=update(text[0]==='x'?930:931);u.message.text=text;
  assert.equal((await f.handler(u.message,{update:u})).ok,false);await f.handler(u.message,{update:u});
  assert.equal(f.sql.prepare('SELECT * FROM dot_bridge_inbox WHERE update_id=?').get(u.update_id),undefined);
 }
 assert.equal(sent.length,2);assert.ok(sent.every(p=>p.chat_id===10001&&!p.message_thread_id&&p.text.length<200));
 assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_rejections').get().n,2);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_attempts WHERE kind='notify' AND state='sent'").get().n,2);
});
test('delivery repair terminal queue commit survives sidecar settlement loss without blocking successor',async t=>{
 const f=await fixture(t);await initialize(f);await queue(f,1);await queue(f,2);let fail=true;
 const run=f.db.run;f.db.run=async(q,p)=>{if(fail&&q.startsWith('UPDATE dot_bridge_delivery SET phase=:phase')&&p[':phase']==='accepted'){fail=false;throw Error('sidecar settlement interrupted');}return run(q,p);};
 await operation(f,'drain');assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox WHERE update_id=1').get().state,'accepted');f.tick(61000);
 await operation(f,'drain');assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox WHERE update_id=2').get().state,'accepted');assert.deepEqual(f.network.map(n=>JSON.parse(n.request.body).update.update_id),[1,2]);
});
test('delivery repair rejected queue commit repairs one same-source notice after sidecar crash',async t=>{
 const f=await fixture(t,{respond:ack=>response({...ack,accepted:false,rejected:true,reason:'payload_too_large'})});const notices=[];f.api.sendMessage=async p=>{notices.push(p);return {message_id:88,chat:{id:10001,type:'private'},text:p.text};};
 await initialize(f);await queue(f,1);let fail=true;const run=f.db.run;f.db.run=async(q,p)=>{if(fail&&q.startsWith('UPDATE dot_bridge_delivery SET phase=:phase')&&p[':phase']==='rejected'){fail=false;throw Error('crash after rejection commit');}return run(q,p);};
 await operation(f,'drain');f.tick(61000);await operation(f,'drain');await operation(f,'drain');assert.equal(notices.length,1);assert.equal(f.network.length,1);assert.equal(f.sql.prepare('SELECT notice_state FROM dot_bridge_rejections').get().notice_state,'sent');
});
test('delivery repair expired stale holder cannot settle after successor reconciliation',async t=>{
 let release,start;const entered=new Promise(r=>{start=r;}),wait=new Promise(r=>{release=r;});
 const f=await fixture(t,{respond:async ack=>{start();await wait;return response(ack);}});await initialize(f);await queue(f,1);
 const old=operation(f,'drain');await entered;assert.equal((await operation(f,'drain')).attempted_count,0);f.tick(61000);const newer=await operation(f,'drain');assert.equal(newer.accepted_count,1);const row={...f.sql.prepare('SELECT * FROM dot_bridge_delivery').get()};release();assert.equal((await old).failed_count,1);assert.deepEqual({...f.sql.prepare('SELECT * FROM dot_bridge_delivery').get()},row);assert.equal(f.network.length,1);
});
test('delivery repair rejection notice uses bounded Russian cause and asks splitting only for size',async t=>{
 for(const reason of ['payload_too_large','unsupported_update','payload_conflict','before_accept_after','future_message']){
  const f=await fixture(t,{respond:ack=>response({...ack,accepted:false,rejected:true,reason})});const sent=[];f.api.sendMessage=async p=>{sent.push(p.text);return {message_id:88,chat:{id:10001,type:'private'},text:p.text};};await initialize(f);await queue(f,1);await operation(f,'drain');assert.equal(sent.length,1);assert.match(sent[0],/[А-Яа-яЁё]/);assert.equal(/Разделите/.test(sent[0]),reason==='payload_too_large');assert.ok(sent[0].length<200);assert.ok(!sent[0].includes('Привет'));
 }
});
test('delivery repair growing backlog bootstraps bounded rows and cannot overtake unknown older scopes',async t=>{
 const f=await fixture(t);await initialize(f);for(let id=1;id<=40;id++)await queue(f,id);
 let maxRows=0;const all=f.db.all;f.db.all=async(q,p)=>{const rows=await all(q,p);maxRows=Math.max(maxRows,rows.length);return rows;};
 await operation(f,'drain');assert.ok(maxRows<=10,'no unbounded full queue read');assert.equal(f.network.length,0,'unknown older scopes fence dispatch until bootstrap completes');
 for(let i=0;i<3;i++)await operation(f,'drain');assert.deepEqual(f.network.map(n=>JSON.parse(n.request.body).update.update_id),[1,2,3]);
});
test('delivery repair reconciliation refuses wrong nonce hash version freshness and HMAC without a blind resend',async t=>{
 for(const options of [{statusPatch:{nonce:'foreign_nonce_'.repeat(3)}},{statusPatch:{payload_sha256:'0'.repeat(64)}},{statusPatch:{relay_version:2}},{statusPatch:{issued_at:Math.floor(now/1000)-301}},{statusPatch:{issued_at:Math.floor(now/1000)+302}},{statusSignature:'0'.repeat(64)},{statusSignature:null}]){
  const f=await fixture(t,{networkError:true,...options});await initialize(f);await queue(f,1);await operation(f,'drain');f.tick(1000);assert.equal((await operation(f,'drain')).failed_count,1);assert.equal(f.network.length,1);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state,'pending');
 }
 for(const delta of [-300,300]){const f=await fixture(t,{networkError:true,statusPatch:{issued_at:Math.floor(now/1000)+1+delta}});await initialize(f);await queue(f,1);await operation(f,'drain');f.tick(1000);assert.equal((await operation(f,'drain')).accepted_count,1);assert.equal(f.network.length,1);}
});
test('delivery repair retry budget is finite and exponential backoff caps at five minutes',async t=>{
 const f=await fixture(t,{networkError:true,statusState:'absent'});await initialize(f);await queue(f,1);await queue(f,2);
 for(let n=1;n<=24;n++){await operation(f,'drain');const row=f.sql.prepare('SELECT * FROM dot_bridge_delivery WHERE update_id=1').get();assert.equal(row.attempts,n);assert.equal(row.next_at-(now+(n-1)*300000),Math.min(300000,1000*2**Math.min(n-1,20)));f.tick(300000);}
 assert.equal(f.sql.prepare('SELECT phase FROM dot_bridge_delivery WHERE update_id=1').get().phase,'reconcile');await operation(f,'drain');assert.equal(f.network.length,24);assert.ok(f.network.every(n=>JSON.parse(n.request.body).update.update_id===1));
});

test('native continuation drains a nine-message same-scope burst after concurrent handlers finish without another ingress',async t=>{
 let entered,release;const started=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
 const f=await fixture(t,{respond:async(ack,count)=>{if(count===1){entered();await gate;}return response(ack);}});await initialize(f);
 const initial=update(1),first=f.integrated(initial.message,{update:initial});await started;
 const rest=await Promise.all(Array.from({length:8},(_,i)=>{const value=update(i+2);return f.integrated(value.message,{update:value});}));
 assert.ok(rest.every(r=>r.queued));release();await first;
 assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_inbox WHERE state='pending'").get().n,0);
 assert.deepEqual(f.network.map(n=>JSON.parse(n.request.body).update.update_id),[1,2,3,4,5,6,7,8,9]);
});

test('attempt24 in-flight and retryable outcomes remain reconcilable without additional sends',async t=>{
 for(const state of ['in_flight','retryable']){
  const options={statusState:state,statusPatch:{state,reason:state==='in_flight'?'receiver_busy':'retryable',retry_after_ms:1000}};
  const f=await fixture(t,options);await initialize(f);await queue(f,1);
  f.sql.prepare("UPDATE dot_bridge_inbox SET relay_attempt_count=1").run();
  const scope=JSON.stringify([binding.owner_id,binding.bot_id,binding.chat_id,0]);
  const row=f.sql.prepare('SELECT * FROM dot_bridge_inbox').get();
  f.sql.prepare("INSERT INTO dot_bridge_delivery(relay_version,update_id,payload_sha256,scope,phase,attempts) VALUES(1,1,?,?,'reconcile',23)").run(row.payload_sha256,scope);
  await operation(f,'drain');
  const sidecar=f.sql.prepare('SELECT phase,reason,attempts,next_at FROM dot_bridge_delivery').get();
  assert.equal(sidecar.phase,'reconcile');assert.equal(sidecar.reason,'attempt_limit');assert.equal(sidecar.attempts,24);assert.ok(sidecar.next_at>=now+300000);
  assert.equal(f.network.length,0);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state,'pending');
  // The Receiver may complete later. A new handler must still reconcile it.
  options.statusState='accepted';options.statusPatch={};f.tick(300000);
  const fresh=implementation.createRelay(f.deps);
  assert.equal((await fresh({operation:'drain',args:{}},ctx)).accepted_count,1);
  assert.equal(f.network.length,0);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_inbox').get().state,'accepted');
 }
});
test('historical attempt-limit blocked rows can reconcile but never resend an absent outcome',async t=>{
 const options={statusState:'absent'};const f=await fixture(t,options);await initialize(f);await queue(f,1);
 const row=f.sql.prepare('SELECT * FROM dot_bridge_inbox').get(),scope=JSON.stringify([binding.owner_id,binding.bot_id,binding.chat_id,0]);
 f.sql.prepare("INSERT INTO dot_bridge_delivery(relay_version,update_id,payload_sha256,scope,phase,attempts,reason) VALUES(1,1,?,?,'blocked',24,'attempt_limit')").run(row.payload_sha256,scope);
 await operation(f,'drain');assert.equal(f.network.length,0);assert.equal(f.sql.prepare('SELECT phase FROM dot_bridge_delivery').get().phase,'reconcile');
 options.statusState='accepted';f.tick(300000);assert.equal((await operation(f,'drain')).accepted_count,1);assert.equal(f.network.length,0);
});

test('direct owner drain dispatches a bounded fresh batch and leaves every ambiguous FIFO head fenced', async t => {
  const runCommand = async f => {
    const handler = createIngressHandler({ ...f.deps, drainPending: implementation.createRelay({ ...f.deps, pendingOnly: true }) });
    f.api.sendMessage = async input => ({ message_id: 901, chat: { id: input.chat_id } });
    const value = update(20);
    value.message.text = '/drain';
    return handler(value.message, { update: value });
  };
  const fresh = await fixture(t); await initialize(fresh);
  for (let i = 1; i <= 4; i++) await queue(fresh, i);
  assert.equal((await runCommand(fresh)).ok, true);
  assert.equal(fresh.network.length, 3);
  assert.equal(fresh.sql.prepare("SELECT count(*) n FROM dot_bridge_inbox WHERE state='pending'").get().n, 1);
  for (const [phase, reason] of [['reconcile', 'invalid_ack'], ['blocked', 'callback_outcome_uncertain'],
    ['blocked', 'attempt_limit'], ['sending', null]]) {
    const f = await fixture(t); await initialize(f); await queue(f, 1); await queue(f, 2);
    const scope = JSON.stringify([binding.owner_id, binding.bot_id, binding.chat_id, 0]);
    f.sql.prepare(`INSERT INTO dot_bridge_delivery (relay_version,update_id,payload_sha256,scope,phase,reason,attempts)
      SELECT 1,update_id,payload_sha256,?,?,?,1 FROM dot_bridge_inbox WHERE update_id=1`).run(scope, phase, reason);
    const before = f.sql.prepare('SELECT * FROM dot_bridge_delivery WHERE update_id=1').get();
    assert.equal((await runCommand(f)).ok, true);
    assert.deepEqual(f.sql.prepare('SELECT * FROM dot_bridge_delivery WHERE update_id=1').get(), before);
    assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_inbox WHERE state='pending'").get().n, 2);
    assert.equal(f.network.length, 0, phase);
  }
});
