/** Narrow private Site wake entrypoint. Service Access passes the outer Dispatch
 * gate but is NOT a visitor identity or authority to drain. Only this current-key
 * HMAC action is accepted; owner and all management authority stay in Sender. */
import {createHmac,timingSafeEqual} from 'node:crypto';
import {runNativeMigrationTool} from './serverless-native-migration.mjs';
export const recoveryUrl='https://sender.example.invalid/api/telegram-recovery';
export const recoverySchema=`CREATE TABLE telegram_recovery_wake (
 user_id TEXT NOT NULL,
 wake_id TEXT NOT NULL,
 minute_slot INTEGER NOT NULL,
 admitted_at INTEGER NOT NULL,
 lease_until INTEGER NOT NULL,
 state TEXT NOT NULL CHECK (state IN ('active','finished','uncertain')),
 PRIMARY KEY (user_id,wake_id),
 UNIQUE (user_id,minute_slot),
 CHECK (length(wake_id)=64),
 CHECK (lease_until>=admitted_at)
)`;
const signature=(key,domain,raw)=>createHmac('sha256',key).update(domain).update(raw).digest();
const safeCode=value=>typeof value==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(value)?value:'recovery_unconfirmed';
class RecoveryError extends Error {constructor(code,status=503){super(code);this.code=code;this.status=status;}}
const reject=(code,status)=>{throw new RecoveryError(code,status);};
const ignoreCancel=value=>{try{Promise.resolve(value?.cancel()).catch(()=>{});}catch{}};
const defaultDrain=async context=>{
 const result=await runNativeMigrationTool({operation:'drain'},{...context,deadlineAt:context.deadline});
 return result.ok?{ok:true,delivery:result}:{ok:false,code:result.code};
};

