import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {database} from './helpers/database.mjs';
import {handleMcp} from '../lib/probe.mjs';
import {runServerlessRuntime,validServerlessRuntimeArgs} from '../lib/serverless-runtime-adapter.mjs';
import {validBridgeArgs,bridgeTools} from '../lib/telegram-bridge.mjs';
const NOW=Math.floor(Date.now()/1000)*1000,secret='synthetic_webhook_secret_0123456789abcdef',token='0:'+'synthetic'.repeat(5),receiverUrl='https://receiver.example.com/telegram/webhook';
const bound={bot_id:9001,chat_id:101,sender_id:101};
const proof={v:1,...bound,message_id:701,update_id:501,message_date:NOW/1000,received_at:NOW/1000,text_sha256:'a'.repeat(64)};
const encoded=Buffer.from(JSON.stringify(proof)).toString('base64url'),receipt=encoded+'.'+createHmac('sha256',secret).update('telegram-bridge-receipt-v1.'+encoded).digest('base64url');
function fixture(t,{before}={}){const f=database();t.after(()=>f.sql.close());f.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run('owner');f.sql.prepare('INSERT INTO telegram_binding VALUES(1,?,?,?,?,?,?,?,?)').run('owner',9001,101,101,1,1,'fixture',NOW/1000);f.sql.prepare('INSERT INTO telegram_bridge_config VALUES(1,?,?,?,?)').run('owner',receiverUrl,createHash('sha256').update(secret).digest('hex'),NOW/1000);let time=NOW;const calls=[];const fetcher=async(url,init)=>{const method=url.split('/').at(-1),body=JSON.parse(init.body);calls.push({method,body});await before?.(method,body);return Response.json({ok:true,result:method==='getMe'?{id:9001,is_bot:true}:method==='sendMessage'?{message_id:702,chat:{id:101,type:'private'},text:body.text}:true});};const call=async(name,args={receipt})=>{const r=await handleMcp(new Request('https://sender.test/mcp',{method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':'owner'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),{DB:f.DB,TELEGRAM_BOT_TOKEN:token,TELEGRAM_WEBHOOK_SECRET:secret},{bridge:{fetcher,receiverUrl,now:()=>time}});return (await r.json()).result?.structuredContent;};return {...f,calls,call,tick:ms=>time+=ms};}
test('tool and transport expose closed end/kind shapes',()=>{assert.ok(bridgeTools.some(t=>t.name==='telegram_response_status'));assert.equal(validBridgeArgs('telegram_response_status',{action:'end',receipt,reason:'waiting'}),true);assert.equal(validServerlessRuntimeArgs('end',{reason:'finished'}),true);assert.equal(validServerlessRuntimeArgs('begin',{kind:'typing'}),true);for(const args of [{kind:'typing',text:'draft'},{action:'typing'},{kind:'upload_document'}])assert.equal(validServerlessRuntimeArgs('begin',args),false);});
test('legacy end is exact no-send settlement and cannot consume/reset final send slot',async t=>{const f=fixture(t);await f.call('telegram_response_status',{action:'begin',receipt});const n=f.calls.length;assert.deepEqual(await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'}),{ok:true,state:'waiting',generation:1,telegram_contacted:false});assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).code,'response_already_finished');assert.equal(f.calls.length,n);assert.equal((await f.call('telegram_reply_to_bridge',{receipt,text:'Answer'})).status,'sent');assert.equal(f.calls.filter(x=>x.method==='sendMessage').length,1);});
test('legacy boundaries reject at 30min, preserve 15s throttle and 30s lease',async t=>{const f=fixture(t);await f.call('telegram_response_status',{action:'begin',receipt});f.tick(14999);assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).refresh_after_ms,1);f.tick(1);assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).ok,true);f.tick(30000);const n=f.calls.length;assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).code,'response_activity_expired');assert.equal(f.calls.length,n);});
test('legacy operation lock cannot reclaim an unknown in-flight request after 90sec',async t=>{const draft=Promise.withResolvers();const f=fixture(t,{before:m=>m==='sendMessageDraft'?draft.promise:undefined});const pending=f.call('telegram_response_status',{action:'begin',receipt});await new Promise(r=>setImmediate(r));f.tick(91000);assert.equal((await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'})).code,'bridge_operation_in_progress');draft.resolve();assert.equal((await pending).ok,true);});
function remote(t,respond){const f=fixture(t);f.sql.prepare("INSERT INTO telegram_serverless_route_state VALUES(1,'owner','active')").run();const calls=[];const call=(op,args)=>runServerlessRuntime(op,args,{db:f.DB,userId:'owner',bound,proof,token:'app123:synthetic_only',sources:{'endpoints/dotBridge':'export default function(){}','lib/dotBridge':'export function createRuntime(){}'},now:()=>NOW,fetcher:async(_u,init)=>{const b=JSON.parse(init.body);calls.push(b.args.operation);return Response.json({ok:true,result:{result:await respond(b)}});}});return {...f,calls,call};}
test('remote end sanitizes exact no-send result, classifies settled and retains ownership',async t=>{const f=remote(t,()=>({ok:true,state:'waiting',generation:1,telegram_contacted:false}));assert.deepEqual((await f.call('end',{reason:'waiting'})).result,{ok:true,state:'waiting',generation:1,telegram_contacted:false});assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='end'").get().state,'settled');assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,'owned');f.sql.prepare("UPDATE telegram_serverless_route_state SET mode='legacy'").run();assert.equal((await f.call('end',{reason:'waiting'})).handled,true);assert.deepEqual(f.calls,['end']);});
test('end cannot launder old transport uncertainty or reset an event route lock',async t=>{const f=remote(t,b=>{if(b.args.operation==='begin')throw Error('unknown');return {ok:true,event:{reply:null,completion:null,progress:null,operation_locked:false}};});assert.equal((await f.call('begin',{})).result.status,'ambiguous');assert.equal((await f.call('end',{reason:'waiting'})).result.code,'serverless_runtime_reconciliation_required');assert.deepEqual(f.calls,['begin','status']);assert.match(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,/blocked:begin:/);});
test('end transport uncertainty reconciles only terminal no-send proof and never repeats end',async t=>{const settled={ok:true,state:'waiting',generation:1,telegram_contacted:false};const f=remote(t,b=>{if(b.args.operation==='end')throw Error('lost after remote commit');return {ok:true,event:{reply:null,completion:null,progress:null,indication:settled,operation_locked:false}};});assert.equal((await f.call('end',{reason:'waiting'})).result.status,'ambiguous');assert.deepEqual((await f.call('end',{reason:'waiting'})).result,settled);assert.deepEqual(f.calls,['end','status']);assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='end'").get().state,'settled');assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,'owned');});
test('malformed end results cannot look like a sent message or release ownership',async t=>{for(const value of [{ok:true,state:'waiting',generation:-1,telegram_contacted:false},{ok:true,state:'waiting',generation:1,telegram_contacted:true},{ok:true,state:'waiting',generation:1,telegram_contacted:false,status:'sent',telegram_message_id:702},{ok:true,status:'sent',telegram_message_id:702}]){const f=remote(t,()=>value);assert.equal((await f.call('end',{reason:'waiting'})).result.status,'ambiguous');assert.match(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,/blocked:end:/);}});
test('an end status proof cannot clear an earlier ambiguous begin row or route lock',async t=>{const f=remote(t,b=>{if(b.args.operation==='begin')throw Error('unknown draft');return {ok:true,event:{reply:null,completion:null,progress:null,indication:{ok:true,state:'waiting',generation:1,telegram_contacted:false},operation_locked:false}};});await f.call('begin',{});assert.equal((await f.call('end',{reason:'waiting'})).result.code,'serverless_runtime_reconciliation_required');assert.deepEqual(f.calls,['begin','status']);assert.match(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,/blocked:begin:/);});
test('legacy typing uses no draft and ends while waiting, without general action passthrough',async t=>{const f=fixture(t);assert.equal((await f.call('telegram_response_status',{action:'begin',receipt,kind:'typing'})).expires_after_seconds,5);assert.equal(f.calls.filter(x=>x.method==='sendMessageDraft').length,0);assert.deepEqual(f.calls.find(x=>x.method==='sendChatAction').body,{chat_id:101,action:'typing'});f.tick(4000);assert.equal((await f.call('telegram_response_status',{action:'keep',receipt,kind:'typing'})).ok,true);const n=f.calls.length;await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'});assert.equal((await f.call('telegram_response_status',{action:'keep',receipt,kind:'typing'})).code,'response_already_finished');assert.equal(f.calls.length,n);});
test('legacy missing initialized status storage preserves begin/keep but cannot activate end/typing',async t=>{const f=fixture(t);f.sql.exec('DROP TABLE telegram_bridge_indications');assert.equal((await f.call('telegram_response_status',{action:'begin',receipt})).ok,true);f.tick(21000);assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).ok,true);const n=f.calls.length;assert.equal((await f.call('telegram_response_status',{action:'end',receipt,reason:'waiting'})).code,'status_storage_required');assert.equal(f.calls.length,n);assert.equal(f.sql.prepare("SELECT name FROM sqlite_master WHERE name='telegram_bridge_indications'").get(),undefined);});
test('legacy final reservation is already finished when send starts; queued refresh cannot start',async t=>{const send=Promise.withResolvers();let f;f=fixture(t,{before:m=>{if(m==='sendMessage'){assert.equal(f.sql.prepare('SELECT state FROM telegram_bridge_indications').get().state,'finished');return send.promise;}}});await f.call('telegram_response_status',{action:'begin',receipt});const final=f.call('telegram_reply_to_bridge',{receipt,text:'Ready final'});await new Promise(r=>setImmediate(r));assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).code,'bridge_operation_in_progress');send.resolve();assert.equal((await final).status,'sent');const n=f.calls.length;assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).code,'response_already_finished');assert.equal(f.calls.length,n);});
test('an older legacy progress history is retained verbatim, not reset into a fresh lease',async t=>{const f=fixture(t);f.sql.prepare("INSERT INTO telegram_bridge_progress VALUES(?,?,?,?,?,?,?)").run('9001:501','owner',NOW-60000,'sent','sent',NOW-40000,'old');const n=f.calls.length;assert.equal((await f.call('telegram_response_status',{action:'keep',receipt})).code,'response_activity_expired');assert.equal(f.calls.length,n);assert.equal(f.sql.prepare('SELECT began_at FROM telegram_bridge_indications').get().began_at,NOW-60000);assert.equal(f.sql.prepare('SELECT last_draft_text FROM telegram_bridge_progress').get().last_draft_text,'old');});
test('legacy inferred typing rejects draft text even if kind was omitted',async t=>{const f=fixture(t);await f.call('telegram_response_status',{action:'begin',receipt,kind:'typing'});f.tick(4000);const n=f.calls.length;assert.equal((await f.call('telegram_response_status',{action:'keep',receipt,text:'Not typing'})).code,'invalid_runtime_arguments');assert.equal(f.calls.length,n);});
test('end corroboration accepts finished for waiting but never waiting for finished or a locked event',async t=>{
 for(const {reason,state,locked,settles} of [
  {reason:'waiting',state:'finished',locked:false,settles:true},
  {reason:'finished',state:'finished',locked:false,settles:true},
  {reason:'finished',state:'waiting',locked:false,settles:false},
  {reason:'waiting',state:'finished',locked:true,settles:false},
 ]){
  const terminal={ok:true,state,generation:0,telegram_contacted:false};
  const f=remote(t,b=>{if(b.args.operation==='end')throw Error('lost end ACK');return {ok:true,event:{reply:null,completion:null,progress:null,indication:terminal,operation_locked:locked}};});
  assert.equal((await f.call('end',{reason})).result.status,'ambiguous');
  const result=(await f.call('end',{reason})).result;
  if(settles)assert.deepEqual(result,terminal);else assert.equal(result.code,'serverless_runtime_reconciliation_required');
  assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='end'").get().state,settles?'settled':'ambiguous');
  const anchor=f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state;
  if(settles)assert.equal(anchor,'owned');else assert.match(anchor,/blocked:end:/);
  assert.deepEqual(f.calls,['end','status']);
 }
});
test('dominating finished indication cannot clear an older ambiguous send or begin anchor',async t=>{
 for(const operation of ['begin','reply']){
  const f=remote(t,b=>{if(b.args.operation===operation)throw Error('older outcome unknown');return {ok:true,event:{reply:null,completion:null,progress:null,indication:{ok:true,state:'finished',generation:0,telegram_contacted:false},operation_locked:false}};});
  assert.equal((await f.call(operation,operation==='reply'?{text:'Answer'}:{})).result.status,'ambiguous');
  assert.equal((await f.call('end',{reason:'waiting'})).result.code,'serverless_runtime_reconciliation_required');
  assert.deepEqual(f.calls,[operation,'status']);
  assert.match(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,new RegExp('blocked:'+operation+':'));
 }
});

test('settled waiting cannot falsely satisfy finished, reset its journal or consume later final send',async t=>{
 const f=remote(t,b=>b.args.operation==='end'?{ok:true,state:'waiting',generation:1,telegram_contacted:false}:{ok:true,status:'sent',telegram_message_id:702});
 assert.equal((await f.call('end',{reason:'waiting'})).result.state,'waiting');
 const before={...f.sql.prepare("SELECT * FROM telegram_serverless_transport WHERE operation='end'").get()};
 const changed=(await f.call('end',{reason:'finished'})).result;
 assert.equal(changed.ok,false);assert.equal(changed.code,'response_end_reason_mismatch');
 assert.deepEqual({...f.sql.prepare("SELECT * FROM telegram_serverless_transport WHERE operation='end'").get()},before);
 assert.equal((await f.call('reply',{text:'Final'})).result.status,'sent');
 assert.equal((await f.call('end',{reason:'finished'})).result.code,'response_end_reason_mismatch');
 assert.deepEqual(f.calls,['end','reply']);assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='owner'").get().state,'owned');
});
test('settled finished dominates waiting without repeating native end',async t=>{
 const f=remote(t,()=>({ok:true,state:'finished',generation:1,telegram_contacted:false}));
 assert.equal((await f.call('end',{reason:'finished'})).result.state,'finished');assert.equal((await f.call('end',{reason:'waiting'})).result.state,'finished');assert.deepEqual(f.calls,['end']);
});
test('direct weaker native end result cannot falsely confirm finished or gain repeat authority',async t=>{
 const f=remote(t,()=>({ok:true,state:'waiting',generation:1,telegram_contacted:false}));
 assert.equal((await f.call('end',{reason:'finished'})).result.code,'response_end_reason_mismatch');
 assert.equal((await f.call('end',{reason:'finished'})).result.code,'response_end_reason_mismatch');assert.deepEqual(f.calls,['end']);
});

test('legacy MCP returns remaining typing budget after slow reaction and preserves renewal',async t=>{
 let f;let slow=true;f=fixture(t,{before:m=>{if(m==='setMessageReaction'&&slow){f.tick(4000);slow=false;}}});
 const first=await f.call('telegram_response_status',{action:'begin',receipt,kind:'typing'});
 assert.equal(first.expires_in_ms,1000);assert.equal(first.refresh_after_ms,0);
 const refresh=await f.call('telegram_response_status',{action:'keep',receipt,kind:'typing'});
 assert.equal(refresh.ok,true);assert.equal(refresh.expires_in_ms,5000);assert.equal(refresh.refresh_after_ms,4000);
});
test('transport drops malformed budgets rather than forwarding arbitrary telemetry',async t=>{
 for(const expires_in_ms of [-1,30001,1.5,'5000',{secret:'synthetic'}]){
  const f=remote(t,()=>({ok:true,read_indication:'sent',thinking:'sent',expires_in_ms}));
  assert.equal(Object.hasOwn((await f.call('begin',{})).result,'expires_in_ms'),false);
 }
});
