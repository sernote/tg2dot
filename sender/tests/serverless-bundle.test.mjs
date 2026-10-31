import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,cpSync,rmSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import * as generated from '../lib/serverless-runtime-bundle.mjs';
const names=['runtimeSources','initializeSources','enableSources','preflightSources','reservationDiagnosticSources','transportProbeSources','uxInitializeSources','nativeSources','uxNativeSources','uxContextGuardSources'];
const sourceHash=sources=>createHash('sha256').update(JSON.stringify(Object.entries(sources).sort(([a],[b])=>a<b?-1:a>b?1:0))).digest('hex');
test('fresh native installation directly uses current exact map, not historical baselines',()=>{assert.deepEqual(generated.nativeSources,generated.uxContextGuardSources);assert.equal(Object.keys(generated.nativeSources).length,22);assert.equal(generated.uxTopicPatchSources,undefined);});
test('all generated snapshots are independent exact closed source maps and deterministic',()=>{
 const bundles=Object.fromEntries(names.map(name=>[name,generated[name]]));
 for(const [bundle,sources] of Object.entries(bundles)){
  assert.ok(sources,bundle+' must exist');
  assert.equal(Object.keys(sources).length,['nativeSources','uxNativeSources','uxContextGuardSources'].includes(bundle)?22:bundle==='uxInitializeSources'?5:bundle==='transportProbeSources'?2:bundle==='reservationDiagnosticSources'?10:['runtimeSources','preflightSources'].includes(bundle)?9:3);assert.equal(Object.isFrozen(sources),true);
  for(const [name,source] of Object.entries(sources)){
   assert.equal(source,readFileSync(new URL('../serverless/tgcloud/'+name+'.js',import.meta.url),'utf8'));
   for(const match of source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)){
    if(match[1]==='sdk')continue;
    const dependency=new URL(match[1],'file:///'+name+'.js').pathname.slice(1,-3);
    assert.equal(typeof sources[dependency],'string',bundle+': '+name+' requires '+dependency);
   }
  }
 }
 assert.equal(generated.runtimeBundleSha256,createHash('sha256').update(JSON.stringify(bundles)).digest('hex'));
});
test('base initializer table definitions remain shared across current map views',async()=>{
 assert.ok(generated.uxNativeSources);
 const schemas=[];
 for(const sources of [generated.nativeSources,generated.uxNativeSources]){
  const m=new vm.SourceTextModule(sources['lib/schema-init'],{context:vm.createContext({})});await m.link(()=>{throw Error('initializer must be standalone');});await m.evaluate();schemas.push(JSON.parse(JSON.stringify(m.namespace.SCHEMA)));
 }
 assert.deepEqual(schemas[1],schemas[0]);assert.equal(schemas[0].length,4);
});
function buildFixture(t){
 const root=mkdtempSync(join(tmpdir(),'ux-build-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'scripts'));mkdirSync(join(root,'lib'));
 cpSync(new URL('../scripts/build-serverless-bundle.mjs',import.meta.url),join(root,'scripts/build-serverless-bundle.mjs'));
 cpSync(new URL('../serverless',import.meta.url),join(root,'serverless'),{recursive:true});
 return {root,run:()=>spawnSync(process.execPath,[join(root,'scripts/build-serverless-bundle.mjs')],{encoding:'utf8'})};
}
test('build reproduces checked-in bytes without Git, a sibling checkout, or any deployment',t=>{
 const f=buildFixture(t),r=f.run();assert.equal(r.status,0,r.stderr);
 assert.equal(readFileSync(join(f.root,'lib/serverless-runtime-bundle.mjs'),'utf8'),readFileSync(new URL('../lib/serverless-runtime-bundle.mjs',import.meta.url),'utf8'));
});
for(const [name,append] of [
 ['missing dependency',"\nimport {missing} from './unreviewed.js';\n"],
 ['dynamic dependency',"\nconst deferred=()=>import('./ux-contract.js');\n"],
 ['Stop option',"\nconst forbidden={can_stop:true};\n"],
])test('build fails closed before output for '+name,t=>{
 const f=buildFixture(t),path=join(f.root,'serverless/tgcloud/lib/ux-rich.js');writeFileSync(path,readFileSync(path,'utf8')+append);
 const r=f.run();assert.notEqual(r.status,0);assert.equal(existsSync(join(f.root,'lib/serverless-runtime-bundle.mjs')),false);
});
test('current reviewed hash tampering cannot silently expand native authority',t=>{const f=buildFixture(t),path=join(f.root,'serverless/reviewed/current.json');const review=JSON.parse(readFileSync(path,'utf8'));review.source_sha256='0'.repeat(64);writeFileSync(path,JSON.stringify(review));assert.notEqual(f.run().status,0);assert.equal(existsSync(join(f.root,'lib/serverless-runtime-bundle.mjs')),false);});

// Local SDK boundary characterization only: no management adapter, real fetch,
// Telegram call, or activation operation is available to this fixture.
test('reviewed callback filename exports SDK (callback_query, ctx) and rejects copied arguments or disabled UX',async t=>{
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());const calls=[];
 const db={async get(q,p={}){return sql.prepare(q).get(p)??null;},async all(q,p={}){return sql.prepare(q).all(p);},async run(q,p={}){return {rowsAffected:Number(sql.prepare(q).run(p).changes)};}};
 const api={async getMe(){calls.push('getMe');return {id:90001,is_bot:true};}};
 const context=vm.createContext({});const sdk=new vm.SyntheticModule(['db','api','fetch'],function(){this.setExport('db',db);this.setExport('api',api);this.setExport('fetch',()=>{throw Error('no transport allowed');});},{context});
 const cache=new Map([['sdk',sdk]]);
 const load=name=>{if(cache.has(name))return cache.get(name);assert.equal(typeof generated.uxNativeSources[name],'string');const m=new vm.SourceTextModule(generated.uxNativeSources[name],{context,identifier:name});cache.set(name,m);return m;};
 const entry=load('handlers/callback_query');await entry.link((specifier,from)=>load(specifier==='sdk'?'sdk':new URL(specifier,'file:///'+from.identifier+'.js').pathname.slice(1,-3)));await entry.evaluate();
 for(const table of [...cache.get('lib/schema-init').namespace.SCHEMA,...cache.get('lib/ux-schema').namespace.UX_SCHEMA])sql.exec(table.sql);
 sql.exec("INSERT INTO dot_bridge_config VALUES(1,'owner',90001,10001,10001,1)");
 sql.exec("INSERT INTO dot_bridge_ux_config VALUES(1,'owner',90001,10001,10001,0,NULL,0)");
 const handler=entry.namespace.default;assert.equal(typeof handler,'function');assert.equal(handler.length,2);
 const update={update_id:1,callback_query:{id:'callback1',data:'q_'+'a'.repeat(48),from:{id:10001,is_bot:false},message:{message_id:900,date:1792926000,chat:{id:10001,type:'private'},from:{id:90001,is_bot:true}}}};
 assert.equal((await handler(update.callback_query,{update})).code,'unsupported_callback_context');assert.deepEqual(calls,[]);
 sql.exec('UPDATE dot_bridge_ux_config SET enabled=1');
 assert.equal((await handler({...update.callback_query},{update})).code,'unsupported_callback_context');assert.deepEqual(calls,[]);
 assert.equal((await handler(update.callback_query,{update})).code,'question_token_unknown');assert.deepEqual(calls,['getMe']);
 assert.equal(vm.runInContext('[typeof fetch,typeof process,typeof crypto,typeof TextEncoder,typeof setTimeout].join(":")',context),'undefined:undefined:undefined:undefined:undefined');
});

