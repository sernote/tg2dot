import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { fixture, T, binding } from './helpers/ux-outbound-fixture.mjs';
import { createIngressHandler, INBOX_SCHEMA, INGRESS_CONTROL_SCHEMA } from '../tgcloud/lib/dotIngress.js';
import { createUxStorage } from '../tgcloud/lib/ux-schema.js';
const subject = await import('../tgcloud/lib/ux-questions.js').catch(()=>({}));
const question = (count=2) => ({question_key:'choose',options:Array.from({length:count},(_,i)=>({option_id:'o'+i,label:'Option '+i})),expires_in_seconds:30});
async function setup(t,options={}) {
  const f=await fixture(t,options);f.clock=T*1000;f.sql.exec(INBOX_SCHEMA);f.sql.exec(INGRESS_CONTROL_SCHEMA);f.sql.prepare('INSERT INTO dot_bridge_ingress_control VALUES(1,?,?,?,?,?)').run(...Object.values(binding),T-1);
  const send=async p=>{ f.calls.push({method:'sendMessage',p});return {message_id:900,date:T,chat:{id:10001,type:'private'},from:{id:90001,is_bot:true},message_thread_id:7,text:p.text,reply_markup:p.reply_markup}; };
  f.api.sendMessage=send;
  f.api.answerCallbackQuery=async p=>{f.calls.push({method:'answerCallbackQuery',p});return true;};
  f.api.editMessageReplyMarkup=async p=>{f.calls.push({method:'editMessageReplyMarkup',p});return true;};
  f.sendQuestion=()=>f.call('reply',{kind:'plain',text:'Pick one'},{question:question()});
  f.row=()=>f.sql.prepare('SELECT * FROM dot_bridge_questions').get();
  f.callback=(id=601)=>({update_id:id,callback_query:{id:'cb'+id,from:{id:10001,is_bot:false},data:f.sql.prepare('SELECT token FROM dot_bridge_question_options ORDER BY option_id').get()?.token,message:{message_id:900,date:T,chat:{id:10001,type:'private'},from:{id:90001,is_bot:true},message_thread_id:7,text:f.row()?.question_plain}}});
  f.text=(id=602)=>({update_id:id,message:{message_id:901,date:T,chat:{id:10001,type:'private'},from:{id:10001,is_bot:false},message_thread_id:7,text:'My own answer',reply_to_message:f.callback().callback_query.message}});
  f.accept=u=>subject.acceptChoice(u,{db:f.db,config:binding,now:()=>f.clock});
  return f;
}
test('eight question options pass, nine reject; prompt explains optional buttons and explicit reply',async t=>{
  const f=await setup(t);assert.equal((await f.call('reply',{kind:'plain',text:'Pick one'},{question:question(8)})).status,'sent');
  const p=f.calls.find(c=>c.method==='sendMessage').p;assert.equal(p.reply_markup.inline_keyboard.flat().length,8);assert.match(p.text,/optional/i);assert.match(p.text,/reply to this message.*own words/i);assert.ok(p.reply_markup.inline_keyboard.flat().every(b=>Object.keys(b).sort().join(',')==='callback_data,text'));
  const g=await setup(t);await assert.rejects(g.call('reply',{kind:'plain',text:'Pick'},{question:question(9)}),/invalid_ux_payload/);assert.equal(g.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
});
test('duplicate callbacks deduplicate durable answer and queue event',async t=>{
  assert.equal(typeof subject.acceptChoice,'function');const f=await setup(t);await f.sendQuestion();const u=f.callback();assert.equal((await f.accept(u)).accepted,true);const duplicate=await f.accept(u);assert.equal(duplicate.duplicate,true);assert.equal(f.row().accepted_raw_update_json,JSON.stringify(u));assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_inbox WHERE update_id=601').get().n,1);
});
test('exact expiry boundary rejects and marks expired',async t=>{
  assert.equal(typeof subject.acceptChoice,'function');const f=await setup(t);await f.sendQuestion();f.clock=f.row().expires_at;assert.equal((await f.accept(f.callback())).accepted,false);assert.equal(f.row().state,'expired');
});
for(const bad of ['token','owner','chat','thread','inline','inaccessible','bot','mixed'])test('rejects forged or foreign callback '+bad,async t=>{
  assert.equal(typeof subject.acceptChoice,'function');const f=await setup(t);await f.sendQuestion();const u=f.callback(),q=u.callback_query;
  if(bad==='token')q.data='forged';if(bad==='owner')q.from.id=2;if(bad==='chat')q.message.chat.id=2;if(bad==='thread')q.message.message_thread_id=8;if(bad==='inline')q.inline_message_id='inline';if(bad==='inaccessible')q.message.date=0;if(bad==='bot')q.message.from.id=2;if(bad==='mixed')u.message={};
  assert.equal((await f.accept(u)).accepted,false);assert.equal(f.row().state,'open');
});
test('click versus explicit free-text reply races to one answer and one event',async t=>{
  assert.equal(typeof subject.acceptQuestionText,'function');const f=await setup(t);await f.sendQuestion();const results=await Promise.all([f.accept(f.callback()),subject.acceptQuestionText(f.text(),{db:f.db,config:binding,now:()=>f.clock})]);assert.equal(results.filter(r=>r.accepted&&!r.duplicate).length,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_inbox WHERE update_id IN(601,602)').get().n,1);
});
test('explicit reply text is accepted; unmatched ordinary text is not guessed',async t=>{
  assert.equal(typeof subject.acceptQuestionText,'function');const f=await setup(t);await f.sendQuestion();const ordinary=f.text();delete ordinary.message.reply_to_message;assert.deepEqual(await subject.acceptQuestionText(ordinary,{db:f.db,config:binding,now:()=>f.clock}),{matched:false});assert.equal((await subject.acceptQuestionText(f.text(),{db:f.db,config:binding,now:()=>f.clock})).choice.text,'My own answer');
});
test('question send ambiguity is fenced and never selectable',async t=>{
  const f=await setup(t);f.api.sendMessage=async()=>{throw Error('timeout');};assert.equal((await f.sendQuestion()).status,'ambiguous');assert.equal((await f.sendQuestion()).replayed,true);assert.equal((await f.accept(f.callback())).accepted,false);assert.notEqual(f.row().state,'open');
});
test('oversized prospective relay cannot consume the question',async t=>{
  assert.equal(typeof subject.acceptChoice,'function');const f=await setup(t);await f.sendQuestion();const u=f.callback();u.callback_query.message.extra='😀'.repeat(17000);assert.equal((await f.accept(u)).accepted,false);assert.equal(f.row().state,'open');
});
test('crash after acceptance before inbox insert recovers through later reconciliation',async t=>{
  assert.equal(typeof subject.acceptChoice,'function');let crash=false;const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){if(crash&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_ux_inbox'))throw Error('crash');return db.run(q,p);}})});await f.sendQuestion();crash=true;await assert.rejects(f.accept(f.callback()),/crash/);assert.equal(f.row().state,'accepted');assert.equal(f.row().inbox_reconciled_at,null);crash=false;assert.equal(await createUxStorage({db:f.db,now:()=>f.clock}).reconcileAcceptedQuestions(binding),1);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_ux_inbox WHERE update_id=601').get().state,'pending');
});
test('callback handler requires exact trusted argument; ack and cleanup uncertainty never loses answer or retries',async t=>{
  assert.equal(typeof subject.createCallbackHandler,'function');const f=await setup(t);await f.sendQuestion();const u=f.callback();let a=0,c=0;f.api.answerCallbackQuery=async()=>{a++;throw Error('ack timeout');};f.api.editMessageReplyMarkup=async()=>{c++;throw Error('cleanup timeout');};const h=subject.createCallbackHandler({db:f.db,api:f.api,now:()=>f.clock});
  assert.equal((await h({...u.callback_query},{update:u})).ok,false);assert.equal((await h(u.callback_query,{update:u,initData:'mini'})).ok,false);assert.equal(f.row().state,'open');assert.equal((await h(u.callback_query,{update:u})).accepted,true);await h(u.callback_query,{update:u});assert.equal(a,1);assert.equal(c,1);assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_ux_inbox WHERE update_id=601').get().state,'pending');assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_question_actions WHERE state='ambiguous'").get().n,2);
});
test('message handler admits matched reply exclusively, keeps ordinary messages normal and reconciles on early return',async t=>{
  const f=await setup(t);await f.sendQuestion();const h=createIngressHandler({db:f.db,api:f.api,crypto:webcrypto,now:()=>f.clock});
  const text=f.text();assert.equal((await h(text.message,{update:text})).accepted,true);assert.equal(JSON.parse(f.sql.prepare('SELECT payload_json FROM dot_bridge_ux_inbox WHERE update_id=602').get().payload_json).choice.answer_kind,'text');
  const ordinary=f.text(603);delete ordinary.message.reply_to_message;assert.equal((await h(ordinary.message,{update:ordinary})).queued,true);assert.equal(JSON.parse(f.sql.prepare('SELECT payload_json FROM dot_bridge_ux_inbox WHERE update_id=603').get().payload_json).choice,null);
});
for(const mismatch of ['date','route','id','from','markup','text'])test('unverified question confirmation '+mismatch+' never becomes selectable',async t=>{
  const f=await setup(t);const send=f.api.sendMessage;f.api.sendMessage=async p=>{const m=await send(p);if(mismatch==='date')m.date=0;if(mismatch==='route')m.message_thread_id=8;if(mismatch==='id')m.message_id=0;if(mismatch==='from')m.from.id=1;if(mismatch==='markup')delete m.reply_markup;if(mismatch==='text')m.text+='changed';return m;};assert.equal((await f.sendQuestion()).status,'ambiguous');assert.notEqual(f.row().state,'open');assert.equal((await f.accept(f.callback())).accepted,false);
});
test('shared guidance projection is hashed before send and cannot be silently substituted',async t=>{
  const f=await setup(t);const resolved=await f.runtime({operation:'resolve_ux_payload',args:{operation:'reply',content:{kind:'plain',text:'Pick one'},question:question()}},{...f.ctx,receipt_proof:f.proof});assert.match(resolved.payload.content.text,/Buttons are optional/);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);const {compilePayload}=await import('../tgcloud/lib/ux-contract.js');const raw={...resolved.payload,content:{kind:'plain',text:'Pick one'}};assert.equal((await f.runtime({operation:'reply',args:{payload:raw,payload_sha256:(await compilePayload(raw)).payload_sha256}},{...f.ctx,receipt_proof:f.proof})).ok,false);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);
});
for(const phase of ['primary_outcome','confirmation'])test('question '+phase+' commit acknowledgement loss never resends',async t=>{
  let armed=true;const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){const r=await db.run(q,p);if(armed&&(phase==='primary_outcome'?q.startsWith('UPDATE dot_bridge_attempts SET state='):q.startsWith("UPDATE dot_bridge_questions SET state='open'"))){armed=false;throw Error('commit then crash');}return r;}})});const first=await f.sendQuestion();await f.sendQuestion();assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);if(phase==='primary_outcome'){assert.equal(first.status,'ambiguous');assert.equal(f.row().state,'sending');assert.equal((await f.accept(f.callback())).accepted,false);}else{assert.equal(f.row().state,'open');assert.equal((await f.accept(f.callback())).accepted,true);}
});
test('accepted row repairs on invalid handler early return and ack reservation crash remains once-only',async t=>{
  let failQueue=false,failAck=false;const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){if(failQueue&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_ux_inbox'))throw Error('queue crash');const r=await db.run(q,p);if(failAck&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_question_actions')&&p[':kind']==='ack'){failAck=false;throw Error('ack reservation crash');}return r;}})});await f.sendQuestion();failQueue=true;await assert.rejects(f.accept(f.callback()));failQueue=false;const h=subject.createCallbackHandler({db:f.db,api:f.api,now:()=>f.clock});await h({},{});assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_ux_inbox WHERE update_id=601').get().state,'pending');failAck=true;const u=f.callback();assert.equal((await h(u.callback_query,{update:u})).accepted,true);assert.equal(f.calls.filter(c=>c.method==='editMessageReplyMarkup').length,1);await h(u.callback_query,{update:u});assert.equal(f.calls.filter(c=>c.method==='answerCallbackQuery').length,0);assert.equal(f.calls.filter(c=>c.method==='editMessageReplyMarkup').length,1);
});
test('original-proof completion cannot edit an immutable question or consume completion reservation',async t=>{
 const f=await setup(t);assert.equal((await f.sendQuestion()).status,'sent');assert.equal((await f.call('complete',{kind:'plain',text:'Changed'})).code,'question_edit_not_supported');assert.equal(f.sql.prepare("SELECT count(*) n FROM dot_bridge_attempts WHERE kind='complete'").get().n,0);assert.equal(f.row().state,'open');assert.equal(f.calls.filter(c=>c.method==='editMessageText').length,0);
});
test('confirmation refuses sidecar changed immediately before guarded open write',async t=>{
 let armed=false;const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){if(armed&&q.startsWith("UPDATE dot_bridge_questions SET state='open'")){armed=false;await db.run("UPDATE dot_bridge_ux_attempts SET route_json='{}'",{});}return db.run(q,p);}})});armed=true;assert.equal((await f.sendQuestion()).status,'ambiguous');assert.equal(f.row().state,'sending');
});
for(const race of ['bridge','ux','topic','cutoff','token'])test('atomic answer guard closes concurrent '+race+' change',async t=>{
 let armed=false;const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){if(armed&&q.startsWith("UPDATE dot_bridge_questions SET state='accepted'")){armed=false;const mutations={bridge:'UPDATE dot_bridge_config SET enabled=0',ux:'UPDATE dot_bridge_ux_config SET enabled=0',topic:"UPDATE dot_bridge_topics SET state='closed'",cutoff:'UPDATE dot_bridge_ingress_control SET accept_after=accept_after+100',token:"UPDATE dot_bridge_question_options SET option_label='Changed'"};await db.run(mutations[race],{});}return db.run(q,p);}})});await f.sendQuestion();armed=true;assert.equal((await f.accept(f.callback())).accepted,false);assert.equal(f.row().state,'open');
});
test('callback rejects management context before cosmetic or answer effects',async t=>{
 const f=await setup(t);await f.sendQuestion();const u=f.callback(),h=subject.createCallbackHandler({db:f.db,api:f.api,now:()=>f.clock});assert.equal((await h(u.callback_query,{update:u,contract:'dot-bridge-management-v1'})).ok,false);assert.equal(f.row().state,'open');assert.equal(f.calls.filter(c=>c.method==='answerCallbackQuery').length,0);
});
for(const race of ['primary','metadata'])test('answer cannot select a question after '+race+' confirmation evidence changes',async t=>{
 let armed=false;const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){if(armed&&q.startsWith("UPDATE dot_bridge_questions SET state='accepted'")){armed=false;await db.run(race==='primary'?"UPDATE dot_bridge_attempts SET state='ambiguous'":"UPDATE dot_bridge_ux_attempts SET payload_sha256='"+'f'.repeat(64)+"'",{});}return db.run(q,p);}})});await f.sendQuestion();armed=true;assert.equal((await f.accept(f.callback())).accepted,false);assert.equal(f.row().state,'open');
});

