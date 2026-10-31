import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
const root=fileURLToPath(new URL('../tgcloud/',import.meta.url));
const binding={owner_id:'owner-a',bot_id:90001,chat_id:10001,sender_id:10001};
const ctx={contract:'dot-bridge-management-v1',owner_id:'owner-a',bot_id:90001};
class BotApiError extends Error {constructor(code){super('Do not expose this SDK diagnostic');this.code=code;this.description='Forbidden: bot was blocked by the user';this.method='sendMessage';this.parameters={};}}
function sandbox(t, options={}){
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());const calls=[],queries=[];
  const db={
    async get(q,p={}){queries.push({mode:'get',q,p});return sql.prepare(q).get(p)??null;},
    async all(q,p={}){queries.push({mode:'all',q,p});return sql.prepare(q).all(p);},
    async run(q,p={}){queries.push({mode:'run',q,p});const r=sql.prepare(q).run(p);return {rowsAffected:Number(r.changes),lastInsertRowid:Number(r.lastInsertRowid),rows:[]};},
  };
  const api={
    async getMe(){calls.push({method:'getMe'});return {id:90001,is_bot:true};},
    async sendMessage(params){calls.push({method:'sendMessage',params});if(options.reject)throw new BotApiError(403);return {message_id:702,chat:{id:10001,type:'private'},text:params.text};},
    async editMessageText(params){calls.push({method:'editMessageText',params});return {message_id:params.message_id,chat:{id:10001,type:'private'},text:params.text};},
    async setMessageReaction(params){calls.push({method:'setMessageReaction',params});return true;},
    async sendMessageDraft(params){calls.push({method:'sendMessageDraft',params});return true;},
  };
  // Deliberately no Node, Buffer, process, require, timers, fetch, abort or text codec APIs.
  const context=vm.createContext(options.deferCrypto ? {} : {crypto:webcrypto});
  const sdk=new vm.SyntheticModule(['db','api','BotApiError'],function(){this.setExport('db',db);this.setExport('api',api);this.setExport('BotApiError',BotApiError);},{context,identifier:'sdk'});
  const modules=new Map([['sdk',sdk]]);
  const load=async key=>{
    if(modules.has(key))return modules.get(key);
    const mod=new vm.SourceTextModule(readFileSync(root+key+'.js','utf8'),{context,identifier:key});modules.set(key,mod);
    return mod;
  };
  const link=(specifier,importer)=>{
    if(specifier==='sdk')return sdk;
    assert.ok(specifier.startsWith('.') && specifier.endsWith('.js'),'runtime imports only sdk or explicit relative .js');
    return load(new URL(specifier,'file:///'+importer.identifier+'.js').pathname.slice(1,-3));
  };
  const entry=async name=>{const m=await load('endpoints/'+name);if(m.status==='unlinked')await m.link(link);if(m.status!=='evaluated')await m.evaluate();return m.namespace.default;};
  return {sql,calls,queries,context,entry};
}
test('actual endpoint resolves invocation crypto after module evaluation without crypto',async t=>{
  const f=sandbox(t,{deferCrypto:true});
  assert.equal(vm.runInContext('typeof crypto',f.context),'undefined');
  const main=await f.entry('dotBridge');
  const init=await f.entry('dotInitialize');
  const enable=await f.entry('dotSetEnabled');
  f.context.crypto=webcrypto;
  assert.equal((await init(binding,ctx)).enabled,false);
  assert.equal((await enable({enabled:1},ctx)).enabled,true);
  const result=await main({operation:'notify',args:{notification_key:'invocation_crypto',text:'abc'}},ctx);
  assert.equal(result.status,'sent',JSON.stringify(result));
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
  assert.equal(f.sql.prepare('SELECT state,text_hash FROM dot_bridge_attempts').get().text_hash,createHash('sha256').update('abc').digest('hex'));
  assert.equal((await main({operation:'notify',args:{notification_key:'invocation_crypto',text:'abc'}},ctx)).replayed,true);
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
});
test('actual endpoint bundle runs against async SDK contract without Node, timers or TextEncoder',async t=>{
  const f=sandbox(t);
  assert.equal(vm.runInContext('typeof Buffer+":"+typeof process+":"+typeof setTimeout+":"+typeof AbortSignal+":"+typeof TextEncoder+":"+typeof TextDecoder',f.context),'undefined:undefined:undefined:undefined:undefined:undefined');
  const init=await f.entry('dotInitialize');assert.equal((await init(binding,ctx)).enabled,false);
  const enable=await f.entry('dotSetEnabled');assert.equal((await enable({enabled:1},ctx)).enabled,true);
  const main=await f.entry('dotBridge');
  const first=await main({operation:'notify',args:{notification_key:'sdk_contract',text:'Actual bundled runtime'}},ctx);
  assert.equal(first.status,'sent');
  assert.equal((await main({operation:'notify',args:{notification_key:'sdk_contract',text:'Actual bundled runtime'}},ctx)).replayed,true);
  assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,1);
  assert.deepEqual(f.calls.find(c=>c.method==='sendMessage').params.chat_id,10001);
  for(const q of f.queries){assert.ok(q.p && !Array.isArray(q.p));assert.ok(!q.q.includes('?'));}
  const snapshot=await main({operation:'status',args:{notification_key:'sdk_contract'}},ctx);
  assert.equal(snapshot.outcome.status,'sent');assert.equal(snapshot.telegram_contacted,false);
});
test('SDK BotApiError is caught from actual imported constructor and safely summarized',async t=>{
  const f=sandbox(t,{reject:true});const init=await f.entry('dotInitialize');await init(binding,ctx);await (await f.entry('dotSetEnabled'))({enabled:1},ctx);
  const r=await (await f.entry('dotBridge'))({operation:'notify',args:{notification_key:'blocked',text:'x'}},ctx);
  assert.equal(r.status,'rejected');assert.equal(r.telegram_http_status,403);assert.equal(r.rejection_reason,'bot_blocked');assert.ok(!JSON.stringify(r).includes('Do not expose'));
});
test('deployed-shape MiniApp ctx cannot call initialization, enable or outbound endpoints',async t=>{
  const f=sandbox(t),mini={...ctx,initData:{user:{id:10001}}};
  assert.equal((await (await f.entry('dotInitialize'))(binding,mini)).ok,false);
  await (await f.entry('dotInitialize'))(binding,ctx);
  assert.equal((await (await f.entry('dotSetEnabled'))({enabled:1},mini)).ok,false);
  await (await f.entry('dotSetEnabled'))({enabled:1},ctx);
  assert.equal((await (await f.entry('dotBridge'))({operation:'notify',args:{notification_key:'no',text:'x'}},mini)).ok,false);
  assert.equal(f.calls.filter(c=>c.method!=='getMe').length,0);
});


