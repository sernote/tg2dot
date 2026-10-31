import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {SCHEMA} from '../tgcloud/lib/schema-init.js';
import {UX_SCHEMA} from '../tgcloud/lib/ux-schema.js';
const root=new URL('../tgcloud/',import.meta.url);
const ZERO_ROW="INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) SELECT :p0,:p1,:p2,:p3,'sending',:p4,:p5 WHERE 0";
function fixture(t,options={}){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());for(const {sql:ddl} of SCHEMA)sql.exec(ddl);
 if(options.ux){for(const table of UX_SCHEMA)sql.exec(table.sql);sql.exec("INSERT INTO dot_bridge_ux_config VALUES(1,'owner-a',90001,10001,10001,0,NULL,0)");}
 sql.prepare('INSERT INTO dot_bridge_config VALUES(1,?,?,?,?,1)').run('owner-a',90001,10001,10001);
 const tables=SCHEMA.map(x=>x.name),snapshot=()=>JSON.stringify(Object.fromEntries(tables.map(name=>[name,sql.prepare('SELECT * FROM '+name).all()])));
 const before=snapshot(),queries=[],apis=[];let writeCalls=0,configReads=0;
 const db={
  async get(q,p={}){
   queries.push({q,p});
   if(options.failConfig&&q.startsWith('SELECT owner_id'))throw new RangeError('secret config diagnostic');
   if(options.failNull&&q==='SELECT :p0 IS NULL AS n')throw new TypeError('secret NULL binding unsupported');
   if(options.failAttempt&&q.startsWith('SELECT * FROM dot_bridge_attempts'))throw new TypeError('secret attempt diagnostic');
   if(q==='SELECT * FROM dot_bridge_config WHERE singleton=1' && ++configReads===2 && options.failReread)throw Error('secret reread diagnostic');
   if(q.startsWith('EXPLAIN ')){
    assert.equal(p[':p5'],null);
    if(options.failExplain)throw new Error(options.explainMessage??'EXPLAIN is not supported secret');
    if(options.emptyExplain)return null;
   }
   return sql.prepare(q).get(p)??null;
  },
  async run(q,p){writeCalls++;queries.push({q,p});assert.equal(q,ZERO_ROW);assert.equal(p[':p5'],null);if(options.failZero)throw Error(options.zeroMessage??'Parameter binding failed secret');if(options.badZero)return {rowsAffected:1};const result=sql.prepare(q).run(p);return {rowsAffected:Number(result.changes),lastInsertRowid:Number(result.lastInsertRowid),rows:[]};},
 };
 class BotApiError extends Error{}
 const api=new Proxy({}, {get(_target,key){
  if(key!=='getMe')throw Error('No outbound API method may even be selected');
  return async()=>{apis.push('getMe');if(options.failIdentity)throw new BotApiError('secret bot diagnostic');return {id:90001,is_bot:true};};
 }});
 const crypto={subtle:{async digest(...args){if(options.failDigest)throw new ReferenceError('secret digest diagnostic');return webcrypto.subtle.digest(...args);}},getRandomValues:x=>webcrypto.getRandomValues(x)};
 const context=vm.createContext({crypto});
 const sdk=new vm.SyntheticModule(['db','api','BotApiError'],function(){this.setExport('db',db);this.setExport('api',api);this.setExport('BotApiError',BotApiError);},{context,identifier:'sdk'}),cache=new Map([['sdk',sdk]]);
 const load=async name=>{
  if(cache.has(name))return cache.get(name);
  const m=new vm.SourceTextModule(readFileSync(new URL(name+'.js',root),'utf8'),{context,identifier:name});cache.set(name,m);
  return m;
 };
 const call=async(input={})=>{const m=await load('endpoints/dotReadOnlyPreflight');if(m.status==='unlinked')await m.link((s,from)=>{assert.ok(['sdk','./ux-contract.js','./ux-rich.js','./ux-questions.js','./ux-topics.js','./ux-schema.js','./ux-status.js','./schema-init.js'].includes(s)||s==='../lib/dotBridge.js');return load(s==='sdk'?'sdk':new URL(s,'file:///'+from.identifier+'.js').pathname.slice(1,-3));});if(m.status!=='evaluated')await m.evaluate();return m.namespace.default(input,{});};
 return {sql,apis,queries,call,unchanged:()=>assert.equal(snapshot(),before),writes:()=>writeCalls};
}
test('fixed preflight executes real runtime through EXPLAIN and exact zero-row run without send or changed rows',async t=>{
 const f=fixture(t),result=await f.call();
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{preflight_version:1,passed:true,phase:'reservation_verified',error_name:null,error_category:null,explain_category:null});
 assert.deepEqual(f.apis,['getMe']);assert.equal(f.writes(),1);f.unchanged();
 assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
 assert.equal(f.queries.filter(x=>x.q.startsWith('EXPLAIN INSERT')).length,1);
 assert.ok(f.queries.every(x=>x.q.startsWith('SELECT ')||x.q.startsWith('EXPLAIN INSERT')||x.q===ZERO_ROW));
 assert.deepEqual(Object.keys(result).sort(),['error_category','error_name','explain_category','passed','phase','preflight_version']);
});
for(const [option,phase,error_name] of [['failConfig','config_read','RangeError'],['failDigest','digest','ReferenceError'],['failAttempt','attempt_read','TypeError'],['failIdentity','bot_identity','Error'],['failReread','config_reread','Error'],['failNull','null_binding','TypeError']])test(`preflight reports only fixed phase and error name for ${phase}`,async t=>{
 const f=fixture(t,{[option]:true}),result=await f.call();
 assert.equal(result.passed,false);assert.equal(result.phase,phase);assert.equal(result.error_name,error_name);
 assert.ok(!JSON.stringify(result).includes('secret'));assert.equal(f.writes(),0);f.unchanged();
});
test('preflight rejects supplied arguments before reading or sending',async t=>{
 const f=fixture(t),r=await f.call({operation:'notify',text:'do not send'});
 assert.equal(r.passed,false);assert.equal(r.phase,'unexpected_path');assert.equal(f.queries.length,0);assert.equal(f.apis.length,0);f.unchanged();
});


