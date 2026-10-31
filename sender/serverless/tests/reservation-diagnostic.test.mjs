import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {SCHEMA} from '../tgcloud/lib/schema-init.js';
import {UX_SCHEMA} from '../tgcloud/lib/ux-schema.js';
const ROOT=new URL('../tgcloud/',import.meta.url);
const KEY='notify:serverless_reservation_diagnostic_20261023';
const CONTEXT={contract:'dot-bridge-management-v1',owner_id:'owner-a',bot_id:90001};
const INSERT="INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES (:p0,:p1,:p2,:p3,'sending',:p4,:p5)";
const UX_INSERT="INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) SELECT :p0,:p1,:p2,:p3,'sending',:p4,:p5 WHERE NOT EXISTS (SELECT 1 FROM dot_bridge_ux_attempts WHERE attempt_key=:p6)";
const UPDATE='UPDATE dot_bridge_attempts SET state=:p0,telegram_message_id=:p1,result_code=:p2,telegram_http_status=:p3,rejection_reason=:p4 WHERE attempt_key=:p5';
function fixture(t,options={}){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());for(const table of SCHEMA)sql.exec(table.sql);sql.prepare('INSERT INTO dot_bridge_config VALUES(1,?,?,?,?,1)').run('owner-a',90001,10001,10001);
 if(options.ux){for(const table of UX_SCHEMA)sql.exec(table.sql);sql.exec("INSERT INTO dot_bridge_ux_config VALUES(1,'owner-a',90001,10001,10001,0,NULL,0)");}
 const untouched=()=>JSON.stringify(Object.fromEntries(SCHEMA.filter(x=>x.name!=='dot_bridge_attempts').map(x=>[x.name,sql.prepare('SELECT * FROM '+x.name).all()]))),before=untouched();
 const writes=[],apiCalls=[];
 const db={async get(q,p={}){return sql.prepare(q).get(p)??null;},async run(q,p){assert.ok(q===INSERT||q===UX_INSERT||q===UPDATE);writes.push({q,p});assert.equal(q!==UPDATE?p[':p0']:p[':p5'],KEY);if(q===INSERT&&options.failInsert)throw Error(options.message??'SQLITE_CONSTRAINT secret');if(q===UPDATE&&options.failUpdate)throw Error('database is locked secret');const r=sql.prepare(q).run(p);return {rowsAffected:Number(r.changes),lastInsertRowid:Number(r.lastInsertRowid),rows:[]};}};
 class BotApiError extends Error{}
 const api=new Proxy({}, {get(_target,key){assert.equal(key,'getMe','real outbound API must never even be selected');return async()=>{apiCalls.push(key);return {id:90001,is_bot:true};};}});
 const context=vm.createContext(options.deferCrypto?{}:{crypto:webcrypto});const sdk=new vm.SyntheticModule(['db','api','BotApiError'],function(){this.setExport('db',db);this.setExport('api',api);this.setExport('BotApiError',BotApiError);},{context,identifier:'sdk'}),cache=new Map([['sdk',sdk]]);
 const load=async name=>{if(cache.has(name))return cache.get(name);const m=new vm.SourceTextModule(readFileSync(new URL(name+'.js',ROOT),'utf8'),{context,identifier:name});cache.set(name,m);return m;};
 const evaluate=async()=>{const m=await load('endpoints/dotReservationDiagnostic');if(m.status==='unlinked')await m.link((s,from)=>{assert.ok(['sdk','./ux-contract.js','./ux-rich.js','./ux-questions.js','./ux-topics.js','./ux-schema.js','./ux-status.js','./schema-init.js'].includes(s)||s==='../lib/dotBridge.js'||s==='./dotBridge.js');return load(s==='sdk'?'sdk':new URL(s,'file:///'+from.identifier+'.js').pathname.slice(1,-3));});if(m.status!=='evaluated')await m.evaluate();return m.namespace.default;};
 const call=async(input={},ctx=CONTEXT)=>(await evaluate())(input,ctx);
 return {sql,writes,apiCalls,call,evaluate,context,unchanged:()=>assert.equal(untouched(),before)};
}
test('diagnostic shares production entry lifecycle and reports module/request globals without exposing send',async t=>{
 const f=fixture(t,{deferCrypto:true});await f.evaluate();assert.equal(vm.runInContext('typeof crypto',f.context),'undefined');f.context.crypto=webcrypto;
 const r=await f.call();assert.equal(r.ok,true);assert.deepEqual(JSON.parse(JSON.stringify(r.lifecycle)),{module_crypto:false,module_subtle:false,request_crypto:true,request_subtle:true});assert.equal(r.send_blocked,true);assert.equal(r.no_message_sent,true);
 const writes=f.writes.length,apis=f.apiCalls.length,again=await f.call();assert.equal(again.ok,true);assert.equal(again.phase,'already_recorded');assert.deepEqual(JSON.parse(JSON.stringify(again.lifecycle)),JSON.parse(JSON.stringify(r.lifecycle)));assert.equal(f.writes.length,writes);assert.equal(f.apiCalls.length,apis);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,1);f.unchanged();
});
test('diagnostic persists exactly one synthetic reservation and blocks send locally before real API access',async t=>{
 const f=fixture(t),r=await f.call();assert.equal(r.ok,true);assert.equal(r.phase,'diagnostic_complete');assert.equal(r.send_blocked,true);assert.equal(r.no_message_sent,true);assert.equal(r.attempt_found,true);assert.equal(r.state,'ambiguous');assert.equal(r.error_name,null);assert.equal(r.error_category,null);
 assert.deepEqual(f.apiCalls,['getMe']);assert.equal(f.writes.length,2);assert.equal(f.writes[0].q,INSERT);assert.equal(f.writes[1].q,UPDATE);f.unchanged();
 const rows=f.sql.prepare('SELECT * FROM dot_bridge_attempts').all();assert.equal(rows.length,1);assert.equal(rows[0].attempt_key,KEY);assert.equal(rows[0].telegram_message_id,null);assert.equal(rows[0].result_code,'telegram_network_uncertain');
 for(const hidden of ['owner-a','90001','10001','abc','secret'])assert.ok(!JSON.stringify(r).includes(hidden));
});
test('repeated diagnostic replays the same locked attempt without writes, networking or local send call',async t=>{
 const f=fixture(t);await f.call();const writes=f.writes.length,apis=f.apiCalls.length,r=await f.call();assert.equal(r.ok,true);assert.equal(r.phase,'already_recorded');assert.equal(r.send_blocked,false);assert.equal(r.state,'ambiguous');assert.equal(f.writes.length,writes);assert.equal(f.apiCalls.length,apis);f.unchanged();
});
test('reservation failure reports bounded phase and category with no send attempt',async t=>{
 const f=fixture(t,{failInsert:true}),r=await f.call();assert.equal(r.ok,false);assert.equal(r.phase,'reservation_insert');assert.equal(r.error_name,'Error');assert.equal(r.error_category,'constraint_violation');assert.equal(r.attempt_found,false);assert.equal(r.send_blocked,false);assert.equal(r.no_message_sent,true);assert.ok(!JSON.stringify(r).includes('secret'));f.unchanged();
});
test('persistence failure leaves synthetic reservation locked and reports exact phase without resend',async t=>{
 const f=fixture(t,{failUpdate:true}),r=await f.call();assert.equal(r.ok,false);assert.equal(r.phase,'result_persist');assert.equal(r.error_category,'database_busy');assert.equal(r.state,'sending');assert.equal(r.send_blocked,true);const writes=f.writes.length,apis=f.apiCalls.length;const again=await f.call();assert.equal(again.ok,false);assert.equal(again.state,'sending');assert.equal(f.writes.length,writes);assert.equal(f.apiCalls.length,apis);f.unchanged();
});
test('arbitrary args/context cannot choose a diagnostic key, destination or operation',async t=>{
 const f=fixture(t);for(const [input,ctx] of [[{text:'x'},CONTEXT],[{notification_key:'other'},CONTEXT],[{}, {owner_id:'other'}],[{}, {initData:{}}],[{},{}],[{},{...CONTEXT,extra:true}],[{},{...CONTEXT,initData:{user:{id:10001}}}]]){const r=await f.call(input,ctx);assert.equal(r.ok,false);assert.equal(r.phase,'unexpected_path');}
 assert.equal(f.apiCalls.length,0);assert.equal(f.writes.length,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);f.unchanged();
});


