import test from 'node:test';
import assert from 'node:assert/strict';
import { eventLifecycle } from '../worker/lib/callback.mjs';
import { database } from './helpers/database.mjs';

const T = 1792926000000;
const url = 'https://callback.example.com/existing';
const messageKey = 'whsec_' + Buffer.alloc(32, 7).toString('base64');
const choiceKey = 'whsec_' + Buffer.alloc(32, 9).toString('base64');
const params = (name, secret, ttlMs = 60000) => ({ name, arguments: {}, delivery: { mode: 'webhook', url, secret }, ttlMs });

test('choice independently verifies its own key and event-scoped ID without changing the pinned message subscription', async t => {
  const f = database(); t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO receiver_owner VALUES(1,?,?,1)').run('owner', T / 1000);
  const old = globalThis.Cloudflare;
  globalThis.Cloudflare = { compatibilityFlags: { global_fetch_strictly_public: true } };
  t.after(() => { globalThis.Cloudflare = old; });
  const calls = [];
  const ctx = { db: f.DB, userId: 'owner', now: () => T, fetcher: async (_url, options) => {
    calls.push(options); return Response.json({ challenge: JSON.parse(options.body).challenge });
  } };
  const message = await eventLifecycle('events/subscribe', params('telegram.message', messageKey), ctx);
  assert.ok(message.value?.id);
  const before = { ...f.sql.prepare('SELECT * FROM receiver_subscription').get() };
  const choice = await eventLifecycle('events/subscribe', params('telegram.choice', choiceKey, 3000), ctx);
  assert.ok(choice.value?.id, 'choice must accept and independently verify a different signing key at the pinned URL');
  assert.notEqual(choice.value.id, message.value.id);
  assert.equal(choice.value.refreshBefore, '2026-10-25T11:00:03.000Z');
  assert.equal(calls.length, 2, 'choice must issue its own verification challenge');
  assert.equal(calls[1].headers['X-MCP-Subscription-Id'], choice.value.id);
  assert.deepEqual({ ...f.sql.prepare('SELECT * FROM receiver_subscription').get() }, before);
});

const ownerSecret = 'fixture_only_choice_subscription_owner_secret_abcdefghijklmnopqrstuvwxyz';
const rotatedKey = 'whsec_' + Buffer.alloc(32, 11).toString('base64');
const messageId = 'sub_0070f7b3372f1bb83f5b35bdacfbb5658a55eeaedf73a128584ff867c18b0fc0';
const choiceId = 'sub_8934ff14c27a9f51805092bccb30d634d0d1d44cd0fde2cb0ca48a91e8270ebe';
const { createHmac } = await import('node:crypto');
const { armReceiver, bridgeStatus, deliverTextUpdate, readBridgeMessage } = await import('../worker/lib/callback.mjs');
const { deliverChoiceUpdate, readBridgeChoice } = await import('../worker/lib/choice-events.mjs');
const { canonicalJson, relayPayloadSha256 } = await import('../worker/lib/ux-contract.mjs');
const { readFileSync } = await import('node:fs');
function answer(id = 502) {
  return {v:2,issued_at:T/1000,route:{kind:'legacy_general'},choice:{question_id:'question1',question_message_id:801,question_message_date:T/1000,question_plain:'Choose',answer_kind:'button',option_id:'yes',option_label:'Yes',text:null},update:{update_id:id,callback_query:{id:'cb'+id,data:'q_'+'a'.repeat(48),from:{id:100000001,is_bot:false},message:{message_id:801,date:T/1000,chat:{id:100000001,type:'private'},from:{id:100000002,is_bot:true},text:'Choose'}}}};
}
function signature(options, secret) {
  return 'v1,' + createHmac('sha256', Buffer.from(secret.slice(6),'base64')).update(options.headers['webhook-id']+'.'+options.headers['webhook-timestamp']+'.'+options.body).digest('base64');
}
async function setup(t, { registered = true, messageTtl = 604800000, choiceTtl = 300000 } = {}) {
  const f = database(); t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO receiver_owner VALUES(1,?,?,1)').run('owner', T/1000);
  const old = globalThis.Cloudflare;
  globalThis.Cloudflare = { compatibilityFlags: { global_fetch_strictly_public: true } };
  t.after(() => { globalThis.Cloudflare = old; });
  let now = T, status = 204, challenge = true, hook = null;
  const calls = [], ctx = { db:f.DB,userId:'owner',webhookSecret:ownerSecret,now:()=>now,fetcher:async (destination,options) => {
    assert.equal(destination,url); assert.equal(options.redirect,'manual');
    calls.push(options); const body=JSON.parse(options.body);
    if (hook) await hook(body,options);
    return body.type==='verification'?Response.json({challenge:challenge?body.challenge:'wrong'}):new Response(null,{status});
  } };
  assert.equal((await eventLifecycle('events/subscribe',params('telegram.message',messageKey,messageTtl),ctx)).value?.id,messageId);
  assert.equal((await armReceiver({activate_approved:true},ctx)).ok,true);
  const register=(secret=choiceKey,ttl=choiceTtl)=>eventLifecycle('events/subscribe',params('telegram.choice',secret,ttl),ctx);
  if (registered) assert.equal((await register()).value?.id,choiceId);
  return {...f,ctx,calls,register,tick:ms=>{now+=ms;},setStatus:s=>{status=s;},setChallenge:b=>{challenge=b;},setHook:h=>{hook=h;}};
}
const messageRow = f => ({...f.sql.prepare('SELECT * FROM receiver_subscription').get()});
const choiceRow = f => ({...f.sql.prepare('SELECT * FROM receiver_choice_subscription').get()});
const closeChoice = f => eventLifecycle('events/unsubscribe',params('telegram.choice',undefined),f.ctx);

