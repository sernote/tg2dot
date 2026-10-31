import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { createRuntime } from '../tgcloud/lib/dotBridge.js';

const NOW = 1792797000000;
class BotApiError extends Error {
  constructor(code, description = 'Forbidden: bot was blocked by the user') {
    super(description); Object.assign(this, {code,description,method:'sendMessage',parameters:{}});
  }
}
function proof(changes={}) {
  return {v:1,bot_id:90001,chat_id:10001,sender_id:10001,message_id:701,update_id:501,message_date:NOW/1000,received_at:NOW/1000,text_sha256:'a'.repeat(64),...changes};
}
function context(receipt=true, changes={}) {
  return {contract:'dot-bridge-management-v1',owner_id:'owner-a',bot_id:90001,...(receipt?{receipt_proof:proof()}:{}),...changes};
}
// Node SQLite is test-only. Runtime uses the documented async SDK raw API.
function database(path=':memory:') {
  const sql = new DatabaseSync(path);
  const invoke = (q,p={}) => { assert.equal(typeof q,'string'); assert.ok(p && !Array.isArray(p)); return [sql.prepare(q),p]; };
  const db={
    async get(q,p) {const [s,v]=invoke(q,p); return s.get(v) ?? null;},
    async all(q,p) {const [s,v]=invoke(q,p); return s.all(v);},
    async run(q,p) {const [s,v]=invoke(q,p), r=s.run(v); return {rowsAffected:Number(r.changes),lastInsertRowid:Number(r.lastInsertRowid),rows:[]};}
  };
  return {sql,db};
}
function fixture(t, options={}) {
  const d=database(options.path);
  if(options.initialize!==false) {
    // The fixture schema is the approved contract, not a mocked DB query parser.
    d.sql.exec(`
      CREATE TABLE dot_bridge_config(singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner_id TEXT NOT NULL,bot_id INTEGER NOT NULL CHECK(bot_id>0),chat_id INTEGER NOT NULL CHECK(chat_id>0),sender_id INTEGER NOT NULL CHECK(sender_id=chat_id),enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)));
      CREATE TABLE dot_bridge_attempts(attempt_key TEXT PRIMARY KEY,kind TEXT NOT NULL,owner_id TEXT NOT NULL,text_hash TEXT NOT NULL,state TEXT NOT NULL,attempted_at INTEGER NOT NULL,telegram_message_id INTEGER,result_code TEXT,telegram_http_status INTEGER,rejection_reason TEXT);
      CREATE TABLE dot_bridge_progress(event_key TEXT PRIMARY KEY,owner_id TEXT NOT NULL,began_at INTEGER NOT NULL,reaction_state TEXT NOT NULL,draft_state TEXT NOT NULL,last_draft_at INTEGER NOT NULL,last_draft_text TEXT NOT NULL DEFAULT '');
      CREATE TABLE dot_bridge_operations(event_key TEXT PRIMARY KEY,holder TEXT NOT NULL,started_at INTEGER NOT NULL);
      INSERT INTO dot_bridge_config VALUES(1,'owner-a',90001,10001,10001,1);
    `);
  }
  t.after(()=>{if(d.sql.isOpen)d.sql.close();});
  const calls=[]; let time=NOW;
  const invoke=async(method,params={})=>{
    calls.push({method,params}); await options.before?.(method,params);
    if(options.fail===method)throw Error('do-not-expose-secret');
    if(options.reject===method)throw new BotApiError(options.errorCode??403,options.description);
    if(method==='getMe')return options.identity??{id:90001,is_bot:true};
    if(['setMessageReaction','sendMessageDraft'].includes(method))return true;
    if(['sendMessage','editMessageText'].includes(method))return options.result??{message_id:params.message_id??702,chat:{id:10001,type:'private'},text:params.text};
    throw Error(`Unexpected Telegram API method ${method}`);
  };
  const api=Object.fromEntries(['getMe','sendMessage','editMessageText','setMessageReaction','sendMessageDraft'].map(k=>[k,p=>invoke(k,p)]));
  const runtime=createRuntime({db:options.wrapDb?.(d.db)??d.db,api,BotApiError,crypto:webcrypto,now:()=>time});
  return {...d,calls,runtime,tick:ms=>time+=ms,call:(operation,args={},ctx=context(!['notify','status'].includes(operation)))=>runtime({operation,args},ctx)};
}
const sends=f=>f.calls.filter(c=>c.method==='sendMessage');
const drafts=f=>f.calls.filter(c=>c.method==='sendMessageDraft');
const next=()=>new Promise(r=>setImmediate(r));

