/** Fixed, idempotent bootstrap. Called only from authorized mutation tools. */
import {maintenanceStatus} from './serverless-maintenance.mjs';
import {initializeSources,enableSources} from './serverless-runtime-bundle.mjs';
const fail=code=>({ok:false,code,automatic_retry_allowed:false});
const NATIVE_CODES=new Set(['invalid_initialization_contract','existing_schema_mismatch','existing_binding_mismatch','bot_identity_changed','initialization_outcome_uncertain','invalid_activation_contract','management_binding_mismatch','activation_verification_failed','activation_outcome_uncertain']);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
async function fixedRunBody(module,sources,args,{token,ctx,fetcher,signal}){
 const match=typeof token==='string'&&token===token.trim()&&token.match(/^(app[0-9]{1,20}):[A-Za-z0-9_-]{1,256}$/);if(!match)throw Error('secret_invalid');
 const response=await fetcher('https://cloud.telegram.org/'+match[1]+'/manage/run',{method:'POST',redirect:'manual',signal,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({module,sources,args,ctx})});
 if(!response.ok||!response.body)throw Error('bootstrap_response_invalid');
 const reader=response.body.getReader();let size=0;const parts=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1048576){await reader.cancel();throw Error('bootstrap_response_invalid');}parts.push(value);}
 const bytes=new Uint8Array(size);let at=0;for(const p of parts){bytes.set(p,at);at+=p.length;}
 const envelope=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 if(!object(envelope)||envelope.ok!==true||!object(envelope.result)||!object(envelope.result.result))throw Error('bootstrap_response_invalid');
 return envelope.result.result;
}
async function fixedRun(module,sources,args,options){
 const controller=new AbortController();let timer;
 try{return await Promise.race([fixedRunBody(module,sources,args,{...options,signal:controller.signal}),new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('bootstrap_timeout'));},8000);})]);}
 finally{clearTimeout(timer);}
}
export async function ensureServerlessRuntime({db,userId,bound,token,fetcher=fetch,policy='active'}){
 try{
  const owner=await db.prepare('SELECT user_id FROM probe_owner WHERE singleton=1').first();
  if(!userId||owner?.user_id!==userId||!bound||bound.user_id!==userId||!positive(bound.bot_id)||!positive(bound.chat_id)||bound.sender_id!==bound.chat_id)return fail('runtime_owner_not_bound');
  let route=await db.prepare('SELECT * FROM telegram_serverless_route_state WHERE singleton=1').first();
  if(route&&route.user_id!==userId)return fail('runtime_owner_not_bound');
  if(policy==='legacy'){
   if(['active','initializing','initialization_failed'].includes(route?.mode))await db.prepare("UPDATE telegram_serverless_route_state SET mode='legacy' WHERE singleton=1 AND user_id=? AND mode IN ('active','initializing','initialization_failed')").bind(userId).run();
   return {ok:true,mode:'legacy'};
  }
  if(policy!=='active')return fail('runtime_policy_invalid');
  if(route)return route.mode==='active'?{ok:true,mode:'active'}:fail('runtime_'+(route.mode==='legacy'?'paused':'initialization_pending'));
  const verified=await maintenanceStatus({db,userId,token});
  if(!verified.serverless_management_verified)return fail('runtime_management_verification_required');
  const reserve=await db.prepare("INSERT OR IGNORE INTO telegram_serverless_route_state (singleton,user_id,mode) VALUES (1,?,'initializing')").bind(userId).run();
  if(Number(reserve.meta?.changes)!==1)return fail('runtime_initialization_pending');
  const ctx={contract:'dot-bridge-management-v1',owner_id:userId,bot_id:bound.bot_id};
  const options={token,ctx,fetcher};let stage='initialize',nativeCode=null;
  try{
   const initialized=await fixedRun('endpoints/dotInitialize',initializeSources,{owner_id:userId,bot_id:bound.bot_id,chat_id:bound.chat_id,sender_id:bound.sender_id},options);
   nativeCode=NATIVE_CODES.has(initialized.code)?initialized.code:null;
   if(initialized.ok!==true||initialized.initialized!==true||initialized.table_count!==4)throw Error('bootstrap_rejected');
   stage='enable';nativeCode=null;
   const enabled=await fixedRun('endpoints/dotSetEnabled',enableSources,{enabled:1},options);
   nativeCode=NATIVE_CODES.has(enabled.code)?enabled.code:null;
   if(enabled.ok!==true||enabled.enabled!==true||enabled.durable_attempts_preserved!==true)throw Error('bootstrap_rejected');
   stage='local_activation';nativeCode=null;
   const activated=await db.prepare("UPDATE telegram_serverless_route_state SET mode='active' WHERE singleton=1 AND user_id=? AND mode='initializing'").bind(userId).run();
   if(Number(activated.meta?.changes)!==1)throw Error('route_activation_uncertain');
   return {ok:true,mode:'active',initialized:true};
  }catch{
   try{await db.prepare("UPDATE telegram_serverless_route_state SET mode='initialization_failed' WHERE singleton=1 AND user_id=? AND mode='initializing'").bind(userId).run();}catch{}
   return {...fail('runtime_initialization_uncertain'),stage,...(nativeCode?{native_code:nativeCode}:{})};
  }
 }catch{return fail('runtime_setup_storage_unavailable');}
}
