import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {database} from './helpers/database.mjs';
import {handleMcp} from '../lib/probe.mjs';
import {nativeSources} from '../lib/serverless-runtime-bundle.mjs';
const name='telegram_bridge_request_status',secret='synthetic_webhook_secret_0123456789abcdef',token='app123:synthetic_management_secret_only';
const receiverUrl='https://receiver.example.com/telegram/webhook';
function fixture(t,{mode='active',remote,nativeProject}={}){
 const f=database();t.after(()=>f.sql.close());const now=Date.now(),seconds=Math.floor(now/1000);
 f.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run('owner');
 f.sql.prepare('INSERT INTO telegram_binding VALUES(1,?,?,?,?,?,?,?,?)').run('owner',9001,101,101,1,1,'fixture',1);
 f.sql.prepare('INSERT INTO telegram_bridge_config VALUES(1,?,?,?,?)').run('owner',receiverUrl,createHash('sha256').update(secret).digest('hex'),seconds);
 if(mode)f.sql.prepare('INSERT INTO telegram_serverless_route_state VALUES(1,?,?)').run('owner',mode);
 const proof={v:1,bot_id:9001,chat_id:101,sender_id:101,message_id:721,update_id:5,message_date:seconds,received_at:seconds,text_sha256:'a'.repeat(64)};
 const receipt=(changes={})=>{const p={...proof,...changes},encoded=Buffer.from(JSON.stringify(p)).toString('base64url');return encoded+'.'+createHmac('sha256',secret).update(`telegram-bridge-receipt-v${p.v}.`+encoded).digest('base64url');};
 const calls=[],writes=[];
 const db={prepare(q){if(!/^SELECT\b/i.test(q)){writes.push(q);throw Error('unexpected write');}return f.DB.prepare(q);}};
 const fetcher=async(url,init)=>{calls.push({url,method:init.method,redirect:init.redirect,body:JSON.parse(init.body??'null')});if(nativeProject&&url==='https://cloud.telegram.org/app123/manage/get')return Response.json({ok:true,result:nativeProject,logs:[token]});if(remote instanceof Error)throw remote;return Response.json({ok:true,result:{result:remote??{ok:true,event:{operation_locked:false,reply:{ok:false,status:'ambiguous',telegram_message_id:null,code:'telegram_response_uncertain',text_hash:'a'.repeat(64),text:'do not disclose'},completion:null,progress:null}}}});};
 const call=async(args={receipt:receipt()},user='owner')=>{const r=await handleMcp(new Request('https://test/mcp',{method:'POST',headers:{'content-type':'application/json',...(user?{'oai-authenticated-user-id':user}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),{DB:db,TELEGRAM_BOT_TOKEN:'0:synthetic',TELEGRAM_WEBHOOK_SECRET:secret,TGCLOUD_MANAGEMENT_TOKEN:token},{bridge:{receiverUrl,now:()=>now},serverless:{fetcher}});return {status:r.status,...await r.json()};};
 return {...f,receipt,call,calls,writes,now};
}
const data=r=>r.result?.structuredContent;
test('receipt status bypasses expired outer fence and never initializes or reconciles storage',async t=>{
 const f=fixture(t);f.sql.prepare('INSERT INTO telegram_bridge_operation VALUES(?,?,?)').run('9001:5','secret-holder',f.now-1);
 f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES(?,?,?,?,?,?,?,?,?,?)").run('event:9001:5','event:9001:5','owner','event','owner',null,'blocked:reply:private-holder',null,'then','then');
 f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES(?,?,?,?,?,?,?,?,?,?)").run('event:9001:5/reply','event:9001:5','owner','event','reply','a'.repeat(64),'ambiguous',null,'then','then');
 const before=f.sql.prepare('SELECT * FROM telegram_serverless_transport').all();const r=data(await f.call());
 assert.equal(r?.ok,true);assert.equal(r.local.operation_locked,true);assert.equal(r.local.operation_lock_expired,true);assert.equal(r.local.transport.owner_state,'blocked');assert.equal(r.local.transport.reply_state,'ambiguous');assert.equal(r.native.event.reply.code,'telegram_response_uncertain');
 assert.deepEqual(f.writes,[]);assert.deepEqual(f.sql.prepare('SELECT * FROM telegram_serverless_transport').all(),before);assert.equal(f.sql.prepare('SELECT holder FROM telegram_bridge_operation').get().holder,'secret-holder');
 assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].body.args,{operation:'status',args:{}});assert.equal(f.calls[0].body.ctx.receipt_proof.message_id,721);assert.equal(r.automatic_retry_allowed,false);
 for(const s of ['secret-holder','private-holder','do not disclose','a'.repeat(64),secret,token])assert.ok(!JSON.stringify(r).includes(s),s);
});
test('paused owned native event is inspectable without enabling or changing the route',async t=>{
 const f=fixture(t,{mode:'paused'});f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES('event:9001:5','event:9001:5','owner','event','owner',NULL,'owned',NULL,'then','then')").run();
 assert.equal(data(await f.call())?.native.event.reply.status,'ambiguous');assert.equal(f.calls.length,1);assert.deepEqual(f.writes,[]);
});
test('legacy event status is local only and never claims a remote key',async t=>{
 const f=fixture(t,{mode:null});const r=data(await f.call());assert.equal(r?.ok,true);assert.equal(r.local.operation_locked,false);assert.equal(r.native,null);assert.equal(f.calls.length,0);assert.deepEqual(f.writes,[]);
});
test('status rejects arbitrary selectors, forged, stale, cross-owner and mismatched receipts before traffic',async t=>{
 const f=fixture(t);
 for(const args of [{receipt:f.receipt(),message_id:721},{receipt:f.receipt(),notification_key:'n'},{receipt:f.receipt()+'x'}, {receipt:f.receipt({received_at:1})},{receipt:f.receipt({chat_id:102,sender_id:102})}]){const r=await f.call(args);assert.ok(r.error||data(r)?.ok===false);}
 assert.equal((await f.call(undefined,'other')).status,403);assert.equal((await f.call(undefined,'')).status,401);assert.deepEqual(f.calls,[]);assert.deepEqual(f.writes,[]);
});
test('native failure remains bounded and does not mutate or imply recovery',async t=>{
 const f=fixture(t,{remote:new Error('secret error '+token)});const r=data(await f.call());assert.equal(r?.native.ok,false);assert.equal(r.native.code,'serverless_network_uncertain');assert.equal(r.automatic_retry_allowed,false);assert.deepEqual(f.writes,[]);assert.ok(!JSON.stringify(r).includes(token));
});
test('native sent proof is observed but never reconciled into blocked sender rows',async t=>{
 const f=fixture(t,{remote:{ok:true,event:{operation_locked:false,reply:{ok:true,status:'sent',telegram_message_id:722,text_hash:'a'.repeat(64)},completion:null,progress:null}}});
 f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES('event:9001:5','event:9001:5','owner','event','owner',NULL,'blocked:reply:holder',NULL,'then','then')").run();
 f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES('event:9001:5/reply','event:9001:5','owner','event','reply',?,'ambiguous',NULL,'then','then')").run('a'.repeat(64));
 const r=data(await f.call());assert.equal(r?.native.event.reply.telegram_message_id,722);assert.equal(f.sql.prepare("SELECT state FROM telegram_serverless_transport WHERE operation='reply'").get().state,'ambiguous');assert.deepEqual(f.writes,[]);
});
test('native response lacking the requested event fails closed rather than claiming inspected status',async t=>{
 const f=fixture(t,{remote:{ok:true,owner_verified:true}});const r=data(await f.call());assert.equal(r?.native.ok,false);assert.equal(r.native.code,'serverless_response_invalid');assert.deepEqual(f.writes,[]);
});
test('signed v2 topic message receipts keep their authenticated native scope',async t=>{
 for(const source of [{kind:'message'}]){
  const f=fixture(t);const r=data(await f.call({receipt:f.receipt({v:2,route:{kind:'topic',thread_id:707},source})}));assert.equal(r?.native.event.reply.status,'ambiguous');assert.deepEqual(f.calls[0].body.ctx.receipt_proof.source,source);assert.deepEqual(f.calls[0].body.ctx.receipt_proof.route,{kind:'topic',thread_id:707});assert.deepEqual(f.writes,[]);
 }
});

test('native fresh revision one inspection loads the fixed project snapshot then performs only receipt-scoped status',async t=>{
 const modules={...nativeSources,'endpoints/dotBridge':nativeSources['endpoints/dotBridge']+'\n// Retrieved fresh-revision-one fixture; not the fallback bundle.'};
 const f=fixture(t,{nativeProject:{revision:1,canonical_modules:modules}});
 f.sql.prepare("INSERT INTO telegram_serverless_native_migration VALUES(1,'owner','active','private-source-hash',1,NULL,'then')").run();
 f.sql.prepare("INSERT INTO telegram_bridge_operation VALUES('9001:5','private-holder',?)").run(f.now-1);
 const before=f.sql.prepare('SELECT * FROM telegram_serverless_native_migration').get();
 const r=data(await f.call({receipt:f.receipt({v:2,route:{kind:'topic',thread_id:707},source:{kind:'message'}})}));
 assert.equal(r?.native.event.reply.code,'telegram_response_uncertain');
 assert.deepEqual(f.calls.map(({url,method,redirect})=>({url,method,redirect})),[
  {url:'https://cloud.telegram.org/app123/manage/get',method:'GET',redirect:'manual'},
  {url:'https://cloud.telegram.org/app123/manage/run',method:'POST',redirect:'manual'},
 ]);
 assert.equal(f.calls[0].body,null);
 assert.deepEqual(f.calls[1].body.sources,modules);
 assert.equal(f.calls[1].body.module,'endpoints/dotBridge');
 assert.deepEqual(f.calls[1].body.args,{operation:'status',args:{}});
 assert.equal(f.calls[1].body.ctx.owner_id,'owner');
 assert.equal(f.calls[1].body.ctx.receipt_proof.message_id,721);
 assert.deepEqual(f.calls[1].body.ctx.receipt_proof.route,{kind:'topic',thread_id:707});
 assert.deepEqual(f.writes,[]);
 assert.deepEqual(f.sql.prepare('SELECT * FROM telegram_serverless_native_migration').get(),before);
 assert.equal(f.sql.prepare('SELECT holder FROM telegram_bridge_operation').get().holder,'private-holder');
 assert.equal(r.automatic_retry_allowed,false);
 for(const value of [token,'private-holder','private-source-hash','Retrieved fresh-revision-one fixture'])assert.ok(!JSON.stringify(r).includes(value));
});

test('lite status rejects choice-source receipts before native traffic',async t=>{
 const f=fixture(t);const r=data(await f.call({receipt:f.receipt({v:2,route:{kind:'topic',thread_id:707},source:{kind:'choice',question_id:'q1',answer_kind:'button'}})}));
 assert.equal(r?.ok,false);assert.equal(r.code,'unsupported_receipt_source');assert.deepEqual(f.calls,[]);assert.deepEqual(f.writes,[]);
});

test('MCP catalog exposes only the unchanged receipt selector for read-only request status',async()=>{
 const response=await handleMcp(new Request('https://test/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}),{});
 const catalog=(await response.json()).result.tools;const tool=catalog.find(t=>t.name===name);
 assert.ok(tool);assert.deepEqual(Object.keys(tool.inputSchema.properties),['receipt']);assert.deepEqual(tool.inputSchema.required,['receipt']);assert.equal(tool.inputSchema.additionalProperties,false);assert.equal(tool.annotations.readOnlyHint,true);assert.equal(tool.annotations.destructiveHint,false);
 assert.equal(catalog.some(t=>/voice|choice|question|upgrade/.test(t.name)),false);
});
