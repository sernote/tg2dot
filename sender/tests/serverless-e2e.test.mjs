import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {createHash,createHmac,webcrypto} from 'node:crypto';
import {database} from './helpers/database.mjs';
import {handleMcp} from '../lib/probe.mjs';
import {nativeSources} from '../lib/serverless-runtime-bundle.mjs';
import {bridgeReceiverUrl} from '../lib/telegram-bridge-config.mjs';
const token='app123:synthetic_management_secret_only',secret='synthetic_webhook_secret_0123456789abcdef',botToken='9001:'+'synthetic'.repeat(5);
function fixture(t,{rejectReaction=false,beforeApi}={}){
 const f=database(),native=new DatabaseSync(':memory:');t.after(()=>{f.sql.close();native.close();});
 f.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run('owner');f.sql.prepare('INSERT INTO telegram_binding VALUES(1,?,?,?,?,?,?,?,?)').run('owner',9001,101,101,1,1,'fixture',1);
 f.sql.prepare('INSERT INTO telegram_bridge_config VALUES(1,?,?,?,?)').run('owner',bridgeReceiverUrl,createHash('sha256').update(secret).digest('hex'),1);
 f.sql.prepare('INSERT INTO telegram_serverless_verification VALUES(1,?,?,?,?,?,?)').run('owner',createHash('sha256').update(token).digest('hex'),9001,'verified',null,new Date().toISOString());
 let projectSources={...nativeSources},projectUnavailable=false;const projectReads=[],suppliedSources=[];
 const calls=[],legacyCalls=[],runs=[];let loseNext=false,policy='active';
 const db={async get(q,p={}){return native.prepare(q).get(p)??null;},async all(q,p={}){return native.prepare(q).all(p);},async run(q,p={}){const r=native.prepare(q).run(p);return {rowsAffected:Number(r.changes),lastInsertRowid:Number(r.lastInsertRowid),rows:[]};}};
 class BotApiError extends Error{constructor(code){super('synthetic Telegram rejection');this.code=code;}}
 const api=Object.fromEntries(['getMe','sendMessage','editMessageText','setMessageReaction','sendMessageDraft'].map(method=>[method,async args=>{calls.push({method,args});await beforeApi?.(method);if(method==='setMessageReaction'&&rejectReaction)throw new BotApiError(400);if(method==='getMe')return {id:9001,is_bot:true};if(['setMessageReaction','sendMessageDraft'].includes(method))return true;return {message_id:args.message_id??701,chat:{id:101,type:'private'},text:args.text};}]));
 const fetcher=async(url,init)=>{
  if(url.endsWith('/manage/get')){projectReads.push(url);assert.equal(init.method,'GET');return projectUnavailable?new Response(null,{status:503}):Response.json({ok:true,result:{revision:1,canonical_modules:projectSources}});}
  assert.equal(url,'https://cloud.telegram.org/app123/manage/run');assert.equal(init.method,'POST');assert.equal(init.redirect,'manual');
  const body=JSON.parse(init.body);suppliedSources.push(body.sources);runs.push(body.module==='endpoints/dotBridge'?body.args.operation:body.module);
  const context=vm.createContext({crypto:webcrypto,TextEncoder,TextDecoder});
  const sdk=new vm.SyntheticModule(['db','api','BotApiError'],function(){this.setExport('db',db);this.setExport('api',api);this.setExport('BotApiError',BotApiError);},{context,identifier:'sdk'}),cache=new Map([['sdk',sdk]]);
  const load=async name=>{if(cache.has(name))return cache.get(name);assert.equal(typeof body.sources[name],'string');const m=new vm.SourceTextModule(body.sources[name],{context,identifier:name});cache.set(name,m);return m;};
  const entry=await load(body.module);await entry.link((s,from)=>load(s==='sdk'?'sdk':new URL(s,'file:///'+from.identifier+'.js').pathname.slice(1,-3)));await entry.evaluate();const result=await entry.namespace.default(body.args,body.ctx);
  if(loseNext&&body.module==='endpoints/dotBridge'&&body.args.operation!=='status'){loseNext=false;throw Error('synthetic lost response');}
  return Response.json({ok:true,result:{result,logs:['not forwarded']}});
 };
 const legacyFetcher=async(url,init)=>{const method=url.split('/').at(-1);legacyCalls.push(method);const args=JSON.parse(init.body);return Response.json({ok:true,result:method==='getMe'?{id:9001,is_bot:true}:{message_id:900,chat:{id:101,type:'private'},text:args.text}});};
 const env={DB:f.DB,TGCLOUD_MANAGEMENT_TOKEN:token,TELEGRAM_BOT_TOKEN:botToken,TELEGRAM_WEBHOOK_SECRET:secret};
 const call=async(name,args={})=>{const r=await handleMcp(new Request('https://sender.test/mcp',{method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':'owner'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),env,{serverless:{fetcher,policy},notifications:{fetcher:legacyFetcher},bridge:{fetcher:legacyFetcher}});const body=await r.json();assert.ok(body.result,JSON.stringify(body));return body.result.structuredContent;};
 const receipt=(update,changes={})=>{const now=Math.floor(Date.now()/1000),proof={v:1,bot_id:9001,chat_id:101,sender_id:101,message_id:update,update_id:update,message_date:now,received_at:now,text_sha256:'a'.repeat(64),...changes},payload=Buffer.from(JSON.stringify(proof)).toString('base64url');return payload+'.'+createHmac('sha256',secret).update('telegram-bridge-receipt-v'+proof.v+'.'+payload).digest('base64url');};
 return {...f,native,calls,legacyCalls,runs,call,receipt,projectReads,suppliedSources,deployed:()=>{f.sql.prepare("INSERT INTO telegram_serverless_native_migration VALUES(1,?,'active',?,1,NULL,?)").run('owner','a'.repeat(64),new Date().toISOString());},changeSources:()=>{projectSources={...projectSources,'endpoints/dotBridge':projectSources['endpoints/dotBridge']+'\n// Native project revision change\n'};},unavailable:()=>{projectUnavailable=true;},lose:()=>{loseNext=true;},rollback:()=>{policy='legacy';}};
}
test('existing notification tool bootstraps fixed runtime, sends once and keeps all status tools passive',async t=>{
 const f=fixture(t),args={notification_key:'new-route',text:'Checked'};assert.equal((await f.call('telegram_send_owner_message',args)).status,'sent');assert.deepEqual(f.runs,['endpoints/dotInitialize','endpoints/dotSetEnabled','notify']);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);assert.equal(f.legacyCalls.length,0);
 assert.equal((await f.call('telegram_send_owner_message',args)).replayed,true);assert.equal(f.runs.length,3);
 const status=await f.call('telegram_owner_message_status',{notification_key:args.notification_key});assert.equal(status.outcome.status,'sent');assert.equal(status.telegram_contacted,false);
 assert.equal((await f.call('connector_status')).serverless_runtime_mode,'active');assert.equal(f.runs.length,3);
 assert.equal(f.native.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name LIKE 'dot_bridge_%'").get().n,4);
});
test('existing receipt tools run draft, final and completion in native runtime without legacy sends',async t=>{
 const f=fixture(t),receipt=f.receipt(100);assert.equal((await f.call('telegram_response_status',{action:'begin',receipt,text:'Working'})).ok,true);assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).replayed,true);assert.equal((await f.call('telegram_reply_to_bridge',{receipt,text:'Answer'})).status,'sent');assert.equal((await f.call('telegram_complete_bridge_request',{receipt,text:'Complete'})).status,'sent');assert.equal((await f.call('telegram_reply_to_bridge',{receipt,text:'Answer'})).replayed,true);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);assert.equal(f.calls.filter(c=>c.method==='editMessageText').length,1);assert.equal(f.legacyCalls.length,0);
});
test('lost send response reconciles only status, then rollback never routes owned key to legacy',async t=>{
 const f=fixture(t),args={notification_key:'uncertain-route',text:'Once'};f.lose();assert.equal((await f.call('telegram_send_owner_message',args)).status,'ambiguous');assert.equal((await f.call('telegram_send_owner_message',args)).status,'sent');assert.deepEqual(f.runs.slice(-2),['notify','status']);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
 f.rollback();assert.equal((await f.call('telegram_send_owner_message',args)).status,'sent');assert.equal(f.legacyCalls.length,0);
 assert.equal((await f.call('telegram_send_owner_message',{notification_key:'after-rollback',text:'Legacy new key'})).status,'sent');assert.deepEqual(f.legacyCalls,['getMe','sendMessage']);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
});

test('settled reaction rejection never blocks a normal final reply',async t=>{
 const f=fixture(t,{rejectReaction:true}),receipt=f.receipt(111);
 const begun=await f.call('telegram_response_status',{action:'begin',receipt,text:'Working'});
 assert.equal(begun.ok,false);assert.equal(begun.read_indication,'rejected');assert.equal(begun.thinking,'sent');
 assert.equal((await f.call('telegram_reply_to_bridge',{receipt,text:'Answer despite unavailable reaction'})).status,'sent');
 assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);assert.equal(f.legacyCalls.length,0);
});

