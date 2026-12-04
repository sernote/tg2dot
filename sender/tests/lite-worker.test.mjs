import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/entry.mjs';
const request=(method,params={},user)=>new Request('https://sender.example.invalid/mcp',{method:'POST',headers:{'content-type':'application/json',...(user?{'oai-authenticated-user-id':user}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
test('lite worker keeps anonymous MCP discovery but rejects unauthenticated tool actions',async()=>{
 assert.equal((await worker.fetch(request('initialize'),{})).status,200);
 assert.equal((await worker.fetch(request('tools/call',{name:'connector_status'}),{})).status,401);
});
test('lite worker preserves authenticated owner denial without replacing principal',async()=>{
 const db={prepare(){return {first:async()=>({user_id:'owner-a'})}}};
 const r=await worker.fetch(request('tools/call',{name:'connector_status'},'owner-b'),{DB:db});
 assert.equal(r.status,403);assert.match(await r.text(),/owner/i);
});
test('lite worker routes authenticated MCP exactly and preserves origin rejection',async()=>{
 const r=await worker.fetch(request('tools/list',{},'owner-a'),{});
 assert.ok((await r.json()).result.tools.length>0);
 const foreign=request('tools/list');foreign.headers.set('origin','https://foreign.invalid');
 assert.equal((await worker.fetch(foreign,{})).status,403);
});
test('lite worker status never exposes information before authentication',async()=>{
 assert.equal((await worker.fetch(new Request('https://sender.example.invalid/api/status'),{})).status,401);
 assert.equal((await worker.fetch(new Request('https://sender.example.invalid/mcp'),{})).status,405);
 assert.equal((await worker.fetch(new Request('https://sender.example.invalid/not-found'),{})).status,404);
});
test('lite home describes protected Sites secret entry, never accepts a credential',async()=>{
 const r=await worker.fetch(new Request('https://sender.example.invalid/'),{});
 assert.equal(r.status,302);assert.match(r.headers.get('location'),/signin-with-chatgpt/);
 const home=await worker.fetch(new Request('https://sender.example.invalid/',{headers:{'oai-authenticated-user-id':'owner-a'}}),{});
 const text=await home.text();assert.match(text,/Settings/);assert.match(text,/TELEGRAM_BOT_TOKEN/);assert.doesNotMatch(text,/<input|<form/);
});
test('lite status maps foreign owner to 403 and storage failure to redacted 503',async()=>{
 const req=()=>new Request('https://sender.example.invalid/api/status',{headers:{'oai-authenticated-user-id':'owner-b'}});
 const db={prepare(){return {first:async()=>({user_id:'owner-a'})}}};
 assert.equal((await worker.fetch(req(),{DB:db})).status,403);
 const failed=await worker.fetch(req(),{});assert.equal(failed.status,503);assert.deepEqual(await failed.json(),{error:'storage_unavailable'});
});