test('literal message ID stays byte-identical, while choice challenge and delivery use only the choice ID and key',async t=>{
  const f=await setup(t),message=messageRow(f);
  assert.equal(message.id,messageId); assert.equal(choiceRow(f).id,choiceId);
  assert.equal(f.calls[0].headers['X-MCP-Subscription-Id'],messageId);
  assert.equal(f.calls[0].headers['webhook-signature'],signature(f.calls[0],messageKey));
  assert.equal(f.calls[1].headers['X-MCP-Subscription-Id'],choiceId);
  assert.equal(f.calls[1].headers['webhook-signature'],signature(f.calls[1],choiceKey));
  assert.notEqual(f.calls[1].headers['webhook-signature'],signature(f.calls[1],messageKey));
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,200);
  assert.equal(f.calls[2].headers['X-MCP-Subscription-Id'],choiceId);
  assert.equal(f.calls[2].headers['webhook-signature'],signature(f.calls[2],choiceKey));
  assert.equal(f.sql.prepare('SELECT subscription_id FROM telegram_updates').get().subscription_id,choiceId);
  assert.deepEqual(messageRow(f),message);
});

test('choice expiry, renewal cache and TTL cap are independent of the message lifetime',async t=>{
  const f=await setup(t,{choiceTtl:1000}),before=messageRow(f);
  assert.equal(choiceRow(f).expires_at,T+1000);
  assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,true);
  await f.register(choiceKey,2000); assert.equal(f.calls.length,2);
  f.tick(2000); assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,false);
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,503); assert.equal(f.calls.length,2);
  assert.equal((await f.register(choiceKey,999999999)).value?.refreshBefore,'2026-11-01T11:00:02.000Z');
  assert.equal(f.calls.length,3,'an expired choice registration must reverify, not use the recent cache');
  assert.equal(choiceRow(f).expires_at,T+2000+604800000); assert.deepEqual(messageRow(f),before);
});

test('failed independent challenge leaves message untouched and choice inactive without storing the offered key',async t=>{
  const f=await setup(t,{registered:false}),before=messageRow(f);f.setChallenge(false);
  assert.equal((await f.register()).error?.data.reason,'challenge_failed');
  assert.equal(choiceRow(f).state,'pending'); assert.equal(choiceRow(f).secret,null);
  assert.equal(choiceRow(f).verified_at,null); assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,false);
  assert.deepEqual(messageRow(f),before);
  assert.equal(f.calls[1].headers['webhook-signature'],signature(f.calls[1],choiceKey));
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,503);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_updates').get().n,0);
});

