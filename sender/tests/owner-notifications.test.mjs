import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { database } from './helpers/database.mjs';
import { handleMcp } from '../lib/probe.mjs';
const token = '0:' + 'synthetic'.repeat(5), secret = 'synthetic_webhook_secret_0123456789abcdef';
const receiverUrl = 'https://receiver.example.com/telegram/webhook';
const args = { notification_key: 'task_20261023_done', text: 'Your task is ready.' };
function fixture(t, options = {}) {
  const f = database(); t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO probe_owner VALUES (1,?)').run('owner-a');
  f.sql.prepare('INSERT INTO telegram_binding VALUES (1,?,?,?,?,?,?,?,?)').run('owner-a', 90001, 10001, 10001, 700, 500, '90001:500', 1791000000);
  f.sql.prepare('INSERT INTO telegram_bridge_config VALUES (1,?,?,?,?)').run('owner-a', receiverUrl, createHash('sha256').update(secret).digest('hex'), 1791000000);
  const calls = [];
  const fetcher = async (url, init) => {
    const method = url.split('/').at(-1), body = JSON.parse(init.body); calls.push({method, body});
    assert.equal(init.redirect, 'manual');
    if (method === 'getMe') return Response.json({ok:true,result:{id:options.botId ?? 90001,is_bot:true}});
    assert.equal(method, 'sendMessage');
    if (options.failure === 'network') throw Error('secret '+token);
    if (options.failure === 'reject') return Response.json({ok:false,error_code:403,description:'Forbidden: bot was blocked by the user'}, {status:403});
    if (options.failure === 'malformed') return Response.json({ok:true,result:{message_id:702,chat:{id:10002,type:'private'},text:body.text}});
    return Response.json({ok:true,result:{message_id:702,chat:{id:10001,type:'private'},text:body.text}});
  };
  return {...f,calls, call:async(name='telegram_send_owner_message', input=args, user='owner-a')=>{
    const r=await handleMcp(new Request('https://example.test/mcp',{method:'POST',headers:{'content-type':'application/json',...(user?{'oai-authenticated-user-id':user}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:input}})}),{DB:options.wrapDb?.(f.DB)??f.DB,TELEGRAM_BOT_TOKEN:token,TELEGRAM_WEBHOOK_SECRET:secret},{notifications:{fetcher,receiverUrl}});
    const rpc=await r.json(); return {status:r.status,rpc,data:rpc.result?.structuredContent};
  }};
}
test('standalone message uses only the verified private owner, no receipt or reply',async t=>{
  const f=fixture(t), r=await f.call(); assert.equal(r.data?.status,'sent');
  const send=f.calls.find(c=>c.method==='sendMessage');
  assert.deepEqual(send.body,{chat_id:10001,text:args.text,link_preview_options:{is_disabled:true}});
  assert.deepEqual(f.calls.map(c=>c.method),['getMe','sendMessage']);
  for(const value of [token,secret,args.text,'10001'])assert.ok(!JSON.stringify(r.data).includes(value));
});
test('same key and text replays without networking, changed text is refused',async t=>{
  const f=fixture(t);await f.call();const count=f.calls.length;
  assert.equal((await f.call()).data.replayed,true);
  assert.equal((await f.call(undefined,{...args,text:'Changed'})).data.code,'notification_key_content_mismatch');
  assert.equal(f.calls.length,count);
});
test('simultaneous same-key calls send once',async t=>{
  const f=fixture(t);await Promise.all(Array.from({length:8},()=>f.call()));
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_owner_outbox').get().n,1);
});
test('different notification keys are independent, unchanged reply outbox is empty',async t=>{
  const f=fixture(t);await f.call();await f.call(undefined,{...args,notification_key:'another_task',text:'Another task is ready.'});
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,2);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_outbox').get().n,0);
});
test('unauthenticated and foreign callers cannot send or read',async t=>{
  const f=fixture(t);for(const user of [null,'other'])for(const name of ['telegram_send_owner_message','telegram_owner_message_status']){
    assert.equal((await f.call(name,name.endsWith('status')?{}:args,user)).status,user?403:401);
  }assert.equal(f.calls.length,0);
});
test('strict tool schemas reject destinations, receipts, secret selectors and invalid input',async t=>{
  const f=fixture(t);for(const input of [{...args,chat_id:10002},{...args,receipt:'not-needed'},{...args,token:'secret'},{...args,text:''},{...args,text:' '},{...args,text:'x'.repeat(4001)},{...args,notification_key:'a.b'},{...args,notification_key:''},{...args,notification_key:'x'.repeat(81)}]){
    assert.equal((await f.call(undefined,input)).rpc.error?.code,-32602);
  }
  for(const input of [{chat_id:10001},{notification_key:'a.b'},{notification_key:null}])assert.equal((await f.call('telegram_owner_message_status',input)).rpc.error?.code,-32602);
  assert.equal(f.calls.length,0);
});
test('valid upper bounds and Unicode text are accepted',async t=>{
  const f=fixture(t);assert.equal((await f.call(undefined,{notification_key:'x'.repeat(80),text:'я'.repeat(4000)})).data.status,'sent');
});
test('unbound or invalid private-chat binding fails closed before networking',async t=>{
  for(const mutation of ["DELETE FROM telegram_binding","UPDATE telegram_binding SET chat_id=10002","UPDATE telegram_binding SET bot_id=0","DELETE FROM probe_owner"]){
    const f=fixture(t);f.sql.exec(mutation);assert.equal((await f.call()).data.ok,false);assert.equal(f.calls.length,0);
  }
});
test('inactive or changed bridge configuration cannot send',async t=>{
  for(const mutation of ["DELETE FROM telegram_bridge_config","UPDATE telegram_bridge_config SET secret_hash='changed'","UPDATE telegram_bridge_config SET receiver_url='https://other.test/telegram/webhook'"]){
    const f=fixture(t);f.sql.exec(mutation);assert.equal((await f.call()).data.code,'bridge_not_active');assert.equal(f.calls.length,0);
  }
});
test('changed bot identity cannot send',async t=>{
  const f=fixture(t,{botId:99999});assert.equal((await f.call()).data.code,'bot_identity_changed');assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);
});
for(const [failure,state] of [['network','ambiguous'],['reject','rejected'],['malformed','ambiguous']])test(`${failure} send outcome is durable and never retried`,async t=>{
  const f=fixture(t,{failure});const first=await f.call();assert.equal(first.data.status,state);const count=f.calls.length;
  assert.equal((await f.call()).data.status,state);assert.equal(f.calls.length,count);
  assert.equal((await f.call('telegram_owner_message_status',{notification_key:args.notification_key})).data.outcome.status,state);
  assert.ok(!JSON.stringify(first).includes(token));
});
test('failed outcome storage leaves a durable locked sending record',async t=>{
  const f=fixture(t,{wrapDb:db=>({prepare(query){if(query.startsWith('UPDATE telegram_owner_outbox'))return {bind:()=>({run:async()=>{throw Error('failed');}})};return db.prepare(query);}})});
  assert.equal((await f.call()).data.code,'send_outcome_storage_uncertain');const count=f.calls.length;
  assert.equal((await f.call()).data.status,'ambiguous');assert.equal(f.calls.length,count);
});
test('reservation failure cannot send',async t=>{
  const f=fixture(t,{wrapDb:db=>({prepare(query){if(query.startsWith('INSERT OR IGNORE INTO telegram_owner_outbox'))return {bind:()=>({run:async()=>{throw Error('failed');}})};return db.prepare(query);}})});
  assert.equal((await f.call()).data.ok,false);assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);
});
test('status is local, no message contents or destination, and works after configuration changes',async t=>{
  const f=fixture(t);const before=(await f.call('telegram_owner_message_status',{})).data;
  assert.equal(before?.standalone_send_available,true);assert.equal(before.attempt_count,0);assert.equal(f.calls.length,0);
  assert.equal((await f.call('telegram_owner_message_status',{notification_key:'missing'})).data.found,false);
  await f.call();const count=f.calls.length;f.sql.exec('DELETE FROM telegram_bridge_config');
  const status=(await f.call('telegram_owner_message_status',{notification_key:args.notification_key})).data;
  assert.equal(status.standalone_send_available,false);assert.equal(status.attempt_count,1);assert.equal(status.outcome.status,'sent');assert.equal(f.calls.length,count);
  for(const value of [token,secret,args.text,'10001'])assert.ok(!JSON.stringify(status).includes(value));
});
test('reservation that commits then throws is permanently locked without sending',async t=>{
  const f=fixture(t,{wrapDb:db=>({prepare(query){
    const stmt=db.prepare(query);
    if(!query.startsWith('INSERT OR IGNORE INTO telegram_owner_outbox'))return stmt;
    return {bind:(...values)=>({run:async()=>{await stmt.bind(...values).run();throw Error('commit acknowledgement lost');}})};
  }})});
  assert.equal((await f.call()).data.code,'notification_storage_unavailable');
  assert.equal((await f.call()).data.status,'ambiguous');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_owner_outbox').get().n,1);
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,0);
});