for(const successor of ['accepted','expired'])test('lost confirmation acknowledgement preserves sent primary after question advances to '+successor,async t=>{
  let f,armed=true,advanced;
  f=await setup(t,{wrapDb:db=>({...db,async run(q,p){
    const result=await db.run(q,p);
    if(armed&&q.startsWith("UPDATE dot_bridge_questions SET state='open'")) {
      armed=false;
      if(successor==='expired')f.clock=f.row().expires_at;
      advanced=await f.accept(f.callback());
      assert.equal(advanced.accepted,successor==='accepted');
      assert.equal(f.row().state,successor);
      throw Error('confirmation committed; answer advanced; acknowledgement lost');
    }
    return result;
  }})});
  const first=await f.sendQuestion(),saved={...f.row()};
  assert.equal(first.status,'sent');
  assert.equal(f.sql.prepare("SELECT state FROM dot_bridge_attempts WHERE attempt_key='reply:90001:501'").get().state,'sent');
  const replay=await f.sendQuestion();assert.equal(replay.status,'sent');assert.equal(replay.replayed,true);
  assert.deepEqual({...f.row()},saved,'outbound recovery never resets the successor state or accepted evidence');
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
  if(successor==='accepted') {
    assert.equal(JSON.parse(saved.accepted_raw_update_json).update_id,601);
    assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_ux_inbox WHERE update_id=601').get().state,'pending');
  } else assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_inbox WHERE update_id=601').get().n,0);
});