test('failed choice rotation preserves the active key and message, then successful rotation overlaps only choice keys for 120 seconds',async t=>{
  const f=await setup(t),before=messageRow(f),original=choiceRow(f);f.setChallenge(false);
  assert.equal((await f.register(rotatedKey)).error?.data.reason,'challenge_failed');
  assert.equal(choiceRow(f).secret,choiceKey); assert.equal(choiceRow(f).verified_at,original.verified_at);
  f.setChallenge(true); f.tick(1);assert.equal((await f.register(rotatedKey)).value?.id,choiceId);
  assert.equal(choiceRow(f).previous_secret,choiceKey);assert.equal(choiceRow(f).previous_until,T+120001);
  const verification=f.calls.at(-1); assert.equal(verification.headers['webhook-signature'],signature(verification,rotatedKey));
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,200);
  let sent=f.calls.at(-1);assert.equal(sent.headers['webhook-signature'],signature(sent,rotatedKey)+' '+signature(sent,choiceKey));
  assert.ok(!sent.headers['webhook-signature'].includes(signature(sent,messageKey)));
  f.tick(120000);assert.equal((await deliverChoiceUpdate(answer(503),f.ctx)).status,200);
  sent=f.calls.at(-1);assert.equal(sent.headers['webhook-signature'],signature(sent,rotatedKey));
  assert.deepEqual(messageRow(f),before);
});

for(const [label,mutation] of [
  ['disabled',"UPDATE receiver_choice_subscription SET state='closed'"],
  ['expired','UPDATE receiver_choice_subscription SET expires_at=1'],
  ['foreign owner',"UPDATE receiver_choice_subscription SET user_id='other'"],
  ['foreign parent',"UPDATE receiver_choice_subscription SET message_subscription_id='other'"],
  ['different URL',"UPDATE receiver_choice_subscription SET url='https://callback.example.com/other'"],
  ['unverified','UPDATE receiver_choice_subscription SET verified_at=NULL'],
])test(label+' choice cannot admit or deliver and is never reported ready',async t=>{
  const f=await setup(t);f.sql.exec(mutation);const count=f.calls.length;
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,503);
  assert.equal(f.calls.length,count);assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,false);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_updates').get().n,0);
});

test('choice registration rejects same-host different path or query, foreign URL, owner, arguments and unverified transport before callback',async t=>{
  const f=await setup(t,{registered:false}),before=messageRow(f),count=f.calls.length;
  for(const destination of ['https://callback.example.com/other',url+'?other=1','https://other.example.com/existing'])
    assert.equal((await eventLifecycle('events/subscribe',{...params('telegram.choice',choiceKey),delivery:{mode:'webhook',url:destination,secret:choiceKey}},f.ctx)).error?.data.reason,'choice_subscription_mismatch');
  assert.equal((await eventLifecycle('events/subscribe',params('telegram.choice',choiceKey),{...f.ctx,userId:'foreign'})).error?.data.reason,'receiver_owner_required');
  assert.equal((await eventLifecycle('events/subscribe',{...params('telegram.choice',choiceKey),arguments:{route:'new'}},f.ctx)).error?.data.reason,'invalid_arguments');
  globalThis.Cloudflare.compatibilityFlags.global_fetch_strictly_public=false;
  assert.equal((await f.register()).error?.data.reason,'callback_transport_unverified');
  assert.equal(f.calls.length,count);assert.deepEqual(messageRow(f),before);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM receiver_choice_subscription').get().n,0);
});

test('choice unsubscribe preserves message pending ACK-loss retry and accepted choice reads while clearing only its own signing keys',async t=>{
  const f=await setup(t),before=messageRow(f);assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,200);
  const saved={...f.sql.prepare('SELECT * FROM telegram_updates').get()},read=await readBridgeChoice({event_id:saved.event_id},f.ctx);
  f.setStatus(503);const item={updateId:503,messageId:902,messageDate:T/1000,text:'Message pending'};
  assert.equal((await deliverTextUpdate(item,f.ctx)).status,503);
  const pending={...f.sql.prepare('SELECT * FROM telegram_updates WHERE update_id=503').get()};
  await closeChoice(f);assert.deepEqual(messageRow(f),before);
  assert.equal(choiceRow(f).state,'closed');assert.equal(choiceRow(f).secret,null);assert.equal(choiceRow(f).previous_secret,null);
  assert.deepEqual({...f.sql.prepare('SELECT * FROM telegram_updates WHERE update_id=503').get()},pending);
  assert.equal((await readBridgeChoice({event_id:saved.event_id},f.ctx)).receipt,read.receipt);
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,200,'accepted choice ACK-loss retry is not new admission');
  f.tick(1000);f.setStatus(204);assert.equal((await deliverTextUpdate(item,f.ctx)).status,200);
  assert.equal(f.calls.at(-1).headers['X-MCP-Subscription-Id'],messageId);
  assert.equal(f.calls.at(-1).headers['webhook-signature'],signature(f.calls.at(-1),messageKey));
  assert.equal((await readBridgeMessage({event_id:pending.event_id},f.ctx)).ok,true);
});