test('unsupported EXPLAIN is classified and does not prevent exact zero-row SDK check',async t=>{
 const f=fixture(t,{failExplain:true}),r=await f.call();
 assert.equal(r.passed,true);assert.equal(r.phase,'reservation_verified');assert.equal(r.error_name,null);assert.equal(r.error_category,null);assert.equal(r.explain_category,'explain_unsupported');
 assert.equal(f.writes(),1);f.unchanged();assert.ok(!JSON.stringify(r).includes('secret'));
});
for(const [message,category] of [['Parameter binding failed secret','parameter_binding'],['no such table: secret','missing_table'],['table secret has no column named hidden','missing_column'],['near SELECT: syntax error secret','sql_syntax'],['SQLITE_CONSTRAINT secret','constraint_violation'],['database is locked secret','database_busy'],['not authorized secret','permission_denied'],['unknown private failure secret','unclassified_error']])test('zero-row run returns only fixed category '+category,async t=>{
 const f=fixture(t,{failExplain:true,failZero:true,zeroMessage:message}),r=await f.call();
 assert.equal(r.passed,false);assert.equal(r.phase,'zero_row_run');assert.equal(r.error_name,'Error');assert.equal(r.error_category,category);assert.equal(r.explain_category,'explain_unsupported');assert.equal(f.writes(),1);f.unchanged();assert.ok(!JSON.stringify(r).includes('secret'));
});
test('nonzero or malformed zero-row acknowledgement never passes',async t=>{
 const f=fixture(t,{badZero:true}),r=await f.call();assert.equal(r.passed,false);assert.equal(r.phase,'zero_row_run');assert.equal(r.error_category,'unexpected_result');f.unchanged();
});
test('missing EXPLAIN row is separately classified while zero-row check still executes',async t=>{
 const f=fixture(t,{emptyExplain:true}),r=await f.call();assert.equal(r.passed,true);assert.equal(r.explain_category,'unexpected_result');assert.equal(f.writes(),1);f.unchanged();
});

test('fixed zero-row preflight checks exact UX-present fenced reservation without mutating rows',async t=>{
 const f=fixture(t,{ux:true}),r=await f.call();assert.equal(r.passed,true);assert.equal(f.writes(),1);const explain=f.queries.find(q=>q.q.startsWith('EXPLAIN INSERT'));assert.ok(explain.q.endsWith('WHERE NOT EXISTS (SELECT 1 FROM dot_bridge_ux_attempts WHERE attempt_key=:p6)'));assert.equal(explain.p[':p6'],'notify:fixed_read_only_preflight_never_send');assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n,0);f.unchanged();
});
for(const enabled of [0,1])test(`preflight cutoff check fails closed before any zero-row/API work enabled=${enabled}`,async t=>{
 const f=fixture(t,{ux:true});f.sql.prepare('UPDATE dot_bridge_ux_config SET enabled=?,topic_activation_at=1').run(enabled);
 const r=await f.call();assert.equal(r.passed,false);assert.equal(r.error_name,null);assert.notEqual(r.phase,'unexpected_path');assert.equal(f.writes(),0);assert.deepEqual(f.apis,[]);f.unchanged();
});