test('lost confirmation acknowledgement cannot adopt a successor row with different immutable confirmation evidence',async t=>{
  let f,armed=true;
  f=await setup(t,{wrapDb:db=>({...db,async run(q,p){
    const result=await db.run(q,p);
    if(armed&&q.startsWith("UPDATE dot_bridge_questions SET state='open'")) {
      armed=false;assert.equal((await f.accept(f.callback())).accepted,true);
      await db.run("UPDATE dot_bridge_questions SET route_json='{}'",{});
      throw Error('confirmation acknowledgement lost with mismatched stored evidence');
    }
    return result;
  }})});
  assert.equal((await f.sendQuestion()).status,'ambiguous');
  assert.equal(f.row().state,'accepted');
});

for(const valid of [true,false])test(`question confirmation independently checks returned replied-to target valid=${valid}`,async t=>{
  const f=await setup(t);const send=f.api.sendMessage;
  f.api.sendMessage=async p=>({...await send(p),reply_to_message:{message_id:valid?701:999999,chat:{id:10001,type:'private'},message_thread_id:7}});
  assert.equal((await f.sendQuestion()).status,valid?'sent':'ambiguous');assert.equal(f.row().state,valid?'open':'sending');
  assert.equal((await f.accept(f.callback())).accepted,valid);
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
});
test('direct question confirmation rejects wrong returned reply target even with confirmed primary',async t=>{
  const f=await setup(t);await f.sendQuestion();f.sql.exec("UPDATE dot_bridge_questions SET state='sending',question_message_id=NULL,question_message_date=NULL");
  const message={message_id:900,date:T,chat:{id:10001,type:'private'},from:{id:90001,is_bot:true},message_thread_id:7,text:f.row().question_plain,reply_markup:f.calls.find(c=>c.method==='sendMessage').p.reply_markup,reply_to_message:{message_id:999999}};
  await assert.rejects(subject.confirmQuestion(f.row().question_id,message,f.db,()=>f.clock),/question_confirmation_uncertain/);
  assert.equal(f.row().state,'sending');
});
test('question admission is distinct from rich enablement and gates new reservation without blocking old accepted answers',async t=>{
 const f=await setup(t);assert.ok(f.sql.prepare("PRAGMA table_info('dot_bridge_ux_config')").all().some(r=>r.name==='question_admission_enabled'),'native question admission gate must exist');
 await f.sendQuestion();f.sql.exec('UPDATE dot_bridge_ux_config SET question_admission_enabled=0');assert.equal((await f.accept(f.callback())).accepted,true);assert.equal((await f.sendQuestion()).replayed,true);
 const g=await setup(t);g.sql.exec('UPDATE dot_bridge_ux_config SET question_admission_enabled=0');assert.equal((await g.sendQuestion()).code,'question_admission_disabled');assert.equal(g.sql.prepare('SELECT count(*) n FROM dot_bridge_questions').get().n,0);assert.equal(g.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
});
test('closing question admission during API response preserves verified confirmation and accepted delivery',async t=>{
 const f=await setup(t);assert.ok(f.sql.prepare("PRAGMA table_info('dot_bridge_ux_config')").all().some(r=>r.name==='question_admission_enabled'),'native question admission gate must exist');
 const send=f.api.sendMessage;f.api.sendMessage=async p=>{const result=await send(p);f.sql.exec('UPDATE dot_bridge_ux_config SET question_admission_enabled=0');return result;};assert.equal((await f.sendQuestion()).status,'sent');assert.equal(f.row().state,'open');assert.equal((await f.accept(f.callback())).accepted,true);
});
for(const phase of ['question','metadata','primary','dispatch'])test('question gate closes native '+phase+' race without a send',async t=>{
 let armed=false;let sql;
 const f=await setup(t,{wrapDb:db=>({...db,async run(q,p){if(armed&&((phase==='question'&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_questions'))||(phase==='metadata'&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_ux_attempts'))||(phase==='primary'&&q.startsWith('INSERT OR IGNORE INTO dot_bridge_attempts')))){armed=false;sql.exec('UPDATE dot_bridge_ux_config SET question_admission_enabled=0');}return db.run(q,p);},async get(q,p){if(armed&&phase==='dispatch'&&q==='SELECT * FROM dot_bridge_ux_config WHERE singleton=1'&&sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n){armed=false;sql.exec('UPDATE dot_bridge_ux_config SET question_admission_enabled=0');}return db.get(q,p);}})});sql=f.sql;armed=true;const result=await f.sendQuestion();assert.equal(result.ok,false);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);if(phase!=='dispatch')assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
});
