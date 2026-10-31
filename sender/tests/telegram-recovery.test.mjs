import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {database} from './helpers/database.mjs';
import {handleRecoveryWake} from '../lib/telegram-recovery.mjs';

const key='73'.repeat(32),url='https://sender.example.invalid/api/telegram-recovery';
const sign=(body,k=key)=>createHmac('sha256',Buffer.from(k,'hex')).update('telegram-recovery-wake-v1.POST.'+url+'.'+body).digest('hex');
const delivered={ok:true,delivery:{ok:true,attempted_count:3,accepted_count:3,rejected_count:0,failed_count:0,blocked_count:0,bootstrap_pending:false}};
function fixture(t){
 const f=database();t.after(()=>f.sql.close());f.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run('owner');
 let clock=1800000000000,counter=0,calls=0;
 const env={DB:f.DB,TELEGRAM_RECOVERY_ENABLED:'true',TELEGRAM_RECOVERY_HMAC_KEY:key,TGCLOUD_MANAGEMENT_TOKEN:'fixture-only'};
 const request=(extra={},headers={})=>{const body=JSON.stringify({v:1,wake_id:(++counter).toString(16).padStart(64,'0'),issued_at:Math.floor(clock/1000),...extra});return new Request(url,{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Recovery-Signature':sign(body),...headers},body});};
 const wake=(r=request(),deps={})=>handleRecoveryWake(r,env,{now:()=>clock,drain:async c=>{calls++;assert.equal(c.userId,'owner');assert.ok(c.signal instanceof AbortSignal);assert.equal(c.deadline,clock+50000);return delivered;},...deps});
 return {...f,env,request,wake,tick:n=>{clock+=n;},now:()=>clock,calls:()=>calls};
}
test('disabled and service bearer/spoofed owner alone cannot authorize',async t=>{
 const f=fixture(t);f.env.TELEGRAM_RECOVERY_ENABLED='false';assert.equal((await f.wake()).status,404);f.env.TELEGRAM_RECOVERY_ENABLED='true';
 assert.equal((await f.wake(f.request({}, {'X-Telegram-Recovery-Signature':'','OAI-Sites-Authorization':'Bearer fake','oai-authenticated-user-id':'owner'}))).status,401);assert.equal(f.calls(),0);
});
test('authenticated bounded wake persists admission before drain and signs acknowledgement',async t=>{
 const f=fixture(t),req=f.request();const wakeId=(await req.clone().json()).wake_id;
 const response=await f.wake(req,{drain:async c=>{assert.equal(f.sql.prepare("SELECT state FROM telegram_recovery_wake WHERE wake_id=?").get(wakeId).state,'active');assert.equal(c.userId,'owner');return delivered;}});
 assert.equal(response.status,200);const raw=await response.text(),ack=JSON.parse(raw);assert.equal(ack.wake_id,wakeId);assert.equal(ack.drains,3);assert.equal(ack.accepted_count,9);
 assert.equal(response.headers.get('X-Telegram-Recovery-Ack'),createHmac('sha256',Buffer.from(key,'hex')).update('telegram-recovery-ack-v1.POST.'+url+'.'+raw).digest('hex'));
 assert.equal(f.sql.prepare('SELECT state FROM telegram_recovery_wake').get().state,'finished');
});
test('nonce replay and concurrent minute wakes admit at most one; next minute recovers',async t=>{
 const f=fixture(t),req=f.request(),copy=req.clone();const responses=await Promise.all([f.wake(req),f.wake(copy),f.wake()]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409,409]);assert.equal(f.calls(),3);
 f.tick(60000);assert.equal((await f.wake()).status,200);assert.equal(f.calls(),6);
});
test('strict envelope, freshness, target and current key fail before admission',async t=>{
 const f=fixture(t);
 for(const extra of [{v:2},{wake_id:'a'},{issued_at:f.now()/1000-91},{issued_at:f.now()/1000+91},{operation:'drain'}])assert.equal((await f.wake(f.request(extra))).status,401);
 f.env.TELEGRAM_RECOVERY_HMAC_KEY='74'.repeat(32);assert.equal((await f.wake()).status,401);f.env.TELEGRAM_RECOVERY_HMAC_KEY=key;
 const original=f.request();assert.equal((await f.wake(new Request(url+'?operation=drain',original))).status,404);
 assert.equal((await f.wake(new Request(url,{method:'POST',body:'x'.repeat(513),headers:{'X-Telegram-Recovery-Signature':'0'.repeat(64)}}))).status,413);assert.equal(f.calls(),0);
});
test('no progress, bootstrap and uncertain malformed outcomes are bounded',async t=>{
 const f=fixture(t);let calls=0;
 let r=await f.wake(undefined,{drain:async()=>{calls++;return {ok:true,delivery:{...delivered.delivery,attempted_count:0,accepted_count:0}};}});assert.equal(r.status,200);assert.equal(calls,1);
 f.tick(60000);calls=0;r=await f.wake(undefined,{drain:async()=>{calls++;return {ok:true,delivery:{...delivered.delivery,attempted_count:0,accepted_count:0,bootstrap_pending:true}};}});assert.equal(r.status,200);assert.equal(calls,3);
 f.tick(60000);r=await f.wake(undefined,{drain:async()=>({ok:true,delivery:{...delivered.delivery,accepted_count:99}})});assert.equal(r.status,503);assert.equal(f.sql.prepare('SELECT state FROM telegram_recovery_wake ORDER BY minute_slot DESC').get().state,'uncertain');
});
test('uncertain outcomes retain lease until expiry',async t=>{
 const f=fixture(t);assert.equal((await f.wake(undefined,{drain:async()=>{throw Error('unknown upstream');}})).status,503);
 f.tick(60000);assert.equal((await f.wake()).status,409);f.tick(60000);assert.equal((await f.wake()).status,200);
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM telegram_recovery_wake WHERE state='uncertain'").get().n,1);
});
test('whole deadline bounds stuck body, DB and drain; abort fences later mutations',async t=>{
 for(const phase of ['body','db','drain'])await t.test(phase,async t=>{
  const f=fixture(t);let timeout,aborted=false;
  const deps={setTimer:fn=>{timeout=fn;return 1;},clearTimer:()=>{},drain:async({signal})=>{signal.addEventListener('abort',()=>{aborted=true;});return new Promise(()=>{});}};
  if(phase==='db')f.env.DB={prepare:()=>({bind(){return this;},first:()=>new Promise(()=>{})})};
  const req=phase==='body'?new Request(url,{method:'POST',duplex:'half',headers:{'X-Telegram-Recovery-Signature':'0'.repeat(64)},body:new ReadableStream({start(){}})}):f.request();
  const pending=f.wake(req,deps);for(let i=0;i<30;i++)await new Promise(r=>setImmediate(r));timeout();const response=await pending;assert.equal(response.status,503);if(phase==='drain')assert.equal(aborted,true);
 });
});

test('status-only accepted receipts count progress without a new POST attempt',async t=>{
 const f=fixture(t);let calls=0;
 const response=await f.wake(undefined,{drain:async()=>{calls++;return {ok:true,delivery:{...delivered.delivery,attempted_count:0}};}});
 assert.equal(response.status,200);assert.equal((await response.json()).accepted_count,9);assert.equal(calls,3);
});
test('same secret cannot authorize another fixed installation or method',async t=>{
 const f=fixture(t),request=f.request(),raw=await request.clone().text();
 for(const domain of ['telegram-recovery-wake-v1.POST.https://other.example/api/telegram-recovery.','telegram-recovery-wake-v1.GET.'+url+'.']){
  const signature=createHmac('sha256',Buffer.from(key,'hex')).update(domain+raw).digest('hex');
  assert.equal((await f.wake(new Request(url,{method:'POST',headers:{'X-Telegram-Recovery-Signature':signature},body:raw}))).status,401);
 }
 assert.equal(f.calls(),0);
});
test('owner changes and journal schema drift fail closed',async t=>{
 const f=fixture(t);let calls=0;
 const response=await f.wake(undefined,{drain:async()=>{calls++;f.sql.prepare('UPDATE probe_owner SET user_id=?').run('other');return delivered;}});
 assert.equal(response.status,503);assert.equal(calls,1);
 f.tick(120000);f.sql.exec('ALTER TABLE telegram_recovery_wake ADD COLUMN extra TEXT');assert.equal((await f.wake()).status,503);assert.equal(f.calls(),0);
});
test('minute slots admit cadence jitter without rolling-window starvation; rollback denied',async t=>{
 const f=fixture(t);f.tick(59000);assert.equal((await f.wake()).status,200);f.tick(1000);assert.equal((await f.wake()).status,200);f.tick(-1000);assert.equal((await f.wake()).status,409);
});
test('an admission commit with lost DB acknowledgement never starts a drain',async t=>{
 const f=fixture(t),real=f.DB;
 f.env.DB={prepare(query){const statement=real.prepare(query);const wrap=s=>({bind(...args){return wrap(s.bind(...args));},first:()=>s.first(),async run(){const result=await s.run();if(query.startsWith('INSERT OR IGNORE INTO telegram_recovery_wake'))throw Error('commit acknowledgement lost');return result;}});return wrap(statement);}};
 assert.equal((await f.wake()).status,503);assert.equal(f.calls(),0);assert.equal(f.sql.prepare('SELECT state FROM telegram_recovery_wake').get().state,'active');
 f.env.DB=real;f.tick(60000);assert.equal((await f.wake()).status,409);f.tick(60000);assert.equal((await f.wake()).status,200);
});
test('expired holder cannot continue or alter a newer active wake',async t=>{
 const f=fixture(t);let releaseFirst,releaseSecond,enteredFirst,enteredSecond,calls=0;
 const firstEntered=new Promise(r=>{enteredFirst=r;}),secondEntered=new Promise(r=>{enteredSecond=r;});
 const first=f.wake(undefined,{drain:async()=>{calls++;enteredFirst();return new Promise(r=>{releaseFirst=()=>r(delivered);});}});await firstEntered;
 f.tick(120000);
 const second=f.wake(undefined,{drain:async()=>{calls++;enteredSecond();return new Promise(r=>{releaseSecond=()=>r({ok:true,delivery:{...delivered.delivery,attempted_count:0,accepted_count:0}});});}});await secondEntered;
 releaseFirst();assert.equal((await first).status,503);
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM telegram_recovery_wake WHERE state='active'").get().n,2);
 releaseSecond();assert.equal((await second).status,200);assert.equal(calls,2);
});
test('deadline abort prevents late drain database mutations and continuation',async t=>{
 const f=fixture(t);let timeout,release,entered,calls=0;
 const entry=new Promise(r=>{entered=r;});
 const pending=f.wake(undefined,{setTimer:fn=>{timeout=fn;return 1;},clearTimer:()=>{},drain:async({db})=>{calls++;entered();await new Promise(r=>{release=r;});await db.prepare('UPDATE probe_owner SET user_id=?').bind('changed').run();return delivered;}});
 await entry;timeout();assert.equal((await pending).status,503);release();for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));
 assert.equal(f.sql.prepare('SELECT user_id FROM probe_owner').get().user_id,'owner');assert.equal(calls,1);assert.equal(f.sql.prepare('SELECT state FROM telegram_recovery_wake').get().state,'active');
});
