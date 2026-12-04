import {ensureServerlessRuntime} from './serverless-runtime-setup.mjs';
import {createHash} from 'node:crypto';
import {readNativeProject,nativeSourceHash} from './serverless-native-project.mjs';
import {runtimeSources,nativeSources} from './serverless-runtime-bundle.mjs';
import {serverlessRuntimePolicy} from './serverless-runtime-policy.mjs';
import {runServerlessRuntime,readServerlessNotificationStatus,serverlessRuntimeRouteStatus} from './serverless-runtime-adapter.mjs';
export {serverlessRuntimeRouteStatus};
const pinMismatch=()=>({ok:false,code:'native_project_pin_mismatch',automatic_retry_allowed:false});
let reviewedHash;
async function receiptProjectPin(db,userId,botId,token) {
 const journal=await db.prepare(`SELECT m.revision,m.source_hash FROM telegram_serverless_native_migration m
   JOIN telegram_serverless_verification v ON v.singleton=m.singleton AND v.user_id=m.user_id
   JOIN telegram_serverless_route_state r ON r.singleton=m.singleton AND r.user_id=m.user_id
   WHERE m.singleton=1 AND m.user_id=? AND m.phase='active' AND m.result_code IS NULL
   AND r.mode='active' AND v.bot_id=? AND v.state='verified' AND v.secret_hash=?`)
   .bind(userId,botId,createHash('sha256').update(token).digest('hex')).first();
 reviewedHash??=nativeSourceHash(nativeSources);
 return Number.isSafeInteger(journal?.revision) && journal.revision>0 && journal.source_hash===reviewedHash ? journal : null;
}
export function serverlessRouting(token,fetcher,policy=serverlessRuntimePolicy){
 return {
  async route(operation,args,ctx){
   const {db,userId,bound}=ctx;
   const existing=await db.prepare('SELECT mode FROM telegram_serverless_route_state WHERE singleton=1 AND user_id=?').bind(userId).first();
   // Legacy installations with no Serverless credential remain legacy. Once a
   // route exists, a removed credential must never enable fallback/resending.
   const receiptAction=['artifact','approval','consume_approval','approval_status'].includes(operation);
   if(receiptAction){
    if(existing?.mode!=='active'||typeof token!=='string')return {handled:true,result:{ok:false,code:'native_ux_route_required',automatic_retry_allowed:false}};
    const pin=await receiptProjectPin(db,userId,bound.bot_id,token);
    if(!pin)return {handled:true,result:pinMismatch()};
    const loadNativeSources=async()=>{
     const project=await readNativeProject({token,fetcher});
     if(!project.ok)return project;
     if(project.revision!==pin.revision||nativeSourceHash(project.sources)!==pin.source_hash)return pinMismatch();
     const latest=await receiptProjectPin(db,userId,bound.bot_id,token);
     return latest?.revision===pin.revision && latest.source_hash===pin.source_hash ? project : pinMismatch();
    };
    return runServerlessRuntime(operation,args,{...ctx,token,sources:runtimeSources,loadNativeSources,fetcher});
   }
   if(!token&&!existing)return {handled:false,requires_legacy:true};
   const ready=await ensureServerlessRuntime({db,userId,bound,token,fetcher,policy});
   if(!ready.ok)return {handled:true,result:ready};
   let loadNativeSources;
   const migration=await db.prepare('SELECT user_id,phase,revision FROM telegram_serverless_native_migration WHERE singleton=1').first();
   if(migration&&migration.user_id!==userId)return {handled:true,result:{ok:false,code:'serverless_native_owner_mismatch',automatic_retry_allowed:false}};
   // A confirmed native revision is sticky even while activation/pause is uncertain.
   if(Number.isSafeInteger(migration?.revision)&&migration.revision>0){
    loadNativeSources=()=>readNativeProject({token,...(fetcher?{fetcher}:{})});
   }
   return runServerlessRuntime(operation,args,{...ctx,token,sources:runtimeSources,loadNativeSources,fetcher});
  },
  // Inspection deliberately bypasses ensureServerlessRuntime: setup and
  // transport reconciliation are mutations, even when initiated by status.
  async inspectRequest(ctx){
   const {db,userId}=ctx;
   const migration=await db.prepare('SELECT user_id,phase,revision FROM telegram_serverless_native_migration WHERE singleton=1').first();
   if(migration&&migration.user_id!==userId)return {handled:true,result:{ok:false,code:'serverless_native_owner_mismatch',automatic_retry_allowed:false}};
   const loadNativeSources=Number.isSafeInteger(migration?.revision)&&migration.revision>0?()=>readNativeProject({token,...(fetcher?{fetcher}:{})}):undefined;
   return runServerlessRuntime('status',{}, {...ctx,token,sources:runtimeSources,loadNativeSources,fetcher,inspectOnly:true});
  },
  status:options=>readServerlessNotificationStatus(options),
 };
}
