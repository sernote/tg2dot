import {test} from 'node:test';
import assert from 'node:assert/strict';
import {database} from './helpers/database.mjs';
import {withBridgeOperation} from '../lib/telegram-progress.mjs';

const eventKey='90001:501';
function intercept(db,onRun){
 return {prepare(sql){const stmt=db.prepare(sql);return {bind(...args){const bound=stmt.bind(...args);return {...bound,run:()=>onRun(sql,args,()=>bound.run()),first:()=>bound.first()};}};}};
}
test('acquisition commit then acknowledgement failure cleans only its own never-started operation',async t=>{
 const f=database();t.after(()=>f.sql.close());let entered=0;
 const db=intercept(f.DB,async(sql,args,run)=>{const value=await run();if(sql.startsWith('INSERT OR IGNORE INTO telegram_bridge_operation'))throw Error('lost acquisition acknowledgement');return value;});
 await assert.rejects(withBridgeOperation(db,eventKey,async()=>{entered++;}),/lost acquisition acknowledgement/);
 assert.equal(entered,0);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n,0);
});
test('failed acquisition cleanup cannot clear a different holder',async t=>{
 const f=database();t.after(()=>f.sql.close());let entered=0;
 const db=intercept(f.DB,async(sql,args,run)=>{const value=await run();if(sql.startsWith('INSERT OR IGNORE INTO telegram_bridge_operation')){f.sql.prepare('UPDATE telegram_bridge_operation SET holder=? WHERE event_key=?').run('replacement-holder',eventKey);throw Error('lost acquisition acknowledgement');}return value;});
 await assert.rejects(withBridgeOperation(db,eventKey,async()=>{entered++;}),/lost acquisition acknowledgement/);
 assert.equal(entered,0);
 assert.equal(f.sql.prepare('SELECT holder FROM telegram_bridge_operation WHERE event_key=?').get(eventKey).holder,'replacement-holder');
});
test('expiry never permits reclaiming another operation',async t=>{
 const f=database();t.after(()=>f.sql.close());f.sql.prepare('INSERT INTO telegram_bridge_operation VALUES (?,?,?)').run(eventKey,'older-holder',1);let entered=0;
 assert.equal((await withBridgeOperation(f.DB,eventKey,async()=>{entered++;},()=>1_000_000)).code,'bridge_operation_in_progress');
 assert.equal(entered,0);assert.equal(f.sql.prepare('SELECT holder FROM telegram_bridge_operation').get().holder,'older-holder');
});
test('acquisition and cleanup storage failure never starts operation or clears its fence',async t=>{
 const f=database();t.after(()=>f.sql.close());let entered=0;
 const db=intercept(f.DB,async(sql,args,run)=>{if(sql.startsWith('DELETE FROM telegram_bridge_operation'))throw Error('cleanup unavailable');const value=await run();if(sql.startsWith('INSERT OR IGNORE INTO telegram_bridge_operation'))throw Error('acquisition uncertain');return value;});
 await assert.rejects(withBridgeOperation(db,eventKey,async()=>{entered++;}),/acquisition uncertain/);
 assert.equal(entered,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n,1);
});
test('ignored insert acknowledgement failure preserves an existing foreign operation',async t=>{
 const f=database();t.after(()=>f.sql.close());f.sql.prepare('INSERT INTO telegram_bridge_operation VALUES (?,?,?)').run(eventKey,'foreign-holder',1);let entered=0;
 const db=intercept(f.DB,async(sql,args,run)=>{const value=await run();if(sql.startsWith('INSERT OR IGNORE INTO telegram_bridge_operation'))throw Error('lost ignored-insert acknowledgement');return value;});
 await assert.rejects(withBridgeOperation(db,eventKey,async()=>{entered++;}));
 assert.equal(entered,0);assert.equal(f.sql.prepare('SELECT holder FROM telegram_bridge_operation').get().holder,'foreign-holder');
});
test('a late insert after failed acquisition cleanup remains fenced without starting work',async t=>{
 const f=database();t.after(()=>f.sql.close());let lateInsert,entered=0;
 const db=intercept(f.DB,async(sql,args,run)=>{if(sql.startsWith('INSERT OR IGNORE INTO telegram_bridge_operation')){lateInsert=run;throw Error('acquisition timed out before late commit');}return run();});
 await assert.rejects(withBridgeOperation(db,eventKey,async()=>{entered++;}));
 await lateInsert();
 assert.equal((await withBridgeOperation(f.DB,eventKey,async()=>{entered++;})).code,'bridge_operation_in_progress');
 assert.equal(entered,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n,1);
});
