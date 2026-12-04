import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import {handleMcp} from '../lib/probe.mjs';
import {bridgeReceiverUrl} from '../lib/telegram-bridge-config.mjs';
import {serverlessRouting} from '../lib/serverless-runtime-router.mjs';
import {nativeSources} from '../lib/serverless-runtime-bundle.mjs';
import {nativeSourceHash} from '../lib/serverless-native-project.mjs';
import {createRuntime} from '../serverless/tgcloud/lib/dotBridge.js';
import {createApprovalHandler} from '../serverless/tgcloud/lib/approvals.js';
import {RELAY_SCHEMA} from '../serverless/tgcloud/lib/schema-init.js';
import {fixture as nativeFixture, binding} from '../serverless/tests/helpers/ux-outbound-fixture.mjs';
import {database} from './helpers/database.mjs';
const sha=text=>createHash('sha256').update(text).digest('hex');
async function setup(t,{ambiguous=false}={}) {
  const f=await nativeFixture(t);
  let stamp=Date.now(), keyboard, prompt, uploads=0;
  const now=()=>stamp;
  const secret='test-bridge-secret'.repeat(3);
  const token='90001:'+'s'.repeat(30);
  const proof={...f.proof,received_at:Math.floor(stamp/1000)};
  const body=Buffer.from(JSON.stringify(proof)).toString('base64url');
  const receipt=body+'.'+createHmac('sha256',secret).update('telegram-bridge-receipt-v2.'+body).digest('base64url');
  const site=database(); t.after(()=>site.sql.close());
  site.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run(binding.owner_id);
  site.sql.prepare('INSERT INTO telegram_binding VALUES(1,?,?,?,?,?,?,?,?)').run(binding.owner_id,binding.bot_id,binding.chat_id,binding.sender_id,1,1,'fixture',1);
  site.sql.prepare('INSERT INTO telegram_serverless_route_state VALUES(1,?,?)').run(binding.owner_id,'active');
  site.sql.prepare('INSERT INTO telegram_bridge_config VALUES(1,?,?,?,?)').run(binding.owner_id,bridgeReceiverUrl,sha(secret),1);
  const managementToken='app123:test';
  const sourceHash=nativeSourceHash(nativeSources);
  site.sql.prepare('INSERT INTO telegram_serverless_native_migration VALUES(1,?,?,?,?,NULL,?)').run(binding.owner_id,'active',sourceHash,1,'now');
  site.sql.prepare('INSERT INTO telegram_serverless_verification VALUES(1,?,?,?,?,NULL,?)').run(binding.owner_id,sha(managementToken),binding.bot_id,'verified','now');
  f.sql.exec(RELAY_SCHEMA);
  f.sql.prepare('INSERT INTO dot_bridge_relay_config VALUES(1,?,?,?,?,?,1)').run(binding.owner_id,binding.bot_id,binding.chat_id,binding.sender_id,'b'.repeat(64));
  const bot={id:binding.bot_id,is_bot:true};
  const message={chat:{type:'private',id:binding.chat_id},from:bot,message_id:1002,date:Math.floor(stamp/1000),message_thread_id:7};
  const api={getMe:async()=>bot,sendMessage:async args=>{keyboard=args.reply_markup.inline_keyboard[0];prompt={...message,text:args.text};return {...prompt,reply_markup:args.reply_markup};},answerCallbackQuery:async()=>true};
  const native=createRuntime({db:f.db,api,now});
  const callback=createApprovalHandler({db:f.db,api,now});
  const decide=async(modify=()=>{},button=0,modifyArgument=()=>{})=>{
    const update={update_id:864,callback_query:{id:'click',from:{id:binding.sender_id,is_bot:false},message:structuredClone(prompt),data:keyboard[button].callback_data}};
    modify(update.callback_query);
    const argument=structuredClone(update.callback_query);
    modifyArgument(argument);
    return callback(argument,{update});
  };
  const project={revision:1,canonical_modules:nativeSources};
  const managementCalls=[];
  let afterRead;
  const runtime=serverlessRouting(managementToken,async(url,req)=>{
    managementCalls.push(url.split('/').pop());
    if(url.endsWith('/get')){
      if(afterRead)afterRead();
      return Response.json({ok:true,result:project});
    }
    const {args,ctx}=JSON.parse(req.body);
    return Response.json({ok:true,result:{result:await native(args,ctx)}});
  });
  const fetcher=async(url,req)=>{
    if(url.endsWith('/getMe'))return Response.json({ok:true,result:bot});
    const method=url.split('/').pop();assert.ok(['sendDocument','sendPhoto'].includes(method));uploads++;
    const form=req.body;assert.equal(form.get('chat_id'),String(binding.chat_id));assert.equal(form.get('message_thread_id'),'7');
    assert.deepEqual(JSON.parse(form.get('reply_parameters')),{message_id:proof.message_id,allow_sending_without_reply:false});
    const file=form.get(method==='sendDocument'?'document':'photo');
    if(ambiguous==='5xx')return Response.json({ok:false,error_code:500},{status:500});
    if(ambiguous)throw Error('timeout');
    return Response.json({ok:true,result:{...message,...(method==='sendPhoto'?{photo:[{file_id:'photo'}]}:{document:{file_name:file.name,file_size:file.size,mime_type:file.type}})}});
  };
  const call=async(name,args)=>{
    const body={jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:{receipt,...args}}};
    const req=new Request('https://test.local/mcp',{method:'POST',headers:{'Content-Type':'application/json','oai-authenticated-user-id':binding.owner_id},body:JSON.stringify(body)});
    const result=await (await handleMcp(req,{DB:site.DB,TELEGRAM_BOT_TOKEN:token,TELEGRAM_WEBHOOK_SECRET:secret},{bridge:{runtime,now,fetcher}})).json();return result.result?.structuredContent??result.error;
  };
  const description='Publish report 7 to the finance team';const action_hash=sha(description);
  return {call,decide,project,managementCalls,site:site.sql,onProjectRead:fn=>afterRead=fn,sql:f.sql,tick:ms=>stamp+=ms,get uploads(){return uploads;},approve:(args={})=>call('telegram_request_approval',{action:'request',description,action_hash,ttl_seconds:60,...args}),status:()=>call('telegram_request_approval',{action:'status',action_hash}),consume:(args={})=>call('telegram_request_approval',{action:'consume',action_hash,...args})};
}
const pdf={filename:'report.pdf',mime_type:'application/pdf',data_base64:Buffer.from('%PDF-'+'.'.repeat(20000)).toString('base64')};
const photo={filename:'chart.png',mime_type:'image/png',data_base64:Buffer.from('89504e470d0a1a0a','hex').toString('base64')};
for(const args of [pdf,photo])test('multipart '+args.mime_type+' reaches the exact signed topic once',async t=>{
  const f=await setup(t);const send=changes=>f.call('telegram_send_artifact',{...args,...changes});
  assert.equal((await send({chat_id:202})).code,-32602);assert.equal((await send({mime_type:'text/html'})).code,-32602);
  assert.equal((await send({data_base64:Buffer.from('wrong type').toString('base64')})).code,-32602);
  assert.equal((await send({receipt:'f'.repeat(100)})).code,'invalid_bridge_receipt');
  assert.equal((await send()).status,'sent');assert.equal((await send()).replayed,true);assert.equal((await send({filename:'another.'+args.filename.split('.').pop()})).code,'artifact_mismatch');assert.equal(f.uploads,1);
});
test('a lost artifact ACK keeps the event fenced',async t=>{
  const f=await setup(t,{ambiguous:true});for(let i=0;i<2;i++)assert.equal((await f.call('telegram_send_artifact',pdf)).status,'ambiguous');assert.equal(f.uploads,1);
});
test('an interrupted upload can be inspected without sending its bytes again',async t=>{
  const f=await setup(t,{ambiguous:true});
  assert.equal((await f.call('telegram_send_artifact',pdf)).status,'ambiguous');
  const status=await f.call('telegram_bridge_request_status',{});
  assert.equal(status.local.transport.artifact_state,'ambiguous');
  assert.equal(status.automatic_retry_allowed,false);
  assert.equal(f.uploads,1);
});
test('native route must still be open to upload',async t=>{const f=await setup(t);f.sql.exec("UPDATE dot_bridge_topics SET state='closed'");assert.equal((await f.call('telegram_send_artifact',pdf)).ok,false);assert.equal(f.uploads,0);});
test('only a signed callback for the owner and exact prompt can authorize one consume',async t=>{
  const f=await setup(t);assert.equal((await f.approve({action_hash:'a'.repeat(64)})).code,-32602);assert.equal((await f.approve()).status,'sent');assert.equal((await f.consume()).code,'approval_pending');assert.equal((await f.status()).state,'pending');assert.equal((await f.status()).retry_after_seconds,5);
  for(const change of [q=>q.from.id++, q=>q.message.message_thread_id++, q=>q.message.message_id++, q=>q.message.forward_origin={}, q=>q.data=q.data.replace('.y.','.n.'), q=>q.message.text='Different action'])assert.equal((await f.decide(change)).ok,false);
  assert.equal((await f.decide(undefined,0,query=>{query.id='other callback';})).code,'unsupported_callback');
  assert.equal((await f.decide()).ok,true);assert.equal((await f.decide()).ok,false);assert.equal((await f.consume({action_hash:'f'.repeat(64)})).ok,false);
  assert.equal((await f.status()).state,'decided');assert.equal((await f.consume()).decision,'approve');assert.equal((await f.status()).state,'consumed');assert.equal((await f.consume()).code,'approval_consumed');
});
test('TTL bounds the callback and consumption even after owner approval',async t=>{
  for(const click of [false,true]){const f=await setup(t);await f.approve();if(click)assert.equal((await f.decide()).ok,true);f.tick(60000);assert.equal((await f.decide()).ok,false);assert.equal((await f.consume()).code,'approval_expired');}
});

