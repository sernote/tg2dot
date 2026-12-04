import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {SCHEMA,INBOX_SCHEMA,INGRESS_CONTROL_SCHEMA,RELAY_SCHEMA} from '../tgcloud/lib/schema-init.js';
import {UX_SCHEMA} from '../tgcloud/lib/ux-schema.js';
import {readUxConfig} from '../tgcloud/lib/ux-topics.js';
const context={contract:'dot-ux-management-v2',owner_id:'owner',bot_id:9001,chat_id:101,sender_id:101};
export async function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 for(const item of SCHEMA)sql.exec(item.sql);for(const s of [INBOX_SCHEMA,INGRESS_CONTROL_SCHEMA,RELAY_SCHEMA])sql.exec(s);
 sql.exec("INSERT INTO dot_bridge_config VALUES(1,'owner',9001,101,101,1);INSERT INTO dot_bridge_ingress_control(singleton,owner_id,bot_id,chat_id,sender_id,accept_after) VALUES(1,'owner',9001,101,101,1)");
 sql.prepare('INSERT INTO dot_bridge_relay_config VALUES(1,?,?,?,?,?,1)').run('owner',9001,101,101,'a'.repeat(64));
 sql.prepare("INSERT INTO dot_bridge_attempts VALUES('notify:old','notify','owner',?,'ambiguous',1,NULL,NULL,NULL,NULL)").run('b'.repeat(64));
 const writes=[];let bot={id:9001,is_bot:true};
 const db={async get(q,p={}){return sql.prepare(q).get(p)??null;},async all(q,p={}){return sql.prepare(q).all(p);},async run(q,p={}){writes.push(q);return {rowsAffected:Number(sql.prepare(q).run(p).changes)};}};
 assert.ok(existsSync(new URL('../tgcloud/lib/ux-control.js',import.meta.url)),'fixed native UX control must exist');
 const {createUxControl}=await import('../tgcloud/lib/ux-control.js');
 const control=createUxControl({db,api:{async getMe(){return bot;}}});
 return {sql,db,writes,control,context,setBot:b=>{bot=b;},call:(operation,step)=>control({operation,...(step===undefined?{}:{step})},context)};
}
test('fixed read-only control verifies all bindings/getMe and exact baseline before known one-write steps',async t=>{
 const f=await fixture(t);const before=f.sql.prepare('SELECT * FROM dot_bridge_attempts').all();
 const status=await f.call('status');assert.equal(status.ok,true);assert.equal(status.prepared,false);assert.deepEqual(f.writes,[]);
 for(let step=0;step<UX_SCHEMA.length+1;step++){const n=f.writes.length;assert.equal((await f.call('prepare_step',step)).ok,true);assert.equal(f.writes.length,n+1);}
 assert.equal((await f.call('status')).prepared,true);assert.equal((await f.call('status')).enabled,false);assert.equal((await f.call('status')).topic_activation_at,null);
 assert.deepEqual(f.sql.prepare('SELECT * FROM dot_bridge_attempts').all(),before);
 assert.equal((await f.call('activate_rich_only')).enabled,true);assert.deepEqual(f.sql.prepare('SELECT * FROM dot_bridge_attempts').all(),before);
});
test('fixed control rejects schema drift, wrong owner/chat/bot, selectors and topics before write',async t=>{
 for(const bad of [{...context,owner_id:'other'},{...context,chat_id:202,sender_id:202},{...context,bot_id:2}]){const f=await fixture(t);assert.equal((await f.control({operation:'prepare_step',step:0},bad)).ok,false);assert.equal(f.writes.length,0);}
 for(const input of [{operation:'prepare_step',step:-1},{operation:'prepare_step',step:UX_SCHEMA.length+1},{operation:'activate',enabled:1},{operation:'status',sql:'SELECT 1'}]){const f=await fixture(t);assert.equal((await f.control(input,context)).ok,false);assert.equal(f.writes.length,0);}
 const f=await fixture(t);f.setBot({id:2,is_bot:true});assert.equal((await f.call('prepare_step',0)).code,'bot_identity_changed');assert.equal(f.writes.length,0);
 const g=await fixture(t);g.sql.exec("CREATE TRIGGER bad AFTER UPDATE ON dot_bridge_attempts BEGIN SELECT 1; END");assert.equal((await g.call('prepare_step',0)).code,'existing_schema_mismatch');assert.equal(g.writes.length,0);
 const h=await fixture(t);for(const s of UX_SCHEMA)h.sql.exec(s.sql);h.sql.exec("INSERT INTO dot_bridge_ux_config VALUES(1,'owner',9001,101,101,0,123)");assert.equal((await h.call('activate_rich_only')).code,'general_only_required');assert.equal(h.writes.length,0);
});
test('empty exactly compatible config during additive preparation leaves legacy path available',async t=>{
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec(UX_SCHEMA[0].sql);
 const db={async get(q,p={}){return sql.prepare(q).get(p)??null;}};
 assert.equal(await readUxConfig(db,{owner_id:'owner',bot_id:9001,chat_id:101,sender_id:101},{includeDisabled:true}),null);
});
test('delivery rollback readonly inspection proves full binding and rich flags while relay is disabled',async t=>{
 const f=await fixture(t);for(let step=0;step<UX_SCHEMA.length+1;step++)await f.call('prepare_step',step);await f.call('activate_rich_only');f.sql.exec('UPDATE dot_bridge_relay_config SET enabled=0');const writes=f.writes.length;
 const {createUxControl}=await import('../tgcloud/lib/ux-control.js');const read=createUxControl({db:f.db,api:{async getMe(){return {id:9001,is_bot:true};}},readOnlyRelayDisabled:true});
 const state=await read({operation:'status'},context);assert.equal(state.ok,true);assert.equal(state.relay_enabled,false);assert.equal(state.chat_id,101);assert.equal(state.sender_id,101);assert.equal(state.enabled,true);assert.equal(f.writes.length,writes);
 assert.equal((await f.call('status')).ok,false);assert.equal((await read({operation:'activate'},context)).ok,false);assert.equal(f.writes.length,writes);
});