test('stable tools use current native source after cutover and fail closed without legacy fallback',async t=>{
 const f=fixture(t);await f.call('telegram_send_owner_message',{notification_key:'bootstrap',text:'Before cutover'});f.deployed();
 const first=await f.call('telegram_send_owner_message',{notification_key:'native-one',text:'Native source'});assert.equal(first.status,'sent',JSON.stringify(first));
 assert.equal(f.projectReads.length,1);assert.deepEqual(f.suppliedSources.at(-1),nativeSources);
 f.sql.prepare("UPDATE telegram_serverless_native_migration SET phase='uncertain',result_code='native_pause_uncertain'").run();
 f.changeSources();assert.equal((await f.call('telegram_send_owner_message',{notification_key:'native-two',text:'Updated native source'})).status,'sent');
 assert.ok(f.suppliedSources.at(-1)['endpoints/dotBridge'].includes('Native project revision change'));assert.equal(f.projectReads.length,2);
 f.unavailable();const result=await f.call('telegram_send_owner_message',{notification_key:'unavailable',text:'Do not fall back'});
 assert.equal(result.ok,false);assert.equal(result.code,'serverless_request_rejected');assert.equal(f.legacyCalls.length,0);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,3);
 const reads=f.projectReads.length;assert.equal((await f.call('telegram_send_owner_message',{notification_key:'native-one',text:'Native source'})).replayed,true);assert.equal(f.projectReads.length,reads);
 f.rollback();assert.equal((await f.call('telegram_send_owner_message',{notification_key:'new-legacy-outage',text:'Safe new legacy key'})).status,'sent');assert.equal(f.projectReads.length,reads);assert.deepEqual(f.legacyCalls,['getMe','sendMessage']);
});
test('real Sender tool → native end is exact no-send settlement; lost ACK reconciles without replay/reset',async t=>{
 const {STATUS_SCHEMA}=await import('../serverless/tgcloud/lib/ux-status.js');
 const f=fixture(t);await f.call('telegram_send_owner_message',{notification_key:'bootstrap-status',text:'Bootstrap'});
 // Explicit test fixture initialization, not DDL from a send/status operation.
 f.native.exec(STATUS_SCHEMA.sql);
 const receipt=f.receipt(112);assert.equal((await f.call('telegram_response_status',{action:'begin',receipt,text:'Checking'})).ok,true);
 const n=f.calls.length;f.lose();assert.equal((await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'})).status,'ambiguous');
 assert.equal(f.calls.length,n);
 assert.deepEqual(await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'}),{ok:true,state:'waiting',generation:1,telegram_contacted:false});
 assert.deepEqual(f.runs.slice(-3),['begin','end','status']);assert.equal(f.calls.length,n);
 assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE key='event:9001:112/end'").get().state,'settled');
 assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE key='event:9001:112'").get().state,'owned');
 assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).code,'response_already_finished');assert.equal(f.calls.length,n);
 assert.equal((await f.call('telegram_reply_to_bridge',{receipt,text:'Final after waiting'})).status,'sent');
 assert.equal(f.legacyCalls.length,0);
});
test('finished native state dominates end waiting after lost ACK and permits a distinct completion',async t=>{
 const {STATUS_SCHEMA}=await import('../serverless/tgcloud/lib/ux-status.js');
 const f=fixture(t);await f.call('telegram_send_owner_message',{notification_key:'bootstrap-finished-end',text:'Bootstrap'});
 f.native.exec(STATUS_SCHEMA.sql); // Explicit local fixture initialization only.
 const receipt=f.receipt(113);assert.equal((await f.call('telegram_reply_to_bridge',{receipt,text:'Ready answer'})).status,'sent');
 assert.equal(f.native.prepare("SELECT state FROM dot_bridge_indications WHERE request_key='9001:113'").get().state,'finished');
 const n=f.calls.length;f.lose();
 assert.equal((await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'})).status,'ambiguous');assert.equal(f.calls.length,n);
 assert.deepEqual(await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'}),{ok:true,state:'finished',generation:0,telegram_contacted:false});
 assert.deepEqual(f.runs.slice(-3),['reply','end','status']);assert.equal(f.calls.length,n);
 assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE key='event:9001:113/end'").get().state,'settled');
 assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE key='event:9001:113'").get().state,'owned');
 assert.equal((await f.call('telegram_complete_bridge_request',{receipt,text:'Authorized completion'})).status,'sent');
 assert.equal(f.calls.filter(c=>c.method==='editMessageText').length,1);
 assert.equal(f.runs.filter(op=>op==='end').length,1);assert.equal(f.legacyCalls.length,0);
});

test('MCP native status exposes budget through sanitizer; local stage baseline contains no payloads',async t=>{
 const samples=[];let stages=[],measure=false;
 const f=fixture(t,{beforeApi:async method=>{
  if(!measure)return;
  stages.push({method,at:performance.now()});
  await new Promise(r=>setTimeout(r,method==='getMe'?10:method==='setMessageReaction'?30:20));
 }});
 await f.call('telegram_reply_to_bridge',{receipt:f.receipt(801),text:'Synthetic setup'});
 f.deployed();
 const {STATUS_SCHEMA}=await import('../serverless/tgcloud/lib/ux-status.js');
 f.native.exec(STATUS_SCHEMA.sql);
 for(let i=0;i<5;i++){
  stages=[];measure=true;const start=performance.now();
  const result=await f.call('telegram_response_status',{action:'begin',receipt:f.receipt(810+i),text:'Synthetic work'});
  const finish=performance.now();measure=false;
  assert.equal(result.ok,true);
  assert.ok(result.expires_in_ms>0&&result.expires_in_ms<=30000);
  assert.ok(result.refresh_after_ms>=0&&result.refresh_after_ms<=15000);
  assert.deepEqual(stages.map(s=>s.method),['getMe','setMessageReaction','sendMessageDraft']);
  samples.push({before_identity_ms:stages[0].at-start,identity_ms:stages[1].at-stages[0].at,
   indicator_launch_gap_ms:stages[2].at-stages[1].at,indicator_and_return_ms:finish-stages[1].at,total_ms:finish-start});
 }
 const summary=Object.fromEntries(Object.keys(samples[0]).map(key=>{
  const values=samples.map(s=>s[key]).sort((a,b)=>a-b);
  return [key,{min:+values[0].toFixed(2),median:+values[2].toFixed(2),max:+values[4].toFixed(2)}];
 }));
 t.diagnostic(JSON.stringify({scope:'local_MCP_native_fixture_not_live_Telegram',samples:5,injected_api_ms:{identity:10,reaction:30,draft:20},metrics:summary}));
 assert.equal(f.projectReads.length,5);
 assert.equal(f.legacyCalls.length,0);
});

test('direct MCP begin enforces current outcome fences without a separate request-status preflight',async t=>{
 const {STATUS_SCHEMA}=await import('../serverless/tgcloud/lib/ux-status.js');
 for(const scenario of ['fresh','sent','uncertain_reply','waiting','finished','local_lock','native_lock','uncertain_begin','tampered']){
  const f=fixture(t);await f.call('telegram_reply_to_bridge',{receipt:f.receipt(901),text:'Synthetic bootstrap'});
  f.native.exec(STATUS_SCHEMA.sql);const receipt=f.receipt(902);
  if(scenario==='sent'||scenario==='uncertain_reply'){
   if(scenario==='uncertain_reply')f.lose();
   await f.call('telegram_reply_to_bridge',{receipt,text:'Synthetic final'});
  }
  if(['waiting','finished'].includes(scenario))await f.call('telegram_response_status',{action:'end',receipt,reason:scenario});
  if(scenario==='local_lock')f.sql.prepare('INSERT INTO telegram_bridge_operation VALUES(?,?,?)').run('9001:902','synthetic-holder',1);
  if(scenario==='native_lock')f.native.prepare('INSERT INTO dot_bridge_operations VALUES(?,?,?)').run('9001:902','synthetic-holder',1);
  if(scenario==='uncertain_begin'){f.lose();await f.call('telegram_response_status',{action:'begin',receipt});}
  const count=f.calls.length,runs=f.runs.length;
  const result=await f.call('telegram_response_status',{action:'begin',receipt:scenario==='tampered'?receipt.slice(0,-8)+'AAAAAAAA':receipt});
  if(scenario==='fresh'){
   assert.equal(result.ok,true);assert.deepEqual(f.runs.slice(runs),['begin']);
   assert.deepEqual(f.calls.slice(count).map(x=>x.method),['getMe','setMessageReaction','sendMessageDraft']);
  }else{
   assert.equal(result.ok,false,scenario);assert.equal(f.calls.length,count,scenario);
  }
  assert.equal(f.legacyCalls.length,0);
 }
});

test('direct MCP begin validates signed source and admitted topic before effects, with no status call',async t=>{
 const {UX_SCHEMA}=await import('../serverless/tgcloud/lib/ux-schema.js');
 for(const scenario of ['valid','closed','wrong_topic','wrong_owner','choice']){
  const f=fixture(t);await f.call('telegram_reply_to_bridge',{receipt:f.receipt(911),text:'Synthetic bootstrap'});
  for(const item of UX_SCHEMA)f.native.exec(item.sql);
  f.native.exec("INSERT INTO dot_bridge_ux_config VALUES(1,'owner',9001,101,101,1,NULL,0)");
  const at=Math.floor(Date.now()/1000),text='Synthetic topic input';
  f.native.prepare('INSERT INTO dot_bridge_topics(thread_id,topic_key,owner_id,bot_id,chat_id,name,state,created_at,updated_at,lifecycle_message_id,name_updated_at,name_message_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(7,'telegram_topic_7','owner',9001,101,'Synthetic',scenario==='closed'?'closed':'open',at*1000,at*1000,1,at*1000,1);
  const route={kind:'topic',thread_id:7};
  const identity={v:2,update:{update_id:912,message:{message_id:912,date:at,chat:{id:101,type:'private'},from:{id:101,is_bot:false},message_thread_id:7,is_topic_message:true,text}},route,choice:null};
  f.native.prepare("INSERT INTO dot_bridge_ux_inbox(update_id,payload_json,payload_sha256,state,created_at,accepted_at) VALUES(?,?,?,'accepted',?,?)").run(912,JSON.stringify(identity),'a'.repeat(64),at*1000,at*1000);
  const receipt=f.receipt(912,{v:2,message_date:at,received_at:at,text_sha256:createHash('sha256').update(text).digest('hex'),route:scenario==='wrong_topic'?{kind:'topic',thread_id:8}:route,source:scenario==='choice'?{kind:'choice',question_id:'synthetic',answer_kind:'button'}:{kind:'message'},...(scenario==='wrong_owner'?{sender_id:102}:{})});
  const count=f.calls.length,runs=f.runs.length;
  const result=await f.call('telegram_response_status',{action:'begin',receipt,text:'Synthetic progress'});
  if(scenario==='valid'){
   assert.equal(result.ok,true,JSON.stringify(result));assert.deepEqual(f.runs.slice(runs),['begin']);
   assert.equal(f.calls.at(-1).args.message_thread_id,7);
   assert.deepEqual(f.calls.slice(count).map(x=>x.method),['getMe','setMessageReaction','sendMessageDraft']);
  }else{assert.equal(result.ok,false,scenario);assert.equal(f.calls.length,count,scenario);}
  assert.equal(f.legacyCalls.length,0);
 }
});

test('direct MCP begin cannot overtake a final response already holding the event lock',async t=>{
 const send=Promise.withResolvers(),arrived=Promise.withResolvers();let hold=false;
 const f=fixture(t,{beforeApi:method=>{if(hold&&method==='sendMessage'){arrived.resolve();return send.promise;}}});
 await f.call('telegram_reply_to_bridge',{receipt:f.receipt(921),text:'Synthetic bootstrap'});
 const receipt=f.receipt(922);hold=true;
 const pending=f.call('telegram_reply_to_bridge',{receipt,text:'Synthetic final'});
 t.after(async()=>{send.resolve();await pending;});
 await arrived.promise;
 const count=f.calls.length;
 assert.equal((await f.call('telegram_response_status',{action:'begin',receipt})).code,'bridge_operation_in_progress');
 assert.equal(f.calls.length,count);send.resolve();assert.equal((await pending).status,'sent');
 assert.equal((await f.call('telegram_response_status',{action:'begin',receipt})).code,'response_already_finished');
 assert.equal(f.calls.length,count);
});
