import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createInitializer, createSetEnabled } from '../tgcloud/lib/schema-init.js';
const binding={owner_id:'owner-a',bot_id:90001,chat_id:10001,sender_id:10001};
const ctx={contract:'dot-bridge-management-v1',owner_id:'owner-a',bot_id:90001};
function fixture(t,options={}){
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());const calls=[];
  const db={async get(q,p={}){return sql.prepare(q).get(p)??null;},async all(q,p={}){return sql.prepare(q).all(p);},async run(q,p={}){const r=sql.prepare(q).run(p);return {rowsAffected:Number(r.changes),lastInsertRowid:Number(r.lastInsertRowid),rows:[]};}};
  const api={async getMe(){calls.push('getMe');if(options.identityError)throw Error('secret');return options.identity??{id:90001,is_bot:true};}};
  return {sql,calls,initialize:createInitializer({db,api}),setEnabled:createSetEnabled({db,api})};
}
const count=f=>f.sql.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name LIKE 'dot_bridge_%'").get().n;
test('initializer creates exactly four approved tables and immutable disabled binding',async t=>{
  const f=fixture(t),r=await f.initialize(binding,ctx);assert.equal(r.ok,true);assert.equal(r.enabled,false);assert.equal(count(f),4);
  assert.deepEqual({...f.sql.prepare('SELECT * FROM dot_bridge_config').get()},{singleton:1,...binding,enabled:0});
  assert.equal((await f.initialize(binding,ctx)).already_initialized,true);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_config').get().n,1);
});
test('initializer validates identity before first write and rejects MiniApp contexts and selectors',async t=>{
  for(const options of [{identity:{id:2,is_bot:true}},{identity:{id:90001,is_bot:false}},{identityError:true}]){
    const f=fixture(t,options);assert.equal((await f.initialize(binding,ctx)).ok,false);assert.equal(count(f),0);
  }
  const f=fixture(t);
  for(const [input,context] of [[{...binding,chat_id:42},ctx],[{...binding,enabled:1},ctx],[{...binding,sql:'DROP TABLE'},ctx],[binding,{...ctx,initData:{}}],[binding,{...ctx,owner_id:'other'}],[binding,{}]])assert.equal((await f.initialize(input,context)).ok,false);
  assert.equal(count(f),0);assert.equal(f.calls.length,0);
});
test('existing different owner binding is never overwritten or re-enabled',async t=>{
  const f=fixture(t);await f.initialize(binding,ctx);
  assert.equal((await f.initialize({...binding,owner_id:'other'},{...ctx,owner_id:'other'})).code,'existing_binding_mismatch');
  assert.equal(f.sql.prepare('SELECT owner_id FROM dot_bridge_config').get().owner_id,'owner-a');
  assert.equal(f.sql.prepare('SELECT enabled FROM dot_bridge_config').get().enabled,0);
});
test('schema mismatch is refused before adding other tables',async t=>{
  const f=fixture(t);f.sql.exec('CREATE TABLE dot_bridge_attempts(attempt_key TEXT PRIMARY KEY)');
  assert.equal((await f.initialize(binding,ctx)).code,'existing_schema_mismatch');
  assert.equal(count(f),1);assert.equal(f.calls.length,0);
});
test('set enabled accepts only fixed boolean marker, checks binding and leaves attempts intact',async t=>{
  const f=fixture(t);await f.initialize(binding,ctx);
  assert.equal((await f.setEnabled({enabled:1},ctx)).enabled,true);
  f.sql.prepare('INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at) VALUES(?,?,?,?,?,?)').run('notify:old','notify','owner-a','a'.repeat(64),'ambiguous',1);
  assert.equal((await f.setEnabled({enabled:0},ctx)).enabled,false);
  assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_attempts').get().state,'ambiguous');
  for(const input of [{enabled:2},{enabled:true},{enabled:1,owner_id:'other'},{sql:'anything'}])assert.equal((await f.setEnabled(input,ctx)).ok,false);
  assert.equal((await f.setEnabled({enabled:1},{...ctx,owner_id:'other'})).ok,false);
  assert.equal(f.sql.prepare('SELECT enabled FROM dot_bridge_config').get().enabled,0);
});
test('disable remains possible without contacting Telegram and repeated initialize does not toggle enabled',async t=>{
  const f=fixture(t);await f.initialize(binding,ctx);await f.setEnabled({enabled:1},ctx);
  assert.equal((await f.initialize(binding,ctx)).enabled,true);
  const count=f.calls.length;assert.equal((await f.setEnabled({enabled:0},ctx)).enabled,false);assert.equal(f.calls.length,count);
});
