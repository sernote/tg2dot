/** Fixed owner questions. All acceptance evidence is durable before cosmetic I/O.
 * Internal APIs only; callback management/Mini App input is never admitted. */
import { canonicalJson, compilePayload, validateRelayV2, relayIdentity, returnedReplyTargetMatches } from './ux-contract.js';
import { chooseWireContent, projectReturnedRich, projectQuestionContent } from './ux-rich.js';
import { createUxStorage } from './ux-schema.js';
import { readUxConfig } from './ux-topics.js';
const own=(v,k)=>Object.prototype.hasOwnProperty.call(v,k);
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>own(v,k));
const positive=n=>Number.isSafeInteger(n)&&n>0;
const bound=(a,b)=>a&&b&&['owner_id','bot_id','chat_id','sender_id'].every(k=>a[k]===b[k]);
const fail=code=>({accepted:false,duplicate:false,code});
const random=crypto=>Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,'0')).join('');
const routeMatches=(m,r)=>r.kind==='topic'?m.message_thread_id===r.thread_id:!own(m,'message_thread_id')&&m.is_topic_message!==true;
const unsafe=m=>['sender_chat','is_automatic_forward','business_connection_id','sender_business_bot','edit_date','web_app_data'].some(k=>own(m,k));
const botTarget=(m,row,route)=>record(m)&&positive(m.date)&&m.date===row.question_message_date&&m.message_id===row.question_message_id&&m.chat?.id===row.chat_id&&m.chat.type==='private'&&m.from?.id===row.bot_id&&m.from.is_bot===true&&!unsafe(m)&&routeMatches(m,route);
const size=text=>{let n=0;for(const c of text){const p=c.codePointAt(0);n+=p<128?1:p<2048?2:p<65536?3:4;}return n;};
async function authority(db,config) {
  const current=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
  if(!bound(current,config)||current.enabled!==1||!await readUxConfig(db,current))throw Error('ux_not_active');
  return current;
}
async function optionsFor(row,db) {
  const payload=JSON.parse(row.payload_json),options=await db.all('SELECT * FROM dot_bridge_question_options WHERE question_id=:id ORDER BY option_id',{':id':row.question_id});
  if(options.length!==payload.question.options.length||payload.question.options.some(o=>!options.some(v=>v.option_id===o.option_id&&v.option_label===o.label&&/^q_[a-f0-9]{48}$/.test(v.token))))throw Error('question_storage_uncertain');
  return payload.question.options.map(o=>options.find(v=>v.option_id===o.option_id));
}
const markup=options=>({inline_keyboard:options.map(o=>[{text:o.option_label,callback_data:o.token}])});
export async function prepareQuestion(payload,proof,db,crypto=globalThis.crypto,now=Date.now) {
  const compiled=await compilePayload(payload),config=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
  await authority(db,config);
  if(payload.operation!=='reply'||!payload.question||!proof||proof.bot_id!==config.bot_id||proof.chat_id!==config.chat_id||proof.sender_id!==config.sender_id||payload.request_key!==config.bot_id+':'+proof.update_id||payload.reply_message_id!==proof.message_id)throw Error('invalid_ux_payload');
  if(canonicalJson(projectQuestionContent(payload.content))!==canonicalJson(payload.content))throw Error('invalid_ux_payload');
  const plain=chooseWireContent(payload.content,{richSupported:false}).text;
  let row=await db.get('SELECT * FROM dot_bridge_questions WHERE request_key=:key',{':key':payload.request_key});
  if(!row) {
    if((await readUxConfig(db,config))?.question_admission_enabled!==1)throw Error('question_admission_disabled');
    const id='q_'+random(crypto);
    const inserted=await db.run("INSERT OR IGNORE INTO dot_bridge_questions(question_id,request_key,question_key,owner_id,bot_id,chat_id,sender_id,payload_json,payload_sha256,question_plain,route_json,expires_at,state,created_at) SELECT :id,:key,:qkey,:owner,:bot,:chat,:sender,:payload,:hash,:plain,:route,:expiry,'sending',:at WHERE EXISTS (SELECT 1 FROM dot_bridge_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1) AND EXISTS (SELECT 1 FROM dot_bridge_ux_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1 AND question_admission_enabled=1)",{':id':id,':key':payload.request_key,':qkey':payload.question.question_key,':owner':config.owner_id,':bot':config.bot_id,':chat':config.chat_id,':sender':config.sender_id,':payload':compiled.canonical_json,':hash':compiled.payload_sha256,':plain':plain,':route':canonicalJson(payload.route),':expiry':now()+payload.question.expires_in_seconds*1000,':at':now()});
    if(Number(inserted.rowsAffected)===1)for(const o of payload.question.options)await db.run('INSERT INTO dot_bridge_question_options(token,question_id,option_id,option_label) VALUES(:token,:id,:option,:label)',{':token':'q_'+random(crypto),':id':id,':option':o.option_id,':label':o.label});
    row=await db.get('SELECT * FROM dot_bridge_questions WHERE request_key=:key',{':key':payload.request_key});
  }
  if(!bound(row,config)||row.payload_json!==compiled.canonical_json||row.payload_sha256!==compiled.payload_sha256||row.question_plain!==plain||row.route_json!==canonicalJson(payload.route))throw Error('question_payload_conflict');
  return {question_id:row.question_id,reply_markup:markup(await optionsFor(row,db))};
}
export async function confirmQuestion(question_id,message,db,now=Date.now) {
  const row=await db.get('SELECT * FROM dot_bridge_questions WHERE question_id=:id',{':id':question_id});
  if(!row||row.state!=='sending'||row.expires_at<=now())throw Error('question_confirmation_uncertain');
  await authority(db,row);
  const payload=JSON.parse(row.payload_json),route=JSON.parse(row.route_json);
  const base={...row,question_message_id:message?.message_id,question_message_date:message?.date};
  let matches=false;
  try {const wire=chooseWireContent(payload.content,{richSupported:!!message?.rich_message});matches=wire.kind==='rich'?canonicalJson(projectReturnedRich(message.rich_message))===canonicalJson(wire.semantic):message.text===row.question_plain;}catch{}
  if(!positive(message?.message_id)||!returnedReplyTargetMatches(message,payload.reply_message_id,row.chat_id,route)||!botTarget(message,base,route)||message.date<Math.floor(row.created_at/1000)-60||message.date>Math.floor(now()/1000)+60||!matches||canonicalJson(message.reply_markup)!==canonicalJson(markup(await optionsFor(row,db))))throw Error('question_confirmation_uncertain');
  const result=await db.run("UPDATE dot_bridge_questions SET state='open',question_message_id=:message,question_message_date=:date WHERE question_id=:id AND state='sending' AND expires_at>:at AND payload_sha256=:hash AND EXISTS (SELECT 1 FROM dot_bridge_attempts a JOIN dot_bridge_ux_attempts u ON u.attempt_key=a.attempt_key WHERE a.attempt_key=:attempt AND a.state='sent' AND a.text_hash=:hash AND a.telegram_message_id=:message AND a.kind='reply' AND a.owner_id=:owner AND u.payload_version=2 AND u.payload_sha256=:hash AND u.route_json=:route AND u.content_kind=:content AND u.question_id=:id) AND EXISTS (SELECT 1 FROM dot_bridge_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1) AND EXISTS (SELECT 1 FROM dot_bridge_ux_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1) AND (:thread IS NULL OR EXISTS (SELECT 1 FROM dot_bridge_topics WHERE thread_id=:thread AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND state='open'))",{':owner':row.owner_id,':bot':row.bot_id,':chat':row.chat_id,':sender':row.sender_id,':route':row.route_json,':content':payload.content.kind,':thread':route.kind==='topic'?route.thread_id:null,':message':message.message_id,':date':message.date,':id':question_id,':at':now(),':hash':row.payload_sha256,':attempt':payload.operation+':'+payload.request_key});
  if(Number(result.rowsAffected)!==1)throw Error('question_confirmation_uncertain');
}
async function accept(update,row,choice,context) {
  const {db,config,now=Date.now}=context,route=JSON.parse(row.route_json);
  if(!bound(row,config))return fail('question_binding_mismatch');
  await authority(db,config);
  const controlTable=await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_ingress_control'",{});
  const control=controlTable?await db.get('SELECT * FROM dot_bridge_ingress_control WHERE singleton=1',{}):null;
  if(!bound(control,config)||!positive(control.accept_after))return fail('ingress_control_unavailable');
  const sourceDate=choice.answer_kind==='text'?update.message.date:row.question_message_date;
  if(sourceDate<control.accept_after)return fail('before_accept_after');
  if(route.kind==='topic') {const topic=await db.get('SELECT * FROM dot_bridge_topics WHERE thread_id=:id',{':id':route.thread_id});if(!topic||topic.state!=='open'||['owner_id','bot_id','chat_id'].some(k=>topic[k]!==config[k]))return fail('topic_unavailable');}
  const envelope={v:2,update,route,choice,issued_at:Math.floor(now()/1000)};
  if(!validateRelayV2(envelope)||size(canonicalJson(relayIdentity(envelope)))>65280||size(JSON.stringify(envelope))>65536)return fail('question_update_too_large_or_invalid');
  const storage=createUxStorage({db,now});
  if(row.state==='accepted') {const duplicate=row.accepted_raw_update_json===JSON.stringify(update)&&row.accepted_choice_json===canonicalJson(choice);await storage.reconcileAcceptedQuestions(config);return {accepted:duplicate,duplicate,choice:duplicate?choice:null,route};}
  if(row.state!=='open')return fail('question_not_active');
  if(row.expires_at<=now()) {await db.run("UPDATE dot_bridge_questions SET state='expired' WHERE question_id=:id AND state='open' AND expires_at<=:at",{':id':row.question_id,':at':now()});return fail('question_expired');}
  const accepted=await storage.acceptQuestion(envelope,config);
  await storage.reconcileAcceptedQuestions(config);
  return {accepted,duplicate:false,choice:accepted?choice:null,route};
}
function contextFor(row,answer_kind,option,text) {return {question_id:row.question_id,question_message_id:row.question_message_id,question_message_date:row.question_message_date,question_plain:row.question_plain,answer_kind,option_id:option?.option_id??null,option_label:option?.option_label??null,text};}
export async function acceptChoice(update,context) {
  if(!exact(update,['update_id','callback_query']))return fail('unsupported_callback');
  const q=update.callback_query;
  if(!record(q)||typeof q.data!=='string'||!/^q_[a-f0-9]{48}$/.test(q.data)||typeof q.id!=='string'||q.id.length<1||q.id.length>256||own(q,'inline_message_id')||own(q,'game_short_name')||q.from?.id!==context.config.sender_id||q.from.is_bot!==false||!record(q.message))return fail('unsupported_callback');
  const option=await context.db.get('SELECT * FROM dot_bridge_question_options WHERE token=:token',{':token':q.data});
  if(!option)return fail('question_token_unknown');
  const row=await context.db.get('SELECT * FROM dot_bridge_questions WHERE question_id=:id',{':id':option.question_id});
  if(!row||!botTarget(q.message,row,JSON.parse(row.route_json)))return fail('question_target_mismatch');
  if(!(await optionsFor(row,context.db)).some(o=>o.token===q.data&&o.option_id===option.option_id&&o.option_label===option.option_label))return fail('question_token_unknown');
  return accept(update,row,contextFor(row,'button',option,null),context);
}
export async function acceptQuestionText(update,context) {
  const m=update?.message;
  if(!exact(update,['update_id','message'])||!record(m)||!record(m.reply_to_message))return {matched:false};
  const row=await context.db.get('SELECT * FROM dot_bridge_questions WHERE question_message_id=:message AND chat_id=:chat',{':message':m.reply_to_message.message_id??0,':chat':m.chat?.id??0});
  if(!row)return {matched:false};
  const route=JSON.parse(row.route_json);
  if(!positive(m.message_id)||!positive(m.date)||m.date>Math.floor((context.now??Date.now)()/1000)+60||m.from?.id!==context.config.sender_id||m.from.is_bot!==false||m.chat?.id!==row.chat_id||m.chat.type!=='private'||unsafe(m)||!routeMatches(m,route)||!botTarget(m.reply_to_message,row,route)||typeof m.text!=='string'||!m.text.trim()||m.text.length>4096||['caption','photo','document','voice','audio','video','poll','forum_topic_created','forum_topic_edited','forum_topic_closed','forum_topic_reopened'].some(k=>own(m,k)))return {matched:true,...fail('unsupported_question_text')};
  return {matched:true,...await accept(update,row,contextFor(row,'text',null,m.text),context)};
}
/** Each cosmetic effect has ONE durable reservation per question. A killed
 * request remains sending (=ambiguous); no timeout/reclamation/retry exists. */
