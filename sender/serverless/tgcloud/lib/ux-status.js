/** Explicitly initialized, no-send indication leases. Call transitions while
 * holding the existing event operation lock; never reclaim an unknown API call.
 * No timers, Telegram capabilities, codecs or runtime-specific dependencies. */
export const STATUS_SCHEMA = Object.freeze({name:'dot_bridge_indications',sql:`CREATE TABLE IF NOT EXISTS dot_bridge_indications (
  request_key TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'finished', 'waiting', 'expired')),
  generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation BETWEEN 0 AND 9007199254740991),
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'typing')),
  began_at INTEGER NOT NULL CHECK (began_at >= 0),
  refreshed_at INTEGER NOT NULL CHECK (refreshed_at >= began_at),
  expires_at INTEGER NOT NULL CHECK (expires_at >= began_at)
)`});
export const indicationLifetime = kind => kind === 'typing' ? 5000 : 30000;
export const indicationInterval = kind => kind === 'typing' ? 4000 : 15000;
// Budget at runtime response construction, not Telegram client visibility.
// An API acknowledgement does not restart the lease or authorize a late refresh.
export function indicationBudget(kind,beganAt,lastDraftAt,now,expiresAt) {
 const expiry=Math.min(expiresAt??lastDraftAt+indicationLifetime(kind),beganAt+1800000);
 const expires_in_ms=Math.max(0,expiry-now);
 return {expires_in_ms,refresh_after_ms:expires_in_ms===0?0:Math.max(0,lastDraftAt+indicationInterval(kind)-now)};
}
const fail = code => {throw Error(code);};
const projection = row => ({state:row.state,generation:row.generation,expires_at:row.expires_at});
export async function statusStorageAvailable(db) {
 const row=await db.get("SELECT type,sql FROM sqlite_master WHERE name='dot_bridge_indications'",{});
 if(!row)return false;
 const stored=STATUS_SCHEMA.sql.replace(/^CREATE TABLE IF NOT EXISTS /,'CREATE TABLE ');
 if(row.type!=='table'||row.sql!==stored||await db.get("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='dot_bridge_indications' LIMIT 1",{}))fail('status_storage_invalid');
 return true;
}
export async function readIndication(request_key,db) {
 const row=await db.get('SELECT * FROM dot_bridge_indications WHERE request_key=:key',{':key':request_key});
 if(row && (!['active','finished','waiting','expired'].includes(row.state)||!['draft','typing'].includes(row.kind)||!Number.isSafeInteger(row.generation)||row.generation<0||![row.began_at,row.refreshed_at,row.expires_at].every(n=>Number.isSafeInteger(n)&&n>=row.began_at)))fail('status_storage_invalid');
 return row;
}
/** Existing progress is copied verbatim, never restarted or adopted as success. */
export async function retainIndicationHistory(request_key,progress,db) {
 if(!progress)return;
 await db.run("INSERT OR IGNORE INTO dot_bridge_indications (request_key,state,generation,kind,began_at,refreshed_at,expires_at) VALUES (:key,'active',1,'draft',:began,:last,:expires)",{':key':request_key,':began':progress.began_at,':last':progress.last_draft_at,':expires':Math.min(progress.began_at+1800000,progress.last_draft_at+30000)});
}
export async function transitionIndication({request_key,event,now,kind='draft'},db) {
 if(!/^[1-9][0-9]*:[1-9][0-9]*$/.test(request_key)||!['begin','refresh','finish','wait'].includes(event)||!Number.isSafeInteger(now)||now<0||!['draft','typing'].includes(kind))fail('invalid_runtime_arguments');
 let row=await readIndication(request_key,db);
 if(event==='finish'||event==='wait') {
  const state=event==='finish'?'finished':'waiting';
  if(!row)await db.run('INSERT OR IGNORE INTO dot_bridge_indications (request_key,state,generation,kind,began_at,refreshed_at,expires_at) VALUES (:key,:state,0,:kind,:at,:at,:at)',{':key':request_key,':state':state,':kind':kind,':at':now});
  else if(row.state==='active'||row.state==='expired'||row.state==='waiting'&&state==='finished')await db.run('UPDATE dot_bridge_indications SET state=:state,expires_at=:at WHERE request_key=:key AND state=:prior AND generation=:generation',{':state':state,':at':Math.max(now,row.began_at),':key':request_key,':prior':row.state,':generation':row.generation});
  const saved=await readIndication(request_key,db);
  if(!['finished','waiting'].includes(saved?.state))fail('operation_lock_lost');
  return projection(saved);
 }
 if(row && row.state!=='active')fail(row.state==='expired'?'response_activity_expired':'response_already_finished');
 if(row && (now>=row.expires_at||now>=row.began_at+1800000)) {
  await db.run("UPDATE dot_bridge_indications SET state='expired' WHERE request_key=:key AND state='active' AND generation=:generation",{':key':request_key,':generation':row.generation});
  fail('response_activity_expired');
 }
 if(!row) {
  if(event==='refresh')fail('response_not_started');
  await db.run("INSERT OR IGNORE INTO dot_bridge_indications (request_key,state,generation,kind,began_at,refreshed_at,expires_at) VALUES (:key,'active',1,:kind,:at,:at,:expires)",{':key':request_key,':kind':kind,':at':now,':expires':now+indicationLifetime(kind)});
  return projection(await readIndication(request_key,db));
 }
 if(row.kind!==kind)fail('indicator_kind_mismatch');
 if(event==='begin'||now-row.refreshed_at<indicationInterval(kind))return projection(row);
 if(row.generation>=Number.MAX_SAFE_INTEGER)fail('response_activity_expired');
 await db.run("UPDATE dot_bridge_indications SET generation=generation+1,refreshed_at=:at,expires_at=:expires WHERE request_key=:key AND state='active' AND generation=:generation AND expires_at>:at AND began_at>:cutoff",{':at':now,':expires':Math.min(now+indicationLifetime(kind),row.began_at+1800000),':key':request_key,':generation':row.generation,':cutoff':now-1800000});
 const saved=await readIndication(request_key,db);
 if(saved.state!=='active'||saved.generation!==row.generation+1)fail('operation_lock_lost');
 return projection(saved);
}
