import test from 'node:test';import assert from 'node:assert/strict';import {handleMcp} from '../worker/index.js';
import {database} from './helpers/database.mjs';
const {DB}=database();
const call=async(method,params={})=>(await handleMcp(new Request('https://receiver.test/mcp',{method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':'owner'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),{DB})).json();
const value=r=>r.result?.data??r.result;
test('lite Receiver advertises only message source and no choice tool',async()=>{const list=value(await call('events/list'));assert.deepEqual(list.events.map(x=>x.name),['telegram.message']);assert.ok(!value(await call('tools/list')).tools.some(x=>x.name==='read_bridge_choice'));});
test('choice direct calls and subscriptions rejected before storage',async()=>{for(const [method,params] of [['tools/call',{name:'read_bridge_choice',arguments:{event_id:'evt_tg_'+'a'.repeat(64)}}],['events/subscribe',{name:'telegram.choice'}],['events/unsubscribe',{name:'telegram.choice'}]]){const r=await call(method,params);assert.equal(r.error?.code,-32602);}});