async function seedLegacy(f,state) {
  const e=answer(),source={kind:'choice',question_id:'question1',answer_kind:'button'};
  const ux={v:2,route:e.route,source,choice:e.choice,payload_sha256:await relayPayloadSha256(e)};
  const context=canonicalJson({capture_version:1,verified_ux:ux,raw_update:e.update});
  const eventId='evt_tg_8a5c8c1c410641febddcb6f49afe573a91e17709c5b6496b9e8918e5c0f3babd';
  const event=JSON.stringify({eventId,name:'telegram.choice',timestamp:'2026-10-25T11:00:00.000Z',data:{event_id:eventId,update_id:502,question_id:'question1',answer_kind:'button'},cursor:null});
  f.sql.prepare("INSERT INTO telegram_updates(update_id,bot_id,chat_id,sender_id,message_id,message_date,received_at,kind,text,state,user_id,subscription_id,event_id,envelope,attempts,context_json,attachments_json) VALUES(502,100000002,100000001,100000001,801,?,?, 'choice','',?,'owner',?,?,?,1,?,'[]')").run(T/1000,T/1000,state,messageId,eventId,event,context);
  f.sql.prepare('INSERT INTO telegram_ux_event_metadata VALUES(502,?,?,?)').run(canonicalJson(e.route),canonicalJson(source),canonicalJson(e.choice));
  f.sql.prepare("INSERT INTO telegram_ux_event_registrations VALUES(?,'telegram.choice','active',2)").run(messageId);
  return eventId;
}
for(const state of ['accepted','pending','sending'])test('historical '+state+' choice remains immutable and owner/pinned-message bound, never adopted by new choice subscription',async t=>{
  const f=await setup(t,{registered:false}),eventId=await seedLegacy(f,state),before={...f.sql.prepare('SELECT * FROM telegram_updates').get()};
  const read=await readBridgeChoice({event_id:eventId},f.ctx);assert.equal(read.ok,true);
  assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,false,'legacy registration bit is not independent verification');
  await f.register();await closeChoice(f);
  assert.equal((await readBridgeChoice({event_id:eventId},f.ctx)).receipt,read.receipt);
  const calls=f.calls.length,result=await deliverChoiceUpdate(answer(),f.ctx);
  assert.equal(result.status,state==='accepted'?200:503);
  if(state!=='accepted')assert.equal(result.code,'legacy_choice_subscription_inactive');
  assert.equal(f.calls.length,calls);assert.deepEqual({...f.sql.prepare('SELECT * FROM telegram_updates').get()},before);
  assert.equal(f.sql.prepare('SELECT state FROM telegram_ux_event_registrations').get().state,'active','new lifecycle does not promote or rewrite legacy flags');
  assert.equal((await readBridgeChoice({event_id:eventId},{...f.ctx,userId:'foreign'})).ok,false);
  await eventLifecycle('events/unsubscribe',params('telegram.message',undefined),f.ctx);
  await eventLifecycle('events/subscribe',{...params('telegram.message',messageKey),delivery:{mode:'webhook',url:'https://callback.example.com/other',secret:messageKey}},{...f.ctx,fetcher:async(_url,o)=>Response.json({challenge:JSON.parse(o.body).challenge})});
  assert.equal((await readBridgeChoice({event_id:eventId},f.ctx)).ok,false);
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,503);assert.deepEqual({...f.sql.prepare('SELECT * FROM telegram_updates').get()},before);
});

test('choice verification loses its lease to a successor and cannot activate after the fence',async t=>{
  const f=await setup(t,{registered:false}),before=messageRow(f);
  f.setHook(async body=>{if(body.type==='verification'){
    f.tick(61001);f.sql.prepare("UPDATE receiver_lease SET holder='successor',expires_at=?").run(T+121001);
  }});
  assert.equal((await f.register()).error?.data.reason,'receiver_lease_lost');
  assert.equal(choiceRow(f).state,'pending');assert.equal(choiceRow(f).secret,null);
  assert.deepEqual(messageRow(f),before);assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,false);
});

