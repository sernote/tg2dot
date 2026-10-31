import test from 'node:test';
import assert from 'node:assert/strict';
import {readNativeProject} from '../lib/serverless-native-project.mjs';
const token='app123:synthetic_management_secret_only';
const modules={'endpoints/dotBridge':'export default async function() {}','lib/dotBridge':'export const version = 1;','lib/deep/helper-one':'export const value = 1;','handlers/message':'export default function() {}',schema:''};
const project=(changes={})=>({revision:7,canonical_modules:modules,...changes});
const response=value=>Response.json({ok:true,result:value,logs:[token]});
function fixture(respond=()=>response(project())){
 const calls=[];
 const fetcher=async(url,init)=>{calls.push({url,init});return respond(url,init);};
 return {calls,call:options=>readNativeProject({token,fetcher,...options})};
}
test('reads complete native project through fixed authenticated GET and returns an immutable internal snapshot',async()=>{
 const f=fixture();const result=await f.call();assert.deepEqual(result,{ok:true,revision:7,sources:modules});assert.equal(f.calls.length,1);
 const {url,init}=f.calls[0];assert.equal(url,'https://cloud.telegram.org/app123/manage/get');assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');assert.equal(init.headers.Authorization,'Bearer '+token);assert.ok(init.signal);assert.equal(init.body,undefined);assert.equal(Object.isFrozen(result.sources),true);assert.ok(!JSON.stringify(result).includes(token));assert.equal(result.logs,undefined);
});
test('revision zero is valid and nested library modules are preserved without evaluation',async()=>{
 const executableMarker="globalThis.__NATIVE_PROJECT_MUST_NOT_RUN__ = true;";
 const f=fixture(()=>response(project({revision:0,canonical_modules:{...modules,'lib/nested/sub/file_name':executableMarker}})));const result=await f.call();assert.equal(result.ok,true);assert.equal(result.revision,0);assert.equal(result.sources['lib/nested/sub/file_name'],executableMarker);assert.equal(globalThis.__NATIVE_PROJECT_MUST_NOT_RUN__,undefined);
});
test('invalid credentials and extra execution selectors fail before networking',async()=>{
 const f=fixture();for(const bad of [undefined,null,'','app123:bad\n',' app123:bad','app123:bad ','app123:bad/secret','app123:bad:extra','appx:bad','app123456789012345678901:bad','https://evil.test','app123:'+ 's'.repeat(257)])assert.equal((await f.call({token:bad})).ok,false);
 for(const extra of [{url:'https://evil.test'},{module:'schema'},{sources:modules},{sql:'select 1'},{operation:'deploy'}])assert.equal((await f.call(extra)).code,'serverless_native_project_arguments_invalid');assert.equal(f.calls.length,0);
});
test('redirects, auth and other HTTP errors are fixed, redacted and never retried',async()=>{
 for(const [status,code] of [[301,'serverless_redirect_refused'],[302,'serverless_redirect_refused'],[307,'serverless_redirect_refused'],[401,'serverless_access_rejected'],[403,'serverless_access_rejected'],[429,'serverless_request_rejected'],[500,'serverless_request_rejected']]){
  const f=fixture(()=>new Response(token,{status,headers:{location:'https://evil.test/'+token}}));const result=await f.call();assert.deepEqual(result,{ok:false,code,automatic_retry_allowed:false});assert.equal(f.calls.length,1);assert.ok(!JSON.stringify(result).includes(token));
 }
 const f=fixture(()=>{throw Error(token);});assert.equal((await f.call()).code,'serverless_network_unavailable');assert.equal(f.calls.length,1);
});
test('hard eight-second deadline also handles a fetch implementation that ignores abort',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const f=fixture(()=>new Promise(()=>{}));const pending=f.call();assert.equal(f.calls.length,1);t.mock.timers.tick(8001);const result=await pending;assert.equal(result.code,'serverless_native_project_timeout');assert.equal(f.calls[0].init.signal.aborted,true);assert.equal(f.calls.length,1);
});
test('deadline includes the complete streamed response body and cancels stalled reading',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let cancelled=false,started=false;
 const f=fixture(()=>new Response(new ReadableStream({start(controller){started=true;controller.enqueue(new TextEncoder().encode('{"ok":true,"result":'));},cancel(){cancelled=true;}})));
 const pending=f.call();while(!started)await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(8001);assert.equal((await pending).code,'serverless_native_project_timeout');assert.equal(cancelled,true);assert.equal(f.calls[0].init.signal.aborted,true);
});
test('malformed JSON, invalid UTF-8 and bad envelopes are rejected without upstream details',async()=>{
 const bodies=['not JSON',JSON.stringify({ok:false,error:token}),JSON.stringify({ok:true,result:[]}),JSON.stringify({ok:true}),JSON.stringify({ok:true,result:null}),new Uint8Array([0xc3,0x28])];
 for(const body of bodies){const f=fixture(()=>new Response(body));const result=await f.call();assert.equal(result.code,'serverless_response_invalid');assert.ok(!JSON.stringify(result).includes(token));assert.equal(f.calls.length,1);}
});
test('wire body is capped at one MiB while streaming and cancellation never delays rejection',async()=>{
 let cancelled=false;const f=fixture(()=>new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(1048577));},cancel(){cancelled=true;return new Promise(()=>{});}})));
 assert.equal((await f.call()).code,'serverless_response_too_large');assert.equal(cancelled,true);assert.equal(f.calls.length,1);
});
test('stream failures return only a fixed interrupted-response code',async()=>{
 const f=fixture(()=>new Response(new ReadableStream({start(controller){controller.error(Error(token));}})));const result=await f.call();assert.equal(result.code,'serverless_response_interrupted');assert.ok(!JSON.stringify(result).includes(token));
});
test('revision must be a nonnegative safe integer with no empty-state normalization',async()=>{
 for(const revision of [null,undefined,-1,1.2,'1',Number.MAX_SAFE_INTEGER+1,{},[]]){const f=fixture(()=>response(project({revision})));assert.equal((await f.call()).code,'serverless_native_project_revision_invalid');}
});
test('empty, nullable, array, excessive and missing-entry projects cannot be ready',async()=>{
 for(const canonical_modules of [null,undefined,[],{},[modules]]){const f=fixture(()=>response(project({canonical_modules})));assert.equal((await f.call()).code,'serverless_native_project_modules_invalid');}
 const many={...modules,...Object.fromEntries(Array.from({length:128},(_,n)=>['lib/m'+n,'x']))};assert.equal((await fixture(()=>response(project({canonical_modules:many}))).call()).code,'serverless_native_project_modules_invalid');
 for(const canonical_modules of [{'lib/x':'x'},{'endpoints/dotBridge':''},{'endpoints/dotBridge':' \n\t'}])assert.equal((await fixture(()=>response(project({canonical_modules}))).call()).code,'serverless_native_project_entry_missing');
});
test('unsafe and unexpected module namespaces, traversal, extensions and endpoint nesting are rejected',async()=>{
 const invalid=['/lib/a','lib/../a','lib//a','lib/a/','lib/a\\b','lib/a.js','lib/.hidden','lib/a\n','lib/a\u0000','lib/a?x','lib/a#x','lib/%2e%2e/a','handlers/nested/a','endpoints/nested/a','schema.js','schema/a','arbitrary/run','__proto__','constructor','https://evil.test/a'];
 for(const key of invalid){const canonical_modules={...modules,[key]:'source '+token};const f=fixture(()=>response(project({canonical_modules})));const result=await f.call();assert.equal(result.code,'serverless_native_project_module_invalid',JSON.stringify(key));assert.ok(!JSON.stringify(result).includes(token));}
});
test('non-string, oversized individual and oversized aggregate source payloads fail closed',async()=>{
 for(const source of [null,3,{},[]])assert.equal((await fixture(()=>response(project({canonical_modules:{...modules,'lib/bad':source}}))).call()).code,'serverless_native_project_module_invalid');
 assert.equal((await fixture(()=>response(project({canonical_modules:{...modules,'lib/large':'x'.repeat(262145)}}))).call()).code,'serverless_native_project_sources_too_large');
 const large={...modules,'lib/one':'x'.repeat(262144),'lib/two':'x'.repeat(262144),'lib/three':'x'.repeat(262144)};assert.equal((await fixture(()=>response(project({canonical_modules:large}))).call()).code,'serverless_native_project_sources_too_large');
});
test('source limits count UTF-8 bytes rather than JavaScript character count',async()=>{
 const f=fixture(()=>response(project({canonical_modules:{...modules,'lib/utf8':'я'.repeat(131073)}})));assert.equal((await f.call()).code,'serverless_native_project_sources_too_large');
});
test('static assets, error text and other upstream metadata never enter the internal source snapshot',async()=>{
 const f=fixture(()=>response({...project(),static:{secret:token},error:token,logs:[token],url:'https://private.example/'+token}));const result=await f.call();assert.deepEqual(Object.keys(result),['ok','revision','sources']);assert.ok(!JSON.stringify(result).includes(token));
});