test('foreign authenticated management principal cannot mutate the existing native binding',async t=>{
 const f=fixture(t);
 for(const ctx of [{...CONTEXT,owner_id:'other-owner'},{...CONTEXT,bot_id:90002},{...CONTEXT,contract:'other-contract'}]){
  const result=await f.call({},ctx);assert.equal(result.ok,false);assert.equal(result.send_blocked,false);assert.equal(result.no_message_sent,true);
 }
 assert.equal(f.writes.length,0);assert.equal(f.apiCalls.length,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);f.unchanged();
});

test('fixed diagnostic accepts exact UX-present fenced reservation without exposing real sends',async t=>{
 const f=fixture(t,{ux:true}),r=await f.call();assert.equal(r.ok,true);assert.equal(r.send_blocked,true);assert.equal(f.writes[0].q,UX_INSERT);assert.equal(f.writes[0].p[':p6'],KEY);assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n,0);f.unchanged();
});
for(const enabled of [0,1])test(`diagnostic cutoff check cannot reserve a fresh unrouteable notification enabled=${enabled}`,async t=>{
 const f=fixture(t,{ux:true});f.sql.prepare('UPDATE dot_bridge_ux_config SET enabled=?,topic_activation_at=1').run(enabled);
 const r=await f.call();assert.equal(r.ok,false);assert.equal(r.error_name,null);assert.notEqual(r.phase,'unexpected_path');assert.equal(r.send_blocked,false);assert.equal(r.attempt_found,false);assert.equal(f.writes.length,0);assert.deepEqual(f.apiCalls,[]);f.unchanged();
});
