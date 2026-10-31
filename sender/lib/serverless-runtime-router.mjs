import {ensureServerlessRuntime} from './serverless-runtime-setup.mjs';
import {readNativeProject} from './serverless-native-project.mjs';
import {runtimeSources} from './serverless-runtime-bundle.mjs';
import {serverlessRuntimePolicy} from './serverless-runtime-policy.mjs';
import {runServerlessRuntime,readServerlessNotificationStatus,serverlessRuntimeRouteStatus} from './serverless-runtime-adapter.mjs';
export {serverlessRuntimeRouteStatus};
export function serverlessRouting(token,fetcher,policy=serverlessRuntimePolicy){
 return {
  async route(operation,args,ctx){
   const {db,userId,bound}=ctx;
   const existing=await db.prepare('SELECT mode FROM telegram_serverless_route_state WHERE singleton=1 AND user_id=?').bind(userId).first();
   // Legacy installations with no Serverless credential remain legacy. Once a
   // route exists, a removed credential must never enable fallback/resending.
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