test('an HTTP 500 is fenced and a denied action cannot authorize work',async t=>{
  const first=await setup(t,{ambiguous:'5xx'});
  assert.equal((await first.call('telegram_send_artifact',pdf)).status,'ambiguous');
  assert.equal((await first.call('telegram_send_artifact',pdf)).status,'ambiguous');assert.equal(first.uploads,1);
  const f=await setup(t);await f.approve();assert.equal((await f.decide(undefined,1)).ok,true);assert.equal((await f.consume()).decision,'deny');assert.equal((await f.consume()).code,'approval_consumed');
});
test('artifact type, byte budget, and canonical encoding are enforced by the MCP entry',async t=>{
  const f=await setup(t);
  for(const changes of [{data_base64:pdf.data_base64+'===='},{data_base64:Buffer.alloc(1048577).toString('base64')},{filename:'../report.pdf'},{mime_type:['application/pdf']}])assert.equal((await f.call('telegram_send_artifact',{...pdf,...changes})).code,-32602);
  assert.equal(f.uploads,0);
});

test('receipt actions require the exact reviewed revision, sources, credential and active journal',async t=>{
  const cases=[
    [f=>f.project.revision++,['get']],
    [f=>f.project.canonical_modules={...nativeSources,'lib/approvals':'export default true'},['get']],
    [f=>f.site.exec("UPDATE telegram_serverless_native_migration SET phase='uncertain'"),[]],
    [f=>f.site.exec("UPDATE telegram_serverless_native_migration SET result_code='pending'"),[]],
    [f=>f.site.exec("UPDATE telegram_serverless_verification SET secret_hash='other'"),[]],
    [f=>f.site.exec("UPDATE telegram_serverless_native_migration SET source_hash='other'"),[]],
    [f=>f.onProjectRead(()=>f.site.exec("UPDATE telegram_serverless_native_migration SET phase='paused'")),['get']],
  ];
  for(const [change,expected] of cases){
    const f=await setup(t);await f.approve();assert.equal((await f.decide()).ok,true);
    f.managementCalls.length=0;change(f);
    assert.equal((await f.consume()).code,'native_project_pin_mismatch');
    assert.deepEqual(f.managementCalls,expected);
    assert.equal(f.sql.prepare('SELECT consumed FROM dot_bridge_approvals').get().consumed,0);
  }
  const f=await setup(t);f.project.revision++;
  assert.equal((await f.call('telegram_send_artifact',pdf)).code,'native_project_pin_mismatch');assert.equal(f.uploads,0);
});