export async function finishQuestionActions(result,update,{db,api,config,now=Date.now}) {
  if(!result.accepted||!result.choice)return;
  const id=result.choice.question_id;
  for(const kind of ['ack','cleanup']) {
    try {
    if(kind==='ack'&&!update.callback_query)continue;
    const key=kind+':'+id;
    const reserved=await db.run("INSERT OR IGNORE INTO dot_bridge_question_actions(action_key,question_id,kind,state,attempted_at) SELECT :key,:id,:kind,'sending',:at WHERE EXISTS (SELECT 1 FROM dot_bridge_questions WHERE question_id=:id AND state='accepted' AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender) AND EXISTS (SELECT 1 FROM dot_bridge_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1)",{':key':key,':id':id,':kind':kind,':at':now(),':owner':config.owner_id,':bot':config.bot_id,':chat':config.chat_id,':sender':config.sender_id});
    if(Number(reserved.rowsAffected)!==1)continue;
    let state='ambiguous';
    try {await authority(db,config);const response=kind==='ack'?await api.answerCallbackQuery({callback_query_id:update.callback_query.id}):await api.editMessageReplyMarkup({chat_id:config.chat_id,message_id:result.choice.question_message_id,reply_markup:{inline_keyboard:[]}});if(response===true||kind==='cleanup'&&response?.message_id===result.choice.question_message_id&&response?.chat?.id===config.chat_id)state='sent';}catch{}
    try{await db.run("UPDATE dot_bridge_question_actions SET state=:state WHERE action_key=:key AND state='sending'",{':state':state,':key':key});}catch{}
    } catch {/* Cosmetic storage uncertainty never blocks the other action or durable answer. */}
  }
}
export function createCallbackHandler({db,api,relay,now=Date.now}) {
  return async function callbackHandler(callback,ctx) {
    let config,ux;
    try {
      config=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
      if(!config||config.enabled!==1)return {ok:false,code:'bridge_not_active'};
      ux=await readUxConfig(db,config);
      if(!ux||!record(ctx)||['initData','init_data','contract','receipt_proof'].some(k=>own(ctx,k))||callback!==ctx.update?.callback_query||!exact(ctx.update,['update_id','callback_query']))return {ok:false,code:'unsupported_callback_context'};
      const me=await api.getMe();if(me?.id!==config.bot_id||me.is_bot!==true)return {ok:false,code:'bot_identity_changed'};
      const result=await acceptChoice(ctx.update,{db,config,now});
      await finishQuestionActions(result,ctx.update,{db,api,config,now});
      let delivery=null;
      if(result.accepted&&typeof relay==='function')try{delivery=await relay({operation:'drain',args:{}},{contract:'dot-bridge-management-v1',owner_id:config.owner_id,bot_id:config.bot_id});}catch{}
      return {ok:result.accepted,...result,queued:result.accepted,delivery,automatic_retry_allowed:false};
    } catch {return {ok:false,code:'question_storage_unavailable',automatic_retry_allowed:false};}
    finally {if(config)try{if(await readUxConfig(db,config,{includeDisabled:true}))await createUxStorage({db,now}).reconcileAcceptedQuestions(config);}catch{}}
  };
}