test('reply uses fixed owner and original message, durable exact-text replay sends only once',async t=>{
  const f=fixture(t), args={text:'Answer'};
  assert.equal((await f.call('reply',args)).status,'sent');
  assert.deepEqual(sends(f).map(c=>c.params),[{chat_id:10001,text:'Answer',reply_parameters:{message_id:701,allow_sending_without_reply:false},link_preview_options:{is_disabled:true}}]);
  const count=f.calls.length;
  assert.equal((await f.call('reply',args)).replayed,true);
  assert.equal((await f.call('reply',{text:'Changed'})).code,'reply_already_attempted_with_other_text');
  assert.equal(f.calls.length,count);
});

test('notify has no reply selector, exact key is locked across concurrent calls',async t=>{
  const f=fixture(t), args={notification_key:'task_done',text:'Done'};
  await Promise.all(Array.from({length:12},()=>f.call('notify',args)));
  assert.deepEqual(sends(f).map(c=>c.params),[{chat_id:10001,text:'Done',link_preview_options:{is_disabled:true}}]);
  assert.equal((await f.call('notify',{...args,text:'Other'})).code,'notification_key_content_mismatch');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,1);
});
test('completion edits the sole confirmed reply once',async t=>{
  const f=fixture(t);
  assert.equal((await f.call('complete',{text:'Done'})).code,'confirmed_reply_required');
  await f.call('reply',{text:'Working'});
  assert.equal((await f.call('complete',{text:'Done'})).status,'sent');
  assert.equal((await f.call('complete',{text:'Done'})).replayed,true);
  assert.equal((await f.call('complete',{text:'Other'})).code,'completion_already_attempted_with_other_text');
  assert.deepEqual(f.calls.filter(c=>c.method==='editMessageText').map(c=>c.params),[{chat_id:10001,message_id:702,text:'Done',link_preview_options:{is_disabled:true}}]);
});
for(const operation of ['reply','complete','notify'])for(const mode of ['network','reject','malformed'])test(`${operation} ${mode} outcome never retries`,async t=>{
  const method=operation==='complete'?'editMessageText':'sendMessage';
  const options=mode==='network'?{fail:method}:mode==='reject'?{reject:method}:{result:{message_id:702,chat:{id:999,type:'private'},text:'Answer'}};
  // Completion's prerequisite is installed through real SQL so the failing external method is isolated.
  const f=fixture(t,options);
  if(operation==='complete')f.sql.prepare('INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES(?,?,?,?,?,?,?)').run('reply:90001:501','reply','owner-a','a'.repeat(64),'sent',NOW,702);
  const args={text:'Answer',...(operation==='notify'?{notification_key:'fixed_key'}:{})};
  const first=await f.call(operation,args), count=f.calls.length;
  assert.equal(first.status,mode==='reject'?'rejected':'ambiguous');
  assert.equal(first.automatic_retry_allowed,false);
  assert.equal((await f.call(operation,args)).replayed,true);
  assert.equal(f.calls.length,count);
  assert.ok(!JSON.stringify(first).includes('do-not-expose-secret'));
});
test('SDK BotApiError codes map conservatively with allowlisted diagnostics',async t=>{
  for(const [errorCode,wantCode,wantState] of [[400,'telegram_rejected','rejected'],[401,'telegram_auth_failed','rejected'],[403,'telegram_rejected','rejected'],[404,'telegram_rejected','rejected'],[409,'telegram_conflict','rejected'],[429,'telegram_rate_limited','rejected'],[500,'telegram_response_uncertain','ambiguous']]){
    const f=fixture(t,{reject:'sendMessage',errorCode,description:'private diagnostic do-not-expose-secret'});
    const r=await f.call('notify',{notification_key:'key',text:'x'});
    assert.equal(r.code,wantCode); assert.equal(r.status,wantState);
    assert.ok(!JSON.stringify(r).includes('do-not-expose-secret'));
  }
});
test('generic thrown objects cannot masquerade as confirmed API rejections',async t=>{
  const f=fixture(t,{before:method=>{if(method==='sendMessage')throw {code:403,description:'secret'};}});
  assert.equal((await f.call('reply',{text:'x'})).status,'ambiguous');
});
test('reservation failure never sends; committed reservation acknowledgement loss remains locked',async t=>{
  for(const committed of [false,true]){
    const f=fixture(t,{wrapDb:db=>({...db,async run(q,p){if(q.startsWith('INSERT OR IGNORE INTO dot_bridge_attempts')){if(committed)await db.run(q,p);throw Error('storage down');}return db.run(q,p);}})});
    assert.equal((await f.call('notify',{notification_key:'key',text:'x'})).ok,false);
    assert.equal(sends(f).length,0);
    if(committed)assert.equal((await f.call('notify',{notification_key:'key',text:'x'})).status,'ambiguous');
  }
});
test('failed outcome persistence leaves durable sending row and prevents resends',async t=>{
  const f=fixture(t,{wrapDb:db=>({...db,async run(q,p){if(q.startsWith('UPDATE dot_bridge_attempts'))throw Error('lost storage acknowledgement');return db.run(q,p);}})});
  assert.equal((await f.call('reply',{text:'x'})).code,'send_outcome_storage_uncertain');
  assert.equal((await f.call('reply',{text:'x'})).status,'ambiguous');
  assert.equal(sends(f).length,1);
});
test('durable attempt survives runtime/database restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dot-bridge-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'state.sqlite');const first=fixture(t,{path,fail:'sendMessage'});
  assert.equal((await first.call('notify',{notification_key:'stable',text:'x'})).status,'ambiguous');
  first.sql.close(); const second=fixture(t,{path,initialize:false});
  assert.equal((await second.call('notify',{notification_key:'stable',text:'x'})).status,'ambiguous');
  assert.equal(second.calls.length,0);
});
test('begin launches independently tracked eyes and empty Thinking draft, without consuming reply',async t=>{
  const f=fixture(t); assert.equal((await f.call('begin')).ok,true);
  assert.deepEqual(f.calls.map(c=>c.method),['getMe','setMessageReaction','sendMessageDraft']);
  assert.deepEqual(f.calls[1].params,{chat_id:10001,message_id:701,reaction:[{type:'emoji',emoji:'👀'}],is_big:false});
  assert.deepEqual(drafts(f).map(c=>c.params),[{chat_id:10001,draft_id:701,text:''}]);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
  assert.equal((await f.call('begin',{text:'Not a replacement'})).replayed,true);
  assert.equal(drafts(f).length,1);
  assert.equal((await f.call('reply',{text:'Final'})).status,'sent');
});
test('optional draft text preserves last confirmed value; throttled update does not change text',async t=>{
  const f=fixture(t); await f.call('begin',{text:'First'});
  assert.equal((await f.call('keep',{text:'Throttled'})).replayed,true);
  f.tick(15000);assert.equal((await f.call('keep')).ok,true);
  f.tick(15000);assert.equal((await f.call('keep',{text:'Second'})).ok,true);
  f.tick(15000);assert.equal((await f.call('keep')).ok,true);
  assert.deepEqual(drafts(f).map(c=>c.params.text),['First','First','Second','Second']);
  assert.equal(f.sql.prepare('SELECT last_draft_text FROM dot_bridge_progress').get().last_draft_text,'Second');
});
test('explicit empty draft clears text, Unicode upper bound is accepted',async t=>{
  const f=fixture(t); await f.call('begin',{text:'я'.repeat(4000)});f.tick(15000);
  await f.call('keep',{text:''});f.tick(15000);await f.call('keep');
  assert.deepEqual(drafts(f).map(c=>c.params.text.length),[4000,0,0]);
});
test('keep requires begin and stops after final attempt or 30-minute activity window',async t=>{
  const f=fixture(t);assert.equal((await f.call('keep')).code,'response_not_started');
  await f.call('begin');f.tick(1800001);
  assert.equal((await f.call('keep')).code,'response_activity_expired');
  await f.call('reply',{text:'Done'});
  assert.equal((await f.call('keep')).code,'response_already_finished');
});
test('ambiguous reaction is not retried, confirmed draft may refresh',async t=>{
  const f=fixture(t,{fail:'setMessageReaction'}), r=await f.call('begin');
  assert.equal(r.read_indication,'ambiguous');assert.equal(r.thinking,'sent');
  f.tick(15000);await f.call('keep');
  assert.equal(f.calls.filter(c=>c.method==='setMessageReaction').length,1);assert.equal(drafts(f).length,2);
});
test('ambiguous draft and its unconfirmed text cannot refresh; final reply remains available',async t=>{
  let n=0;const f=fixture(t,{before:method=>{if(method==='sendMessageDraft' && ++n===2)throw Error('uncertain');}});
  await f.call('begin',{text:'Confirmed'});f.tick(15000);
  assert.equal((await f.call('keep',{text:'Unconfirmed'})).thinking,'ambiguous');
  f.tick(15000);assert.equal((await f.call('keep')).code,'draft_outcome_uncertain');
  assert.equal(f.sql.prepare('SELECT last_draft_text FROM dot_bridge_progress').get().last_draft_text,'Confirmed');
  assert.equal((await f.call('reply',{text:'Final'})).status,'sent');
});
test('draft persistence failure locks refresh without consuming final reply',async t=>{
  const f=fixture(t,{wrapDb:db=>({...db,async run(q,p){if(q.startsWith('UPDATE dot_bridge_progress SET draft_state=') && q.includes('last_draft_text='))throw Error('storage uncertain');return db.run(q,p);}})});
  assert.equal((await f.call('begin',{text:'Not confirmed in DB'})).ok,false);f.tick(15000);
  assert.equal((await f.call('keep')).code,'draft_outcome_uncertain');
  assert.equal((await f.call('reply',{text:'Final'})).status,'sent');
});
test('operation holds until both parallel API calls settle, even past legacy lease timeout',async t=>{
  const reaction=Promise.withResolvers(),draft=Promise.withResolvers();
  const f=fixture(t,{before:method=>method==='setMessageReaction'?reaction.promise:method==='sendMessageDraft'?draft.promise:undefined});
  const pending=f.call('begin');t.after(async()=>{reaction.resolve();draft.resolve();await pending;});
  await next();f.tick(120000);draft.resolve();await next();
  assert.equal((await f.call('reply',{text:'No racing reply'})).code,'bridge_operation_in_progress');
  assert.equal(sends(f).length,0);
  reaction.resolve();assert.equal((await pending).ok,true);
  assert.equal((await f.call('reply',{text:'After both settled'})).status,'sent');
});
test('reaction storage failure still waits for outstanding draft before releasing lock',async t=>{
  const draft=Promise.withResolvers();let settled=false;
  const f=fixture(t,{before:method=>method==='sendMessageDraft'?draft.promise:undefined,wrapDb:db=>({...db,async run(q,p){if(q.startsWith('UPDATE dot_bridge_progress SET reaction_state='))throw Error('lost');return db.run(q,p);}})});
  const pending=f.call('begin').then(r=>{settled=true;return r;});t.after(async()=>{draft.resolve();await pending;});
  await next();assert.equal(settled,false);assert.equal((await f.call('reply',{text:'Wait'})).code,'bridge_operation_in_progress');
  draft.resolve();assert.equal((await pending).ok,false);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_operations').get().n,0);
});
test('abandoned operation lock is never reclaimed by time passage or restart',async t=>{
  const f=fixture(t);f.sql.prepare('INSERT INTO dot_bridge_operations VALUES(?,?,?)').run('90001:501','abandoned',NOW-9999999);
  f.tick(900000);assert.equal((await f.call('reply',{text:'No unsafe reclaim'})).code,'bridge_operation_in_progress');
  const status=await f.call('status',{},context());assert.equal(status.event.operation_locked,true);assert.equal(f.calls.length,0);
});
test('all mutation operations reject disabled config but local status remains available',async t=>{
  const f=fixture(t);await f.call('notify',{notification_key:'done',text:'x'});const before=f.calls.length;
  f.sql.exec('UPDATE dot_bridge_config SET enabled=0');
  for(const operation of ['reply','complete','begin','keep','notify']){
    const args=operation==='notify'?{notification_key:'new',text:'x'}:['reply','complete'].includes(operation)?{text:'x'}:{};
    assert.equal((await f.call(operation,args)).code,'bridge_not_active');
  }
  const status=await f.call('status',{notification_key:'done'});
  assert.equal(status.standalone_send_available,false);assert.equal(status.outcome.status,'sent');assert.equal(f.calls.length,before);
});
test('local status returns durable notification and receipt state without text or destinations',async t=>{
  const f=fixture(t);await f.call('begin',{text:'Hidden draft'});await f.call('reply',{text:'Hidden answer'});await f.call('notify',{notification_key:'key',text:'Hidden notification'});
  const n=f.calls.length,status=await f.call('status',{notification_key:'key'},context());
  assert.equal(status.outcome.status,'sent');assert.equal(status.event.reply.status,'sent');assert.equal(status.event.progress.thinking,'sent');assert.equal(status.telegram_contacted,false);assert.equal(f.calls.length,n);
  for(const privateValue of ['Hidden','10001','90001','owner-a'])assert.ok(!JSON.stringify(status).includes(privateValue));
});
test('public MiniApp identity and arbitrary ctx cannot authorize this management-only contract',async t=>{
  const f=fixture(t);
  for(const ctx of [undefined,null,{},context(true,{contract:'other'}),context(true,{owner_id:'other'}),context(true,{bot_id:42}),context(true,{initData:{user:{id:10001}}}),{initData:{user:{id:10001}}},context(true,{arbitrary:'x'})]){
    assert.equal((await f.runtime({operation:'reply',args:{text:'x'}},ctx)).ok,false);
  }
  assert.equal(f.calls.length,0);
});
test('receipt proof structure, freshness, private binding and strict selectors fail closed',async t=>{
  const f=fixture(t);
  for(const change of [{v:2},{bot_id:42},{chat_id:42},{sender_id:42},{message_id:0},{update_id:0},{received_at:NOW/1000-86401},{received_at:NOW/1000+61},{message_date:NOW/1000+61},{text_sha256:'bad'},{unexpected:true}]){
    assert.equal((await f.call('reply',{text:'x'},context(true,{receipt_proof:proof(change)}))).ok,false);
  }
  assert.equal((await f.call('reply',{text:'x'},context(false))).ok,false);
  assert.equal(f.calls.length,0);
});
test('strict fixed operation/input shape rejects source, URL, destination, receipt and formatting selectors',async t=>{
  const f=fixture(t);
  for(const [operation,args] of [['reply',{text:'x',chat_id:10002}],['reply',{text:'x',receipt:'raw'}],['reply',{text:'x',parse_mode:'HTML'}],['begin',{text:null}],['begin',{text:42}],['keep',{text:'x'.repeat(4001)}],['reply',{text:''}],['reply',{text:' '}],['notify',{notification_key:'a.b',text:'x'}],['notify',{notification_key:'x'.repeat(81),text:'x'}],['status',{url:'https://evil.test'}],['reset',{}],['deploy',{}],['run',{source:'anything'}]]){
    assert.equal((await f.call(operation,args)).ok,false);
  }
  assert.equal((await f.runtime({operation:'reply',args:{text:'x'},source:'evil'},context())).ok,false);
  assert.equal(f.calls.length,0);
});
test('getMe must return an unwrapped matching bot; no mutation after changed/malformed identity',async t=>{
  for(const identity of [{id:90002,is_bot:true},{id:90001,is_bot:false},{ok:true,result:{id:90001,is_bot:true}}]){
    const f=fixture(t,{identity});assert.equal((await f.call('reply',{text:'x'})).ok,false);
    assert.deepEqual(f.calls.map(c=>c.method),['getMe']);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
  }
});

test('status reconciliation includes exact text hashes but mutation results omit them',async t=>{
  const f=fixture(t), sent=await f.call('notify',{notification_key:'key',text:'abc'});
  assert.equal(Object.hasOwn(sent,'text_hash'),false);
  const status=await f.call('status',{notification_key:'key'});
  assert.equal(status.outcome.text_hash,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  await f.call('begin',{text:'abc'});await f.call('reply',{text:'abc'});await f.call('complete',{text:'abc'});
  const event=(await f.call('status',{},context())).event;
  assert.equal(event.reply.text_hash,status.outcome.text_hash);assert.equal(event.completion.text_hash,status.outcome.text_hash);assert.equal(event.progress.last_confirmed_text_hash,status.outcome.text_hash);
});
test('disabling while identity check is pending prevents later outbound dispatch',async t=>{
  const gate=Promise.withResolvers();const f=fixture(t,{before:method=>method==='getMe'?gate.promise:undefined});
  const pending=f.call('notify',{notification_key:'disable_race',text:'Do not dispatch'});await next();
  f.sql.exec('UPDATE dot_bridge_config SET enabled=0');gate.resolve();assert.equal((await pending).ok,false);assert.equal(sends(f).length,0);
});
