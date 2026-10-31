// This target is reviewed source, never an environment or event parameter.
export const RECOVERY_URL='https://sender.example.invalid/api/telegram-recovery';
const REQUEST_DOMAIN='telegram-recovery-wake-v1.POST.'+RECOVERY_URL+'.';
const ACK_DOMAIN='telegram-recovery-ack-v1.POST.'+RECOVERY_URL+'.';
const TIMEOUT_MS=55_000,ACK_LIMIT=4096,FRESHNESS_SECONDS=90;
const encoder=new TextEncoder();
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const unhex=value=>Uint8Array.from(value.match(/../g),byte=>parseInt(byte,16));
class InvalidAck extends Error {}

async function readAck(response,signal){
 const size=response.headers.get('content-length');
 if(size!==null&&(!/^\d+$/.test(size)||Number(size)>ACK_LIMIT))throw new InvalidAck();
 if(!response.body)throw new InvalidAck();
 const reader=response.body.getReader(),parts=[];
 const cancel=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',cancel,{once:true});
 let total=0;
 try{
  for(;;){
   signal.throwIfAborted();
   const {done,value}=await reader.read();
   if(done)break;
   total+=value.byteLength;
   if(total>ACK_LIMIT)throw new InvalidAck();
   parts.push(value);
  }
 }catch(error){cancel();throw error;}
 finally{signal.removeEventListener('abort',cancel);}
 const bytes=new Uint8Array(total);let offset=0;
 for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new InvalidAck();}
}

function validAck(value,wakeId,now,response){
 const keys=['v','wake_id','issued_at','ok','code','drains','accepted_count','rejected_count'];
 return value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))&&
  value.v===1&&value.wake_id===wakeId&&Number.isSafeInteger(value.issued_at)&&
  Math.abs(Math.floor(now/1000)-value.issued_at)<=FRESHNESS_SECONDS&&
  typeof value.ok==='boolean'&&value.ok===response.ok&&
  typeof value.code==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(value.code)&&
  Number.isSafeInteger(value.drains)&&value.drains>=0&&value.drains<=3&&
  ['accepted_count','rejected_count'].every(key=>Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=9);
}

/** Dependencies are local test seams, not bindings or request-controlled options.
 * Each wake is independent. The Sender/native journals own leases and delivery
 * reconciliation; this Worker never retries a possibly accepted HTTP request. */
export function createRecoveryWorker({fetcher=globalThis.fetch,crypto=globalThis.crypto,now=()=>Date.now(),log=value=>console.log(JSON.stringify(value)),timeoutMs=TIMEOUT_MS}={}){
 return {
  async scheduled(event,env){
   void event;
   const report=value=>{log(value);return value;};
   if(env?.RECOVERY_ENABLED!=='true')return report({ok:false,code:'disabled'});
   if(typeof env.RECOVERY_HMAC_KEY!=='string'||! /^[a-f0-9]{64}$/.test(env.RECOVERY_HMAC_KEY)||
    typeof env.SITE_SERVICE_ACCESS_BEARER!=='string'||! /^[\x21-\x7e]{1,4096}$/.test(env.SITE_SERVICE_ACCESS_BEARER))
    return report({ok:false,code:'configuration_invalid'});
   const controller=new AbortController();
   let timer;
   const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(new Error('Recovery deadline'));},Math.min(TIMEOUT_MS,Math.max(1,timeoutMs)));
   });
   const perform=async()=>{
    const key=await crypto.subtle.importKey('raw',unhex(env.RECOVERY_HMAC_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
    controller.signal.throwIfAborted();
    const wakeId=hex(crypto.getRandomValues(new Uint8Array(32)));
    const body=JSON.stringify({v:1,wake_id:wakeId,issued_at:Math.floor(now()/1000)});
    const signature=hex(new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(REQUEST_DOMAIN+body))));
    controller.signal.throwIfAborted();
    const response=await fetcher(RECOVERY_URL,{
     method:'POST',redirect:'error',signal:controller.signal,
     headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+env.SITE_SERVICE_ACCESS_BEARER,'X-Telegram-Recovery-Signature':signature},body,
    });
    controller.signal.throwIfAborted();
    if(response.redirected||(response.url&&response.url!==RECOVERY_URL))throw new InvalidAck();
    const ackSignature=response.headers.get('X-Telegram-Recovery-Ack');
    if(!ackSignature||! /^[a-f0-9]{64}$/.test(ackSignature))throw new InvalidAck();
    const raw=await readAck(response,controller.signal);
    controller.signal.throwIfAborted();
    if(!await crypto.subtle.verify('HMAC',key,unhex(ackSignature),encoder.encode(ACK_DOMAIN+raw)))throw new InvalidAck();
    let ack;try{ack=JSON.parse(raw);}catch{throw new InvalidAck();}
    if(!validAck(ack,wakeId,now(),response))throw new InvalidAck();
    return {ok:ack.ok,code:ack.ok?'acknowledged':'sender_rejected',sender_code:ack.code,drains:ack.drains,accepted_count:ack.accepted_count,rejected_count:ack.rejected_count};
   };
   try{return report(await Promise.race([perform(),timeout]));}
   catch(error){return report({ok:false,code:error instanceof InvalidAck?'ack_invalid':'outcome_unknown'});}
   finally{clearTimeout(timer);controller.abort();}
  },
 };
}

export default createRecoveryWorker();
