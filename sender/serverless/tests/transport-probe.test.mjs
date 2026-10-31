import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const ORIGIN='https://receiver.example.invalid';
async function fixture(mode='manual'){
 const context=vm.createContext({}),calls=[];
 const sdk=new vm.SyntheticModule(['api','fetch'],function(){this.setExport('api',{getMe:async()=>({id:9001})});this.setExport('fetch',async(url,init)=>{calls.push({url,init});assert.ok(url===ORIGIN+'/bridge/serverless/redirect-probe'||url===ORIGIN+'/bridge/serverless/redirect-target');assert.ok(!init.headers||Object.keys(init.headers).join(',')==='content-type');assert.ok(!init.body||init.body==='{"probe":"dot-serverless-no-data-v1"}');if(mode==='network_failure')throw Error('private SDK diagnostic');if(init.redirect==='error'&&mode==='manual')throw Error('redirect disallowed');if(init.redirect==='manual'&&mode==='manual')return {status:307,url};return {status:200,url:ORIGIN+'/bridge/serverless/redirect-target'};});},{context,identifier:'sdk'});
 const mod=new vm.SourceTextModule(readFileSync(new URL('../tgcloud/endpoints/dotTransportProbe.js',import.meta.url),'utf8'),{context});await mod.link(s=>{assert.equal(s,'sdk');return sdk;});await mod.evaluate();return {call:mod.namespace.default,calls};
}
test('fixed transport probe compares safe redirect behavior without private payloads',async()=>{const f=await fixture();const r=await f.call({},{});assert.equal(r.bot_id,9001);assert.equal(r.baseline_ok,true);assert.equal(r.manual_status,307);assert.equal(r.manual_url_initial,true);assert.equal(r.error_mode_threw,true);assert.equal(f.calls.length,3);});
test('automatic-following SDK is detected instead of claimed safe',async()=>{const f=await fixture('auto');const r=await f.call({},{});assert.equal(r.manual_status,200);assert.equal(r.manual_url_initial,false);assert.equal(r.manual_url_target,true);assert.equal(r.error_mode_threw,false);});
test('network failure is distinguished from proven no-redirect behavior and errors redacted',async()=>{const f=await fixture('network_failure');const r=await f.call({},{});assert.equal(r.baseline_ok,false);assert.equal(r.manual_status,null);assert.ok(!JSON.stringify(r).includes('private'));});
test('caller cannot select URL, payload, credentials or context',async()=>{const f=await fixture();for(const args of [{url:'https://evil.test'},{token:'secret'},{update_id:1}])assert.equal((await f.call(args,{})).ok,false);assert.equal((await f.call({},{owner:'x'})).ok,false);assert.equal(f.calls.length,0);});
