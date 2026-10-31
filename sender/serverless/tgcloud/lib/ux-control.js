/** Fixed production UX control. One known SQL mutation per call. No Telegram
 * sends, keys, webhook, dynamic SQL, topic activation or primary-row changes. */
import {SCHEMA,INBOX_SCHEMA,INGRESS_CONTROL_SCHEMA,RELAY_SCHEMA} from './schema-init.js';
import {UX_SCHEMA} from './ux-schema.js';
const BASE=[...SCHEMA,{name:'dot_bridge_inbox',sql:INBOX_SCHEMA},{name:'dot_bridge_ingress_control',sql:INGRESS_CONTROL_SCHEMA},{name:'dot_bridge_relay_config',sql:RELAY_SCHEMA}];
// Config comes last, and its empty-table interval is explicitly UX-off.
const STEPS=[...UX_SCHEMA.slice(1),UX_SCHEMA[0]];
const BINDING=['owner_id','bot_id','chat_id','sender_id'];
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const same=(a,b)=>a&&b&&BINDING.every(k=>a[k]===b[k]);
const sqlText=s=>s.replace(/^CREATE TABLE IF NOT EXISTS /,'CREATE TABLE ');
const fail=code=>({ok:false,code,automatic_retry_allowed:false});
export function createUxControl({db,api,readOnlyRelayDisabled=false}) {
 return async function control(input,ctx) {
  if(!exact(ctx,['contract',...BINDING])||ctx.contract!=='dot-ux-management-v2'||typeof ctx.owner_id!=='string'||!ctx.owner_id||![ctx.bot_id,ctx.chat_id].every(n=>Number.isSafeInteger(n)&&n>0)||ctx.chat_id!==ctx.sender_id)return fail('management_binding_mismatch');
  if(!object(input)||!(exact(input,['operation'])&&['status','activate','activate_rich_only'].includes(input.operation)||exact(input,['operation','step'])&&input.operation==='prepare_step'&&Number.isInteger(input.step)&&input.step>=0&&input.step<=STEPS.length))return fail('invalid_ux_control_arguments');
  let mutating=false;
  try {
   const existing=new Set();
   for(const table of [...BASE,...UX_SCHEMA]) {
    const row=await db.get('SELECT type,sql FROM sqlite_master WHERE name=:name',{':name':table.name});
    if(!row){if(BASE.includes(table))return fail('existing_schema_mismatch');continue;}
    if(row.type!=='table'||typeof row.sql!=='string'||sqlText(row.sql)!==sqlText(table.sql)||await db.get("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=:name LIMIT 1",{':name':table.name}))return fail('existing_schema_mismatch');
    existing.add(table.name);
   }
   const config=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
   const ingress=await db.get('SELECT * FROM dot_bridge_ingress_control WHERE singleton=1',{});
   const relay=await db.get('SELECT * FROM dot_bridge_relay_config WHERE singleton=1',{});
   if(!same(config,ctx)||config.enabled!==1||!same(ingress,ctx)||!Number.isSafeInteger(ingress.accept_after)||ingress.accept_after<=0||!same(relay,ctx)||(relay.enabled!==1&&!(readOnlyRelayDisabled&&input.operation==='status'&&relay.enabled===0))||typeof relay.relay_key_hex!=='string'||!/^[a-f0-9]{64}$/.test(relay.relay_key_hex))return fail('management_binding_mismatch');
   let ux=existing.has('dot_bridge_ux_config')?await db.get('SELECT * FROM dot_bridge_ux_config WHERE singleton=1',{}):null;
   if(ux&&(!same(ux,ctx)||![0,1].includes(ux.enabled)||![0,1].includes(ux.question_admission_enabled)))return fail('management_binding_mismatch');
   if(ux?.topic_activation_at!=null)return fail('general_only_required');
   const me=await api.getMe();if(me?.id!==ctx.bot_id||me.is_bot!==true)return fail('bot_identity_changed');
   if(!same(await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{}),config))return fail('management_binding_mismatch');
   const state=()=>({ok:true,version:2,bot_id:ctx.bot_id,chat_id:ctx.chat_id,sender_id:ctx.sender_id,accept_after:ingress.accept_after,relay_enabled:relay.enabled===1,prepared:STEPS.every(t=>existing.has(t.name))&&!!ux,enabled:ux?.enabled===1,question_admission_enabled:ux?.question_admission_enabled===1,topic_activation_at:null,completed_steps:[...STEPS.flatMap((table,i)=>existing.has(table.name)?[i]:[]),...(ux?[STEPS.length]:[])],step_count:STEPS.length+1,automatic_retry_allowed:false});
   if(input.operation==='status')return state();
   if(input.operation==='prepare_step') {
    if(ux?.enabled===1||ux?.question_admission_enabled===1)return fail('ux_must_be_disabled');
    const step=input.step;
    if(step===STEPS.length&&!STEPS.every(t=>existing.has(t.name)))return fail('ux_schema_not_prepared');
    mutating=true;
    if(step<STEPS.length){await db.run(STEPS[step].sql,{});existing.add(STEPS[step].name);}
    else {await db.run('INSERT OR IGNORE INTO dot_bridge_ux_config (singleton,owner_id,bot_id,chat_id,sender_id,enabled) VALUES(1,:owner,:bot,:chat,:sender,0)',{':owner':ctx.owner_id,':bot':ctx.bot_id,':chat':ctx.chat_id,':sender':ctx.sender_id});ux=await db.get('SELECT * FROM dot_bridge_ux_config WHERE singleton=1',{});if(!same(ux,ctx)||ux.enabled!==0||ux.topic_activation_at!==null)return fail('ux_control_outcome_uncertain');}
    return state();
   }
   if(!state().prepared)return fail('ux_schema_not_prepared');
   if(input.operation==='activate_rich_only'&&ux.question_admission_enabled!==0)return fail('question_admission_must_be_disabled');
   mutating=true;
   const changed=await db.run('UPDATE dot_bridge_ux_config SET enabled=1,question_admission_enabled=:questions WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND topic_activation_at IS NULL',{':questions':input.operation==='activate'?1:0,':owner':ctx.owner_id,':bot':ctx.bot_id,':chat':ctx.chat_id,':sender':ctx.sender_id});
   ux=await db.get('SELECT * FROM dot_bridge_ux_config WHERE singleton=1',{});
   if(Number(changed.rowsAffected)!==1||!same(ux,ctx)||ux.enabled!==1||ux.question_admission_enabled!==(input.operation==='activate'?1:0)||ux.topic_activation_at!==null)return fail('ux_control_outcome_uncertain');
   return state();
  }catch{return fail(mutating?'ux_control_outcome_uncertain':'ux_control_unavailable');}
 };
}
