import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { SCHEMA } from '../tgcloud/lib/schema-init.js';
import { INBOX_SCHEMA, INGRESS_CONTROL_SCHEMA } from '../tgcloud/lib/dotIngress.js';
import { RELAY_SCHEMA } from '../tgcloud/lib/dotRelay.js';
import { createRuntime } from '../tgcloud/lib/dotBridge.js';
import { canonicalJson, relayIdentity, relayPayloadSha256 } from '../tgcloud/lib/ux-contract.js';
const moduleUrl = new URL('../tgcloud/lib/ux-schema.js', import.meta.url);
const binding = { owner_id: 'owner-a', bot_id: 90001, chat_id: 10001, sender_id: 10001 };
const ctx = { contract: 'dot-bridge-management-v1', owner_id: 'owner-a', bot_id: 90001 };
const route = { kind: 'topic', thread_id: 7 };
const NOW = 1792926000000;
async function subject() {
  assert.ok(existsSync(moduleUrl), 'Task2 additive UX storage module must exist');
  return import(moduleUrl);
}
function fixture(t, options = {}) {
  const sql = new DatabaseSync(':memory:'); t.after(() => sql.close());
  for (const table of SCHEMA) sql.exec(table.sql);
  sql.prepare('INSERT INTO dot_bridge_config VALUES(1,?,?,?,?,1)').run(binding.owner_id, binding.bot_id, binding.chat_id, binding.sender_id);
  const calls = [];
  const db = {
    async get(q,p={}) { return sql.prepare(q).get(p) ?? null; },
    async all(q,p={}) { return sql.prepare(q).all(p); },
    async run(q,p={}) { options.beforeRun?.(q,p); const r=sql.prepare(q).run(p); options.afterRun?.(q,p); return {rowsAffected:Number(r.changes)}; },
  };
  const api = { async getMe() { calls.push('getMe'); return options.identity ?? {id:90001,is_bot:true}; }, async sendMessage(p) { calls.push('sendMessage'); return {message_id:702,chat:{id:10001,type:'private'},text:p.text}; } };
  return {sql,db,api,calls};
}
const uxTables = f => f.sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'dot_bridge_ux_%' OR name IN ('dot_bridge_topics','dot_bridge_questions','dot_bridge_question_options','dot_bridge_question_actions','dot_bridge_indications')) ORDER BY name").all().map(r=>r.name);
const v1Snapshot = f => SCHEMA.map(({name})=>({name,sql:f.sql.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name).sql,rows:f.sql.prepare('SELECT * FROM '+name).all()}));
const attempt = (changes={}) => ({attempt_key:'notify:fixed',kind:'notify',owner_id:'owner-a',payload_sha256:'b'.repeat(64),route,content_kind:'plain',question_id:null,...changes});
function answer() {
  const choice={question_id:'q1',question_message_id:702,question_message_date:NOW/1000,question_plain:'Choose',answer_kind:'button',option_id:'yes',option_label:'Yes',text:null};
  const update={update_id:501,callback_query:{id:'callback1',from:{id:10001,is_bot:false},data:'opaque_token',message:{message_id:702,date:NOW/1000,chat:{id:10001,type:'private'},from:{id:90001,is_bot:true},message_thread_id:7,text:'Choose'}}};
  return {v:2,update,route,choice,issued_at:NOW/1000};
}
function question(f) {
  f.sql.prepare("INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES('reply:90001:500','reply','owner-a',?,'sent',?,702)").run('b'.repeat(64),NOW);
  f.sql.prepare('INSERT INTO dot_bridge_ux_attempts VALUES(?,2,?,?,?,?)').run('reply:90001:500','b'.repeat(64),canonicalJson(route),'plain','q1');
  f.sql.exec(INBOX_SCHEMA);f.sql.exec(INGRESS_CONTROL_SCHEMA);
  f.sql.prepare('INSERT INTO dot_bridge_ingress_control VALUES(1,?,?,?,?,?)').run(...Object.values(binding),NOW/1000-1);
  f.sql.exec('UPDATE dot_bridge_ux_config SET enabled=1');
  f.sql.prepare('INSERT INTO dot_bridge_topics(thread_id,topic_key,owner_id,bot_id,chat_id,name,state,created_at,updated_at,lifecycle_message_id,name_updated_at,name_message_id) VALUES(?,?,?,?,?,?,?,?,?,201,1,201)').run(7,'topic',binding.owner_id,binding.bot_id,binding.chat_id,'Inbox','open',NOW,NOW);
  f.sql.prepare('INSERT INTO dot_bridge_question_options VALUES(?,?,?,?)').run('opaque_token','q1','yes','Yes');
  f.sql.prepare(`INSERT INTO dot_bridge_questions(question_id,request_key,question_key,owner_id,bot_id,chat_id,sender_id,payload_json,payload_sha256,question_plain,route_json,question_message_id,question_message_date,expires_at,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('q1','90001:500','question_key','owner-a',90001,10001,10001,'{"immutable":true}','b'.repeat(64),'Choose',canonicalJson(route),702,NOW/1000,NOW+86400000,'open',NOW);
}
test('fresh additive initialization preserves exact v1 schemas, rows, hashes, states and repeats as no-op',async t=>{
  const {initializeUx,assertUxSchema}=await subject(),f=fixture(t);
  f.sql.prepare("INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at) VALUES('notify:old','notify','owner-a',?,'ambiguous',1)").run('a'.repeat(64));
  const before=v1Snapshot(f); assert.deepEqual(await initializeUx(f,ctx),{ok:true,version:2});
  assert.equal(uxTables(f).length,9); await assertUxSchema(f.db); const after=v1Snapshot(f); assert.deepEqual(after,before);
  assert.deepEqual(await initializeUx(f,ctx),{ok:true,version:2}); assert.deepEqual(v1Snapshot(f),before);
  assert.deepEqual({...f.sql.prepare('SELECT * FROM dot_bridge_ux_config').get()},{singleton:1,...binding,enabled:0,topic_activation_at:null,question_admission_enabled:0});
});
test('initializer requires exact management binding and verifies bot before any write',async t=>{
  const {initializeUx}=await subject();
  for(const context of [{}, {...ctx,owner_id:'other'}, {...ctx,bot_id:2}, {...ctx,initData:{}}]) {
    const f=fixture(t); assert.equal((await initializeUx(f,context)).ok,false); assert.equal(uxTables(f).length,0); assert.equal(f.calls.length,0);
  }
  const f=fixture(t,{identity:{id:2,is_bot:true}}); assert.equal((await initializeUx(f,ctx)).ok,false); assert.equal(uxTables(f).length,0);
});
test('wrong known schema or triggers reject before adding any tables',async t=>{
  const {initializeUx,assertUxSchema}=await subject();
  for(const bad of ['CREATE TABLE dot_bridge_ux_requests(event_key TEXT)','CREATE TABLE dot_bridge_indications(request_key TEXT)',"CREATE TRIGGER bad AFTER UPDATE ON dot_bridge_attempts BEGIN SELECT 1; END",'DROP TABLE dot_bridge_progress','CREATE TABLE dot_bridge_inbox(update_id INTEGER)', 'CREATE TABLE dot_bridge_relay_config(singleton INTEGER)']) {
    const f=fixture(t); f.sql.exec(bad); const before=uxTables(f); assert.equal((await initializeUx(f,ctx)).code,'existing_schema_mismatch'); assert.deepEqual(uxTables(f),before); assert.equal(f.calls.length,0);
  }
  const f=fixture(t); await initializeUx(f,ctx); f.sql.exec('CREATE TRIGGER bad AFTER UPDATE ON dot_bridge_questions BEGIN SELECT 1; END'); await assert.rejects(assertUxSchema(f.db),/existing_schema_mismatch/);
});
for (const [name,literal] of [
  ['quoted literal case drift rejects exact schema admission', "'PLAIN'"],
  ['quoted literal whitespace survives exact schema inspection', "'IF\t NOT\nEXISTS plain'"],
  ['IF NOT EXISTS text inside a quoted literal is not SQL syntax', "'IF NOT EXISTS plain'"],
]) test(name,async t=>{
  const {initializeUx,assertUxSchema,UX_SCHEMA}=await subject();
  const drifted=UX_SCHEMA.find(table=>table.name==='dot_bridge_ux_attempts').sql.replace("'plain'",literal);
  const complete=fixture(t);for(const table of UX_SCHEMA)complete.sql.exec(table.name==='dot_bridge_ux_attempts'?drifted:table.sql);
  await assert.rejects(assertUxSchema(complete.db),/existing_schema_mismatch/);
  const partial=fixture(t);partial.sql.exec(drifted);const before=uxTables(partial);
  assert.equal((await initializeUx(partial,ctx)).code,'existing_schema_mismatch');assert.deepEqual(uxTables(partial),before);assert.equal(partial.calls.length,0);
});
test('present exact optional v1 ingress/relay subsystems are preserved and validated',async t=>{
  const {initializeUx}=await subject(),f=fixture(t); for(const q of [INBOX_SCHEMA,INGRESS_CONTROL_SCHEMA,RELAY_SCHEMA])f.sql.exec(q);
  assert.equal((await initializeUx(f,ctx)).ok,true); f.sql.exec('CREATE TRIGGER bad AFTER UPDATE ON dot_bridge_inbox BEGIN SELECT 1; END'); assert.equal((await initializeUx(f,ctx)).code,'existing_schema_mismatch');
});
test('partial initialization resumes known missing tables without rewriting binding',async t=>{
  const {initializeUx,UX_SCHEMA}=await subject(),f=fixture(t); for(const table of UX_SCHEMA.slice(0,3))f.sql.exec(table.sql);
  assert.equal((await initializeUx(f,ctx)).ok,true); assert.equal(uxTables(f).length,9);
  f.sql.prepare("UPDATE dot_bridge_ux_config SET owner_id='other'").run(); assert.equal((await initializeUx(f,ctx)).code,'existing_binding_mismatch');
});
test('partial DDL crash safely resumes and never toggles activation',async t=>{
  const {initializeUx}=await subject();let once=true;
  const f=fixture(t,{afterRun:q=>{if(once&&q.includes('CREATE TABLE')&&q.includes('dot_bridge_ux_requests')){once=false;throw Error('crash');}}});
  assert.equal((await initializeUx(f,ctx)).ok,false); assert.equal(uxTables(f).length,3); assert.equal((await initializeUx(f,ctx)).ok,true);
  f.sql.prepare('UPDATE dot_bridge_ux_config SET enabled=1,topic_activation_at=1792926000').run(); assert.equal((await initializeUx(f,ctx)).ok,true); assert.equal(f.sql.prepare('SELECT topic_activation_at FROM dot_bridge_ux_config').get().topic_activation_at,1792926000);
});
test('v1 owned attempt cannot be converted to v2 when sidecar is absent',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t); await initializeUx(f,ctx);
  f.sql.prepare("INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at) VALUES('notify:fixed','notify','owner-a',?,'ambiguous',1)").run('b'.repeat(64));
  await assert.rejects(createUxStorage({...f,now:()=>NOW}).reserveAttempt(attempt()),/ux_attempt_version_conflict/); assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n,0);
});
test('v2 reservation shares existing attempt key, exact replay and immutable metadata',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t);await initializeUx(f,ctx); const storage=createUxStorage({...f,now:()=>NOW});
  assert.equal((await storage.reserveAttempt(attempt())).reserved,true); assert.equal((await storage.reserveAttempt(attempt())).reserved,false);
  await assert.rejects(storage.reserveAttempt(attempt({route:{kind:'legacy_general'}})),/ux_attempt_payload_conflict/);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,1); assert.equal(f.sql.prepare('SELECT payload_version FROM dot_bridge_ux_attempts').get().payload_version,2);
  const runtime=createRuntime({...f,crypto:webcrypto,now:()=>NOW}); const before=f.calls.length;
  assert.equal((await runtime({operation:'notify',args:{notification_key:'fixed',text:'legacy'}},ctx)).ok,false);assert.equal(f.calls.length,before);
});
test('sidecar-first crash blocks v1 and permits only exact v2 reservation resume',async t=>{
  const {initializeUx,createUxStorage}=await subject();let crash=false;
  const f=fixture(t,{afterRun:q=>{if(crash&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_ux_attempts')){crash=false;throw Error('crash');}}}); await initializeUx(f,ctx);const storage=createUxStorage({...f,now:()=>NOW});crash=true;
  await assert.rejects(storage.reserveAttempt(attempt()),/crash/); assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
  assert.equal((await createRuntime({...f,crypto:webcrypto,now:()=>NOW})({operation:'notify',args:{notification_key:'fixed',text:'legacy'}},ctx)).ok,false);
  assert.equal(f.calls.filter(c=>c==='sendMessage').length,0);assert.equal((await storage.reserveAttempt(attempt())).reserved,true);
});
test('malformed existing attempt keys never reserve sidecars',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t);await initializeUx(f,ctx);const storage=createUxStorage({...f,now:()=>NOW});
  for(const attempt_key of ['notify:','notify:a/b','reply:90001:0','reply:090001:501'])await assert.rejects(storage.reserveAttempt(attempt({attempt_key,kind:attempt_key.startsWith('reply:')?'reply':'notify'})),/invalid_ux_attempt/);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n,0);
});
test('v1 completion cannot edit a confirmed v2 reply without its admitted UX payload',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t);await initializeUx(f,ctx);await createUxStorage({...f,now:()=>NOW}).reserveAttempt(attempt({attempt_key:'reply:90001:501',kind:'reply'}));f.sql.exec("UPDATE dot_bridge_attempts SET state='sent',telegram_message_id=702");
  const proof={v:1,bot_id:90001,chat_id:10001,sender_id:10001,message_id:701,update_id:501,message_date:NOW/1000,received_at:NOW/1000,text_sha256:'a'.repeat(64)};
  const result=await createRuntime({...f,crypto:webcrypto,now:()=>NOW})({operation:'complete',args:{text:'legacy edit'}},{...ctx,receipt_proof:proof});assert.equal(result.code,'confirmed_reply_required');assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_attempts WHERE kind='complete'").get().n,0);
});
test('concurrent v2 reservations admit exactly one first primary reservation',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t);await initializeUx(f,ctx);const storage=createUxStorage({...f,now:()=>NOW});
  const results=await Promise.all(Array.from({length:12},()=>storage.reserveAttempt(attempt())));assert.equal(results.filter(r=>r.reserved).length,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,1);
});
test('v1 primary INSERT atomically excludes a sidecar admitted after its optimistic reads',async t=>{
  const {initializeUx}=await subject();let race=false;
  const f=fixture(t,{beforeRun:q=>{if(race&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_attempts')){race=false;f.sql.prepare('INSERT INTO dot_bridge_ux_attempts VALUES(?,2,?,?,?,NULL)').run('notify:fixed','b'.repeat(64),canonicalJson(route),'plain');}}});await initializeUx(f,ctx);race=true;
  const result=await createRuntime({...f,crypto:webcrypto,now:()=>NOW})({operation:'notify',args:{notification_key:'fixed',text:'legacy'}},ctx);assert.equal(result.ok,false);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);assert.equal(f.calls.filter(c=>c==='sendMessage').length,0);
});
test('concurrent additive table creation cannot bypass final v1 format fence before API dispatch',async t=>{
  const {UX_SCHEMA}=await subject();let race=true;
  const f=fixture(t,{beforeRun:q=>{if(race&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_attempts')){race=false;for(const table of UX_SCHEMA)f.sql.exec(table.sql);f.sql.prepare('INSERT INTO dot_bridge_ux_attempts VALUES(?,2,?,?,?,NULL)').run('notify:fixed','b'.repeat(64),canonicalJson(route),'plain');}}});
  const result=await createRuntime({...f,crypto:webcrypto,now:()=>NOW})({operation:'notify',args:{notification_key:'fixed',text:'legacy'}},ctx);assert.equal(result.ok,false);assert.equal(f.calls.filter(c=>c==='sendMessage').length,0);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_attempts').get().state,'sending');
});
test('legacy sends and passive status never initialize UX storage automatically',async t=>{
  const f=fixture(t),runtime=createRuntime({...f,crypto:webcrypto,now:()=>NOW});assert.equal((await runtime({operation:'status',args:{}},ctx)).ok,true);assert.equal((await runtime({operation:'notify',args:{notification_key:'legacy_only',text:'legacy'}},ctx)).status,'sent');assert.equal(uxTables(f).length,0);
});
test('question answer and raw update survive crash before queue insertion; reconciliation is stable and idempotent',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t);await initializeUx(f,ctx);question(f);const storage=createUxStorage({...f,now:()=>NOW}),envelope=answer();
  assert.equal(await storage.acceptQuestion(envelope,binding),true);
  const row=f.sql.prepare('SELECT * FROM dot_bridge_questions').get();assert.equal(row.state,'accepted');assert.equal(row.accepted_update_id,501);assert.deepEqual(JSON.parse(row.accepted_raw_update_json),envelope.update);assert.deepEqual(JSON.parse(row.accepted_choice_json),envelope.choice);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_inbox').get().n,0);
  assert.equal(await storage.acceptQuestion({...envelope,update:{...envelope.update,update_id:502}},binding),false);
  assert.equal(await storage.reconcileAcceptedQuestions(binding),1);assert.equal(await storage.reconcileAcceptedQuestions(binding),0);
  const inbox=f.sql.prepare('SELECT * FROM dot_bridge_ux_inbox').get(); assert.equal(inbox.payload_json,canonicalJson(relayIdentity(envelope)));assert.equal(inbox.payload_sha256,await relayPayloadSha256({...envelope,issued_at:envelope.issued_at+60}));assert.equal(inbox.state,'pending');
  await assert.rejects(f.db.run("UPDATE dot_bridge_questions SET state='open' WHERE question_id='q1'",{}));
});
test('unrelayable oversized raw answer is not accepted into a durable dead end',async t=>{
  const {initializeUx,createUxStorage}=await subject(),f=fixture(t);await initializeUx(f,ctx);question(f);const envelope=answer();envelope.update.callback_query.extra='x'.repeat(66000);
  assert.equal(await createUxStorage({...f,now:()=>NOW}).acceptQuestion(envelope,binding),false);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_questions').get().state,'open');
});
test('acceptance commit-then-throw retains one answer, and queue commit-then-throw reconciles idempotently',async t=>{
  const {initializeUx,createUxStorage}=await subject();let fail=null;
  const f=fixture(t,{afterRun:q=>{if(fail&&q.startsWith(fail)){fail=null;throw Error('crash_after_commit');}}});await initializeUx(f,ctx);question(f);const storage=createUxStorage({...f,now:()=>NOW});
  fail='UPDATE dot_bridge_questions SET state';await assert.rejects(storage.acceptQuestion(answer(),binding),/crash_after_commit/);assert.equal(f.sql.prepare('SELECT accepted_update_id FROM dot_bridge_questions').get().accepted_update_id,501);assert.equal(await storage.acceptQuestion(answer(),binding),false);
  fail='INSERT OR IGNORE INTO dot_bridge_ux_inbox';await assert.rejects(storage.reconcileAcceptedQuestions(binding),/crash_after_commit/);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_inbox').get().n,1);assert.equal(await storage.reconcileAcceptedQuestions(binding),1);assert.equal(await storage.reconcileAcceptedQuestions(binding),0);
});
test('question acceptance is guarded by binding, route, expiry and confirmed target',async t=>{
  const {initializeUx,createUxStorage}=await subject();
  for(const mutate of [e=>{e.choice.question_message_id=99;},e=>{e.route={kind:'legacy_general'};},e=>{e.update.callback_query.from.id=2;},e=>{e.choice.question_plain='Other';}]){
    const f=fixture(t);await initializeUx(f,ctx);question(f);const envelope=answer();mutate(envelope);assert.equal(await createUxStorage({...f,now:()=>NOW}).acceptQuestion(envelope,binding),false);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_questions').get().state,'open');
  }
  const f=fixture(t);await initializeUx(f,ctx);question(f);assert.equal(await createUxStorage({...f,now:()=>NOW+86400001}).acceptQuestion(answer(),binding),false);
});
for(const [name,path,number] of [['Sender','../../drizzle/',13],['Receiver','../../../receiver/drizzle/',5]]) test(name+' fresh/populated additive migration preserves every v1 table and row',async t=>{
  await subject();const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());const root=new URL(path,import.meta.url),files=readdirSync(root).filter(f=>f.endsWith('.sql')).sort(),next=files.find(f=>Number(f.slice(0,4))===number);assert.equal(next,String(number).padStart(4,'0')+'_native_ux.sql');
  const older=files.filter(f=>Number(f.slice(0,4))<number);for(const file of older)sql.exec(readFileSync(new URL(file,root),'utf8'));
  sql.exec(name==='Sender'?"INSERT INTO probe_owner VALUES(1,'owner-a')":"INSERT INTO receiver_owner VALUES(1,'owner-a',1,1)");
  if(name==='Sender'){
    sql.exec("INSERT INTO telegram_serverless_transport VALUES('notify:old/notify','notify:old','owner-a','notify','notify','oldhash','ambiguous','{\"ok\":false}','old','old')");
    sql.exec("INSERT INTO mcp_event_subscription VALUES(1,'owner-a','sub-old','probe-old','https://old.test','secret','previous',17,'active',1,99,2,3)");
    sql.exec("INSERT INTO mcp_event_delivery VALUES(1,'owner-a','sub-old','event-old','old','pending',3,'unconfirmed',503)");
  }else{
    sql.exec("INSERT INTO telegram_updates(update_id,bot_id,chat_id,sender_id,message_id,message_date,received_at,kind,text,state,user_id,subscription_id,event_id,envelope,attempts) VALUES(5,90001,10001,10001,7,1,2,'text','unchanged','pending','owner-a','sub-old','event-old','old-envelope',3)");
    sql.exec("INSERT INTO receiver_subscription VALUES(1,'owner-a','sub-old','https://old.test','secret','previous',17,'active',1,99,2,3)");
  }
  const before=sql.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();const rows=before.map(({name})=>[name,sql.prepare('SELECT * FROM '+name).all()]);sql.exec(readFileSync(new URL(next,root),'utf8'));for(const entry of before)assert.equal(sql.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(entry.name).sql,entry.sql);for(const [name,saved] of rows)assert.deepEqual(sql.prepare('SELECT * FROM '+name).all(),saved);
  if(name==='Sender'){sql.exec("INSERT INTO telegram_ux_feature_state(singleton,user_id) VALUES(1,'owner-a')");assert.equal(sql.prepare('SELECT enabled FROM telegram_ux_feature_state').get().enabled,0);}else assert.equal(sql.prepare('SELECT count(*) n FROM telegram_ux_event_registrations').get().n,0);
  const fresh=new DatabaseSync(':memory:');try{for(const file of files)fresh.exec(readFileSync(new URL(file,root),'utf8'));}finally{fresh.close();}
});
test('fixed UX initializer endpoint runs in codec/timer-free VM and is present in generated closed bundle',async t=>{
  const {uxNativeSources,uxInitializeSources}=await import('../../lib/serverless-runtime-bundle.mjs');await subject();const f=fixture(t),context=vm.createContext({});const sdk=new vm.SyntheticModule(['db','api'],function(){this.setExport('db',f.db);this.setExport('api',f.api);},{context});const modules=new Map([['sdk',sdk]]);
  assert.equal(typeof uxNativeSources['endpoints/dotInitializeUx'],'string');assert.equal(typeof uxInitializeSources['lib/ux-schema'],'string');
  const load=async key=>{if(modules.has(key))return modules.get(key);const entry=new vm.SourceTextModule(uxInitializeSources[key],{context,identifier:key});modules.set(key,entry);await entry.link((specifier,from)=>specifier==='sdk'?sdk:load(new URL(specifier,'file:///'+from.identifier+'.js').pathname.slice(1,-3)));return entry;};
  const entry=await load('endpoints/dotInitializeUx');await entry.evaluate();assert.equal(vm.runInContext('typeof crypto+":"+typeof TextEncoder+":"+typeof setTimeout',context),'undefined:undefined:undefined');assert.equal((await entry.namespace.default({},ctx)).ok,true);assert.equal((await entry.namespace.default({sql:'x'},ctx)).ok,false);
});

for(const state of ['accepted','rejected'])test(`UX terminal inbox ${state} requires non-NULL settlement timestamp`,async t=>{
  const {initializeUx}=await subject(),f=fixture(t);await initializeUx(f,ctx);
  const insert=f.sql.prepare('INSERT INTO dot_bridge_ux_inbox(update_id,payload_json,payload_sha256,state,created_at,accepted_at,rejected_at,rejection_reason) VALUES(?,?,?,?,?,?,?,?)');
  assert.throws(()=>insert.run(900,'{}','a'.repeat(64),state,NOW,null,null,state==='rejected'?'unsupported_update':null),/CHECK/);
  insert.run(900,'{}','a'.repeat(64),state,NOW,state==='accepted'?NOW:null,state==='rejected'?NOW:null,state==='rejected'?'unsupported_update':null);
  assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_ux_inbox WHERE update_id=900').get().state,state);
});