test('legacy retry with missing sidecar cannot silently recreate or upgrade historical provenance',async t=>{
  const f=await setup(t,{registered:false});await seedLegacy(f,'accepted');
  f.sql.prepare('DELETE FROM telegram_ux_event_metadata').run();
  const before={...f.sql.prepare('SELECT * FROM telegram_updates').get()},calls=f.calls.length;
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,409);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_ux_event_metadata').get().n,0);
  assert.deepEqual({...f.sql.prepare('SELECT * FROM telegram_updates').get()},before);assert.equal(f.calls.length,calls);
});

test('expired choice-delivery lease cannot send after choice unsubscribe takes the fence', {timeout:5000},async t=>{
  const f=await setup(t),base=f.DB;let start,release,once=true;
  const started=new Promise(resolve=>{start=resolve;}),resume=new Promise(resolve=>{release=resolve;});
  const db={prepare(query){const statement=base.prepare(query);if(!query.startsWith("UPDATE telegram_updates SET state='sending'"))return statement;return {bind(...args){const bound=statement.bind(...args);return {...bound,async run(){if(once){once=false;start();await resume;}return bound.run();}};}};}};
  const pending=deliverChoiceUpdate(answer(),{...f.ctx,db});await started;f.tick(61001);
  assert.deepEqual((await closeChoice(f)).value,{});release();
  assert.equal((await pending).code,'receiver_lease_lost');assert.equal(f.calls.length,2);
  const row=f.sql.prepare('SELECT state,attempts FROM telegram_updates').get();assert.equal(row.state,'pending');assert.equal(row.attempts,0);
});

test('additive choice migration preserves every historical table and creates no registration or queue adoption',async t=>{
  const f=await setup(t,{registered:false});await seedLegacy(f,'pending');
  f.sql.exec('DROP TABLE receiver_choice_subscription');
  const tables=['receiver_owner','receiver_control','receiver_subscription','telegram_updates','telegram_ux_event_metadata','telegram_ux_event_registrations'];
  const snapshot=()=>tables.map(name=>f.sql.prepare(`SELECT * FROM ${name}`).all());const before=snapshot();
  f.sql.exec(readFileSync(new URL('../drizzle/0006_choice_subscription.sql',import.meta.url),'utf8'));
  assert.deepEqual(snapshot(),before);assert.equal(f.sql.prepare('SELECT count(*) n FROM receiver_choice_subscription').get().n,0);
  assert.equal((await bridgeStatus(f.ctx)).choice_registration_active,false);
  assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).code,'legacy_choice_subscription_inactive');
  assert.deepEqual(snapshot(),before);
});

test('choice verification attempt budget is independent and normalized full callback equality does not broaden the destination',async t=>{
  const f=await setup(t,{registered:false}),before=messageRow(f);f.setChallenge(false);
  for(let i=0;i<3;i++)assert.equal((await f.register()).error?.data.reason,'challenge_failed');
  assert.equal((await f.register()).error?.data.reason,'verification_attempt_limit');
  assert.equal(f.calls.length,4);assert.deepEqual(messageRow(f),before);
  f.tick(120001);f.setChallenge(true);
  const result=await eventLifecycle('events/subscribe',{...params('telegram.choice',choiceKey),delivery:{mode:'webhook',url:'https://CALLBACK.example.com:443/existing',secret:choiceKey}},f.ctx);
  assert.equal(result.value?.id,choiceId);assert.equal(choiceRow(f).url,url);
  assert.deepEqual(messageRow(f),before);
});

test('pending independent choice reads and delivery remain unavailable after disable, expiry or foreign binding, without changing durable bytes',async t=>{
  const f=await setup(t);f.setStatus(503);await deliverChoiceUpdate(answer(),f.ctx);
  const saved={...f.sql.prepare('SELECT * FROM telegram_updates').get()},original=choiceRow(f);
  assert.equal((await readBridgeChoice({event_id:saved.event_id},f.ctx)).ok,true);
  for(const [column,value] of [['state','closed'],['expires_at',1],['user_id','foreign'],['message_subscription_id','foreign'],['url',url+'?other=1']]) {
    f.sql.prepare(`UPDATE receiver_choice_subscription SET ${column}=?`).run(value);const count=f.calls.length;
    assert.equal((await readBridgeChoice({event_id:saved.event_id},f.ctx)).ok,false);
    assert.equal((await deliverChoiceUpdate(answer(),f.ctx)).status,503);assert.equal(f.calls.length,count);
    assert.deepEqual({...f.sql.prepare('SELECT * FROM telegram_updates').get()},saved);
    f.sql.prepare(`UPDATE receiver_choice_subscription SET ${column}=?`).run(original[column]);
  }
});