test('portable native text hashing matches Node UTF-8 including unpaired surrogates',async t=>{
  const f=sandbox(t);await (await f.entry('dotInitialize'))(binding,ctx);await (await f.entry('dotSetEnabled'))({enabled:1},ctx);
  const main=await f.entry('dotBridge');
  const samples=[
    'abc','Привет, это dot.','👀 👨‍👩‍👧‍👦','e\u0301',
    '\u0000','\u007f','\u0080','\u07ff','\u0800','\ud7ff','\ue000','\uffff',
    '\ud800','\udfff','\ud800A','A\udfff','\ud800\ud800\udc00','\udc00\ud800',
    '\udbff\udfff','\ud800\udc00','\ud800\udfff','\udbff\udc00',
    'я'.repeat(4000),'\ud800'.repeat(4000),
  ];
  // Deterministic broad UTF-16 coverage is independent of the runtime encoder.
  for(let start=0;start<65536;start+=512){let text='x';for(let i=start;i<Math.min(start+512,65536);i++)text+=String.fromCharCode(i);samples.push(text);}
  for(const [i,text] of samples.entries()){
    const key='unicode_'+i,result=await main({operation:'notify',args:{notification_key:key,text}},ctx);
    assert.equal(result.status,'sent',JSON.stringify({i,code:result.code}));
    const status=await main({operation:'status',args:{notification_key:key}},ctx);
    assert.equal(status.outcome.text_hash,createHash('sha256').update(text,'utf8').digest('hex'),'sample '+i);
  }
  const stamp=Math.floor(Date.now()/1000);
  const receipt={...ctx,receipt_proof:{v:1,bot_id:90001,chat_id:10001,sender_id:10001,message_id:701,update_id:501,message_date:stamp,received_at:stamp,text_sha256:'a'.repeat(64)}};
  assert.equal((await main({operation:'begin',args:{}},receipt)).ok,true);
  assert.equal((await main({operation:'status',args:{}},receipt)).event.progress.last_confirmed_text_hash,'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

// This contract harness loads the actual immutable rich compiler bundle and SDK
// dispatch shape. It is not an outbound endpoint, deployment, or live canary.
async function richSandbox(response) {
  const { runtimeSources } = await import('../../lib/serverless-runtime-bundle.mjs');
  const calls=[],context=vm.createContext({});
  const api=new Proxy({}, {get:(_target,method)=>async params=>{calls.push({method,params});return response(method,params);}});
  const sdk=new vm.SyntheticModule(['api'],function(){this.setExport('api',api);},{context});
  const cache=new Map([['sdk',sdk]]);
  const load=async name=>{
    if(cache.has(name))return cache.get(name);
    assert.equal(typeof runtimeSources[name],'string','closed rich dependency map: '+name);
    const m=new vm.SourceTextModule(runtimeSources[name],{context,identifier:name});cache.set(name,m);
    await m.link((s,from)=>load(new URL(s,'file:///'+from.identifier+'.js').pathname.slice(1,-3)));return m;
  };
  const entry=new vm.SourceTextModule(`import {api} from 'sdk';
    import {chooseWireContent,projectReturnedRich} from './lib/ux-rich.js';
    export default async function(content,richSupported){
      const wire=chooseWireContent(content,{richSupported});
      if(wire.kind==='plain')return api.sendMessage({chat_id:10001,text:wire.text});
      const message=await api.sendRichMessage({chat_id:10001,rich_message:wire.rich_message});
      return {expected:wire.semantic,actual:projectReturnedRich(message.rich_message)};
    }`,{context,identifier:'contract'});
  await entry.link(s=>s==='sdk'?sdk:load('lib/ux-rich'));await entry.evaluate();
  return {calls,context,run:entry.namespace.default};
}
test('actual native rich compiler map runs codec/timer-free and checks returned Message.rich_message, never Message.text',async()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/ux-rich-wire.json',import.meta.url)));
  const f=await richSandbox(()=>({...fixture.message,text:'must not be compared'}));
  assert.equal(vm.runInContext('[typeof Buffer,typeof process,typeof crypto,typeof setTimeout,typeof TextEncoder,typeof TextDecoder].join(":")',f.context),'undefined:undefined:undefined:undefined:undefined:undefined');
  const result=await f.run({kind:'rich',blocks:fixture.blocks},true);
  assert.equal(JSON.stringify(result.actual),JSON.stringify(result.expected));
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls)),[{method:'sendRichMessage',params:{chat_id:10001,rich_message:fixture.input}}]);
});
test('a plain-text-only or changed rich SDK return cannot confirm rich success; failed attempted call never triggers fallback',async()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/ux-rich-wire.json',import.meta.url))),content={kind:'rich',blocks:fixture.blocks};
  const missing=await richSandbox(()=>({message_id:702,text:fixture.plain}));
  await assert.rejects(missing.run(content,true),/invalid_returned_rich/);
  assert.deepEqual(missing.calls.map(c=>c.method),['sendRichMessage']);
  const changed=structuredClone(fixture.message);changed.rich_message.blocks[2].is_open=true;
  const f=await richSandbox(()=>changed),result=await f.run(content,true);
  assert.notEqual(JSON.stringify(result.actual),JSON.stringify(result.expected));
  assert.deepEqual(f.calls.map(c=>c.method),['sendRichMessage']);
  const failed=await richSandbox(()=>{throw new BotApiError(400);});
  await assert.rejects(failed.run(content,true),BotApiError);
  assert.deepEqual(failed.calls.map(c=>c.method),['sendRichMessage']);
  const unavailable=await richSandbox((_method,params)=>({text:params.text}));
  await unavailable.run(content,false);
  assert.deepEqual(unavailable.calls.map(c=>c.method),['sendMessage']);
  assert.equal(unavailable.calls[0].params.text,fixture.plain);
});