export async function handleRecoveryWake(request,env,{fetcher=fetch,now=Date.now,drain=defaultDrain,setTimer=setTimeout,clearTimer=clearTimeout}={}){
 const unsigned=(code,status)=>Response.json({ok:false,code},{status,headers:{'Cache-Control':'no-store'}});
 if(env.TELEGRAM_RECOVERY_ENABLED!=='true')return unsigned('recovery_disabled',404);
 if(request.method!=='POST'||request.url!==recoveryUrl)return unsigned('recovery_route_not_found',404);
 if(typeof env.TELEGRAM_RECOVERY_HMAC_KEY!=='string'||!/^[a-f0-9]{64}$/.test(env.TELEGRAM_RECOVERY_HMAC_KEY))return unsigned('recovery_key_unavailable',503);
 const key=Buffer.from(env.TELEGRAM_RECOVERY_HMAC_KEY,'hex'),controller=new AbortController(),deadline=now()+50000;
 let timer,reader,authenticated=null,ownerId=null,admitted=false,drains=0,accepted=0,rejected=0;
 const check=()=>{if(controller.signal.aborted||now()>=deadline){controller.abort();reject('recovery_deadline');}};
 // A timed-out DB call can still commit. Never follow it with another mutation;
 // its durable admission lease remains the fence until expiry.
 const guardedDb={prepare(query){check();const wrap=statement=>({bind(...args){return wrap(statement.bind(...args));},async first(){check();const r=await statement.first();check();return r;},async run(){check();const r=await statement.run();check();return r;},async all(){check();const r=await statement.all();check();return r;}});return wrap(env.DB.prepare(query));}};
 const get=(q,...args)=>guardedDb.prepare(q).bind(...args).first();
 const run=(q,...args)=>guardedDb.prepare(q).bind(...args).run();
 const reply=(ok,code,status)=>{
  if(!authenticated)return unsigned(code,status);
  const body=JSON.stringify({v:1,wake_id:authenticated.wake_id,issued_at:Math.floor(now()/1000),ok,code:safeCode(code),drains,accepted_count:accepted,rejected_count:rejected});
  return new Response(body,{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Telegram-Recovery-Ack':signature(key,'telegram-recovery-ack-v1.POST.'+recoveryUrl+'.',body).toString('hex')}});
 };
 const execute=async()=>{
  try{
   const length=request.headers.get('Content-Length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>512))reject('recovery_body_too_large',413);
   reader=request.body?.getReader();if(!reader)reject('recovery_authentication_failed',401);
   const chunks=[];let size=0;
   while(true){check();const item=await reader.read();check();if(item.done)break;size+=item.value.byteLength;if(size>512){ignoreCancel(reader);reject('recovery_body_too_large',413);}chunks.push(item.value);}
   try{reader.releaseLock();}catch{}reader=null;
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
   let raw,value;try{raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);value=JSON.parse(raw);}catch{reject('recovery_authentication_failed',401);}
   const provided=request.headers.get('X-Telegram-Recovery-Signature');
   if(typeof provided!=='string'||!/^[a-f0-9]{64}$/.test(provided)||!timingSafeEqual(Buffer.from(provided,'hex'),signature(key,'telegram-recovery-wake-v1.POST.'+recoveryUrl+'.',raw)))reject('recovery_authentication_failed',401);
   if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).length!==3||value.v!==1||typeof value.wake_id!=='string'||!/^[a-f0-9]{64}$/.test(value.wake_id)||!Number.isSafeInteger(value.issued_at)||value.issued_at<0||Math.abs(Math.floor(now()/1000)-value.issued_at)>90)reject('recovery_authentication_failed',401);
   authenticated=value;
   const owner=await get('SELECT user_id FROM probe_owner WHERE singleton=1');if(typeof owner?.user_id!=='string'||!owner.user_id)reject('recovery_owner_unbound');ownerId=owner.user_id;
   const schema=await get("SELECT type,sql FROM sqlite_master WHERE name='telegram_recovery_wake'");
   if(schema?.type!=='table'||schema.sql!==recoverySchema||await get("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='telegram_recovery_wake' LIMIT 1"))reject('recovery_schema_mismatch');
   const at=now(),slot=Math.floor(at/60000);
   // One SQLite statement atomically binds owner, nonce, minute and active lease.
   // Retain nonce rows permanently (at most 525600/year/owner at minute cadence).
   // This also preserves the rate high-watermark across clock rollback.
   const admission=await run(`INSERT OR IGNORE INTO telegram_recovery_wake(user_id,wake_id,minute_slot,admitted_at,lease_until,state)
    SELECT ?,?,?,?,?, 'active'
    WHERE EXISTS(SELECT 1 FROM probe_owner WHERE singleton=1 AND user_id=?)
    AND NOT EXISTS(SELECT 1 FROM telegram_recovery_wake WHERE user_id=? AND minute_slot>=?)
    AND NOT EXISTS(SELECT 1 FROM telegram_recovery_wake WHERE user_id=? AND state IN ('active','uncertain') AND lease_until>?)`,ownerId,value.wake_id,slot,at,at+120000,ownerId,ownerId,slot,ownerId,at);
   if(Number(admission.meta?.changes)!==1)reject('recovery_admission_denied',409);admitted=true;
   for(let batch=0;batch<3;batch++){
    check();if(env.TELEGRAM_RECOVERY_ENABLED!=='true')reject('recovery_disabled');
    if((await get('SELECT user_id FROM probe_owner WHERE singleton=1'))?.user_id!==ownerId)reject('recovery_owner_changed');
    // Durable ownership rechecked before each independent guarded drain.
    if(!await get("SELECT wake_id FROM telegram_recovery_wake WHERE user_id=? AND wake_id=? AND state='active' AND lease_until>?",ownerId,value.wake_id,now()))reject('recovery_lease_lost');
    const result=await drain({db:guardedDb,userId:ownerId,token:env.TGCLOUD_MANAGEMENT_TOKEN,webhookSecret:env.TELEGRAM_WEBHOOK_SECRET,fetcher,now,signal:controller.signal,deadline});check();drains++;
    if(result?.ok!==true)reject(safeCode(result?.code));
    const d=result.delivery,keys=['attempted_count','accepted_count','rejected_count','failed_count','blocked_count'];
    if(!d||d.ok!==true||keys.some(k=>!Number.isSafeInteger(d[k])||d[k]<0||d[k]>3)||d.accepted_count+d.rejected_count>3||typeof d.bootstrap_pending!=='boolean')reject('recovery_drain_unconfirmed');
    accepted+=d.accepted_count;rejected+=d.rejected_count;
    if(d.failed_count>0||d.blocked_count>0)break;
    if(d.accepted_count+d.rejected_count===0&&!d.bootstrap_pending)break;
   }
   const done=await run("UPDATE telegram_recovery_wake SET state='finished' WHERE user_id=? AND wake_id=? AND state='active' AND lease_until>?",ownerId,value.wake_id,now());
   if(Number(done.meta?.changes)!==1)reject('recovery_lease_lost');
   return reply(true,'recovery_pass_finished',200);
  }catch(error){
   if(admitted&&!controller.signal.aborted&&now()<deadline){try{await run("UPDATE telegram_recovery_wake SET state='uncertain' WHERE user_id=? AND wake_id=? AND state='active'",ownerId,authenticated.wake_id);}catch{}}
   return reply(false,error instanceof RecoveryError?error.code:'recovery_unconfirmed',error instanceof RecoveryError?error.status:503);
  }
 };
 try{
  return await Promise.race([execute(),new Promise(resolve=>{timer=setTimer(()=>{controller.abort();ignoreCancel(reader);resolve(reply(false,'recovery_deadline',503));},50000);})]);
 }finally{clearTimer(timer);ignoreCancel(reader);}
}
