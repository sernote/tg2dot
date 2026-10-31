/** Additive UX storage only. No activation, sends, subscriptions or dynamic SQL.
 * Helpers accept internally verified inputs, not raw public tool arguments.
 * SDK get/run statements are individually atomic; no transaction API is assumed.
 */
import { STATUS_SCHEMA } from './ux-status.js';
import { SCHEMA, INBOX_SCHEMA, INGRESS_CONTROL_SCHEMA, RELAY_SCHEMA } from './schema-init.js';
import { canonicalJson, validateRoute, validateRelayV2, relayIdentity, relayPayloadSha256 } from './ux-contract.js';

export const UX_SCHEMA = Object.freeze([
  { name: 'dot_bridge_ux_config', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_ux_config (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
    bot_id INTEGER NOT NULL CHECK (bot_id > 0),
    chat_id INTEGER NOT NULL CHECK (chat_id > 0),
    sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    topic_activation_at INTEGER CHECK (topic_activation_at > 0),
    question_admission_enabled INTEGER NOT NULL DEFAULT 0 CHECK (question_admission_enabled IN (0, 1))
  )` },
  { name: 'dot_bridge_ux_attempts', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_ux_attempts (
    attempt_key TEXT PRIMARY KEY NOT NULL,
    payload_version INTEGER NOT NULL CHECK (payload_version = 2),
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
    route_json TEXT NOT NULL,
    content_kind TEXT NOT NULL CHECK (content_kind IN ('plain', 'rich')),
    question_id TEXT
  )` },
  { name: 'dot_bridge_ux_requests', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_ux_requests (
    event_key TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL,
    route_json TEXT NOT NULL,
    source_json TEXT NOT NULL,
    indicator_state TEXT NOT NULL DEFAULT 'idle' CHECK (indicator_state IN ('idle', 'active', 'ended', 'expired', 'ambiguous')),
    indicator_generation INTEGER NOT NULL DEFAULT 0 CHECK (indicator_generation >= 0),
    began_at INTEGER,
    last_draft_at INTEGER,
    expires_at INTEGER
  )` },
  { name: 'dot_bridge_topics', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_topics (
    thread_id INTEGER PRIMARY KEY NOT NULL CHECK (thread_id > 0),
    topic_key TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    bot_id INTEGER NOT NULL CHECK (bot_id > 0),
    chat_id INTEGER NOT NULL CHECK (chat_id > 0),
    name TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'deleted')),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at > 0),
    lifecycle_message_id INTEGER NOT NULL CHECK (lifecycle_message_id > 0),
    name_updated_at INTEGER NOT NULL CHECK (name_updated_at > 0),
    name_message_id INTEGER NOT NULL CHECK (name_message_id > 0)
  )` },
  { name: 'dot_bridge_questions', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_questions (
    question_id TEXT PRIMARY KEY NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    question_key TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    bot_id INTEGER NOT NULL CHECK (bot_id > 0),
    chat_id INTEGER NOT NULL CHECK (chat_id > 0),
    sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
    payload_json TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
    question_plain TEXT NOT NULL CHECK (length(question_plain) > 0 AND length(question_plain) <= 16000),
    route_json TEXT NOT NULL,
    question_message_id INTEGER CHECK (question_message_id > 0),
    question_message_date INTEGER CHECK (question_message_date > 0),
    expires_at INTEGER NOT NULL CHECK (expires_at > 0),
    state TEXT NOT NULL CHECK (state IN ('sending', 'open', 'accepted', 'expired', 'rejected', 'ambiguous')),
    accepted_update_id INTEGER UNIQUE CHECK (accepted_update_id >= 0),
    accepted_raw_update_json TEXT,
    accepted_choice_json TEXT,
    accepted_at INTEGER CHECK (accepted_at > 0),
    inbox_reconciled_at INTEGER CHECK (inbox_reconciled_at > 0),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    CHECK (state NOT IN ('open', 'accepted') OR (question_message_id IS NOT NULL AND question_message_date IS NOT NULL)),
    CHECK ((state = 'accepted' AND accepted_update_id IS NOT NULL AND accepted_raw_update_json IS NOT NULL AND accepted_choice_json IS NOT NULL AND accepted_at IS NOT NULL)
      OR (state != 'accepted' AND accepted_update_id IS NULL AND accepted_raw_update_json IS NULL AND accepted_choice_json IS NULL AND accepted_at IS NULL AND inbox_reconciled_at IS NULL))
  )` },
  { name: 'dot_bridge_question_options', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_question_options (
    token TEXT PRIMARY KEY NOT NULL,
    question_id TEXT NOT NULL,
    option_id TEXT NOT NULL,
    option_label TEXT NOT NULL CHECK (length(option_label) BETWEEN 1 AND 80),
    UNIQUE (question_id, option_id)
  )` },
  { name: 'dot_bridge_question_actions', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_question_actions (
    action_key TEXT PRIMARY KEY NOT NULL,
    question_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('ack', 'cleanup')),
    state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'ambiguous')),
    attempted_at INTEGER NOT NULL CHECK (attempted_at > 0),
    CHECK (action_key = kind || ':' || question_id)
  )` },
  { name: 'dot_bridge_ux_inbox', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_ux_inbox (
    update_id INTEGER PRIMARY KEY NOT NULL CHECK (update_id >= 0),
    payload_json TEXT NOT NULL CHECK (length(CAST(payload_json AS BLOB)) <= 65280),
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
    state TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'rejected')),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    relay_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (relay_attempt_count >= 0),
    accepted_at INTEGER,
    rejected_at INTEGER,
    rejection_reason TEXT CHECK (rejection_reason IN ('before_accept_after', 'future_message', 'unsupported_update', 'payload_too_large', 'payload_conflict')),
    CHECK ((state = 'pending' AND accepted_at IS NULL AND rejected_at IS NULL AND rejection_reason IS NULL)
      OR (state = 'accepted' AND accepted_at IS NOT NULL AND accepted_at > 0 AND rejected_at IS NULL AND rejection_reason IS NULL)
      OR (state = 'rejected' AND accepted_at IS NULL AND rejected_at IS NOT NULL AND rejected_at > 0 AND rejection_reason IS NOT NULL))
  )` },
  STATUS_SCHEMA,
]);
const OPTIONAL_V1 = [
  {name:'dot_bridge_inbox',sql:INBOX_SCHEMA},
  {name:'dot_bridge_ingress_control',sql:INGRESS_CONTROL_SCHEMA},
  {name:'dot_bridge_relay_config',sql:RELAY_SCHEMA},
];
const BINDING = ['owner_id', 'bot_id', 'chat_id', 'sender_id'];
const positive = value => Number.isSafeInteger(value) && value > 0;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const exact = (value,keys) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key=>Object.prototype.hasOwnProperty.call(value,key));
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const key = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validAttemptKey = (value,kind) => {
  if(typeof value!=='string'||!value.startsWith(kind+':'))return false;
  const suffix=value.slice(kind.length+1);
  return kind==='notify'?key(suffix):/^[1-9][0-9]*:[1-9][0-9]*$/.test(suffix)&&suffix.split(':').every(part=>positive(Number(part)));
};
const fail = code => ({ok:false,code,automatic_retry_allowed:false});
// SQLite omits this exact creation guard from sqlite_master. Compare every
// remaining byte against the frozen source: never fold case/whitespace or
// remove keyword-looking text inside quoted literals (or identifiers).
const storedSchemaSql = value => value.replace(/^CREATE TABLE IF NOT EXISTS /, 'CREATE TABLE ');
const bindingMatches = (left,right) => !!left && !!right && BINDING.every(key=>left[key]===right[key]);
const validBinding = config => config && typeof config.owner_id === 'string' && config.owner_id.length > 0 && positive(config.bot_id) && positive(config.chat_id) && config.sender_id === config.chat_id && [0,1].includes(config.enabled);
async function inspect(db,table,required) {
  const row=await db.get('SELECT type,sql FROM sqlite_master WHERE name=:name',{':name':table.name});
  if (!row) { if(required)throw Error('existing_schema_mismatch'); return; }
  if(row.type!=='table'||typeof row.sql!=='string'||storedSchemaSql(row.sql)!==storedSchemaSql(table.sql)||await db.get("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=:name LIMIT 1",{':name':table.name}))throw Error('existing_schema_mismatch');
}
async function inspectAll(db,requireUx) {
  for(const table of SCHEMA)await inspect(db,table,true);
  for(const table of OPTIONAL_V1)await inspect(db,table,false);
  for(const table of UX_SCHEMA)await inspect(db,table,requireUx);
}
export async function assertUxSchema(db) { await inspectAll(db,true); }
export async function assertUxConfigSchema(db) { await inspect(db,UX_SCHEMA[0],true); }

/** Fixed owner-bound additive initialization. Deliberately not called by sends/status. */
export async function initializeUx({db,api},ctx) {
  if(!exact(ctx,['contract','owner_id','bot_id'])||ctx.contract!=='dot-bridge-management-v1')return fail('management_contract_required');
  try {
    // Exact baseline and every present known table are checked before any DDL.
    await inspectAll(db,false);
    const config=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
    if(!validBinding(config)||config.owner_id!==ctx.owner_id||config.bot_id!==ctx.bot_id)return fail('management_binding_mismatch');
    const exists=await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_ux_config'",{});
    const before=exists?await db.get('SELECT * FROM dot_bridge_ux_config WHERE singleton=1',{}):null;
    if(before&&(!bindingMatches(before,config)||![0,1].includes(before.enabled)||(before.topic_activation_at!==null&&!positive(before.topic_activation_at))))return fail('existing_binding_mismatch');
    const me=await api.getMe();if(me?.id!==config.bot_id||me.is_bot!==true)return fail('bot_identity_changed');
    if(!bindingMatches(await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{}),config))return fail('management_binding_mismatch');
    for(const table of UX_SCHEMA)await db.run(table.sql,{});
    await db.run('INSERT OR IGNORE INTO dot_bridge_ux_config (singleton,owner_id,bot_id,chat_id,sender_id,enabled) VALUES (1,:owner,:bot,:chat,:sender,0)',{':owner':config.owner_id,':bot':config.bot_id,':chat':config.chat_id,':sender':config.sender_id});
    if(!bindingMatches(await db.get('SELECT * FROM dot_bridge_ux_config WHERE singleton=1',{}),config))return fail('existing_binding_mismatch');
    await assertUxSchema(db);return {ok:true,version:2};
  } catch(error) { return fail(error?.message==='existing_schema_mismatch'?'existing_schema_mismatch':'ux_initialization_outcome_uncertain'); }
}

export function createUxStorage({db,now=Date.now}) {
  const readAttempt = attemptKey => db.get('SELECT * FROM dot_bridge_attempts WHERE attempt_key=:key',{':key':attemptKey});
  const readMetadata = attemptKey => db.get('SELECT * FROM dot_bridge_ux_attempts WHERE attempt_key=:key',{':key':attemptKey});
  return {
    /** Internal reservation only; the primary existing attempt key owns sends. */
    async reserveAttempt(input) {
      const required=['attempt_key','kind','owner_id','payload_sha256','route','content_kind','question_id'];
      const optional=['primary_text_sha256','choice_authority','completion_target'];
      if(!record(input)||Object.keys(input).some(k=>![...required,...optional].includes(k))||required.some(k=>!own(input,k))||!['reply','complete','notify'].includes(input.kind)||!validAttemptKey(input.attempt_key,input.kind)||!hash(input.payload_sha256)||!validateRoute(input.route)||!['plain','rich'].includes(input.content_kind)||!(input.question_id===null||key(input.question_id))||(own(input,'primary_text_sha256')&&!hash(input.primary_text_sha256))||(own(input,'choice_authority')&&input.kind==='notify')||(own(input,'completion_target')&&(!input.choice_authority||input.kind!=='complete'||!positive(input.completion_target)))||(input.choice_authority&&input.kind==='complete'&&!positive(input.completion_target)))throw Error('invalid_ux_attempt');
      const config=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
      if(!validBinding(config)||config.owner_id!==input.owner_id)throw Error('management_binding_mismatch');
      const fence=choiceReservationFence(input.choice_authority,config,input.kind,input.completion_target);
      const questionFence=input.question_id===null?'':' AND EXISTS (SELECT 1 FROM dot_bridge_ux_config WHERE singleton=1 AND owner_id=:qa_owner AND bot_id=:qa_bot AND chat_id=:qa_chat AND sender_id=:qa_sender AND enabled=1 AND question_admission_enabled=1)';
      const questionParams=input.question_id===null?{}:{':qa_owner':config.owner_id,':qa_bot':config.bot_id,':qa_chat':config.chat_id,':qa_sender':config.sender_id};
      const params={':key':input.attempt_key,':hash':input.payload_sha256,':route':canonicalJson(input.route),':content':input.content_kind,':question':input.question_id};
      await db.run(`INSERT OR IGNORE INTO dot_bridge_ux_attempts (attempt_key,payload_version,payload_sha256,route_json,content_kind,question_id)
        SELECT :key,2,:hash,:route,:content,:question WHERE NOT EXISTS (SELECT 1 FROM dot_bridge_attempts WHERE attempt_key=:key)${fence.sql}${questionFence}`,{...params,...fence.params,...questionParams});
      const metadata=await readMetadata(input.attempt_key);
      if(!metadata)throw Error(input.choice_authority?'verified_route_required':'ux_attempt_version_conflict');
      if(metadata.payload_version!==2||metadata.payload_sha256!==input.payload_sha256||metadata.route_json!==params[':route']||metadata.content_kind!==input.content_kind||metadata.question_id!==input.question_id)throw Error('ux_attempt_payload_conflict');
      const result=await db.run(`INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at)
        SELECT :key,:kind,:owner,:primary_hash,'sending',:at WHERE EXISTS (SELECT 1 FROM dot_bridge_ux_attempts WHERE attempt_key=:key AND payload_version=2 AND payload_sha256=:hash AND route_json=:route AND content_kind=:content AND question_id IS :question)${fence.sql}${questionFence}`,{...params,...questionParams,':kind':input.kind,':owner':input.owner_id,':primary_hash':input.primary_text_sha256??input.payload_sha256,':at':now(),...fence.params});
      const stored=await readAttempt(input.attempt_key);
      if(!stored&&input.choice_authority)throw Error('verified_route_required');
      if(!stored||stored.owner_id!==input.owner_id||stored.kind!==input.kind||stored.text_hash!==(input.primary_text_sha256??input.payload_sha256))throw Error('ux_attempt_version_conflict');
      return {reserved:Number(result.rowsAffected)===1,attempt:stored};
    },
    /** Caller verifies token/option authority first. One guarded row write owns
     * acceptance AND durable pending delivery evidence before any queue insert. */
    async acceptQuestion(envelope,binding) {
      if(!validateRelayV2(envelope)||!envelope.choice)return false;
      const size = text => { let n=0; for(const c of text) { const p=c.codePointAt(0);n+=p<128?1:p<2048?2:p<65536?3:4; } return n; };
      if(size(canonicalJson(relayIdentity(envelope)))>65280||size(JSON.stringify(envelope))>65536)return false;
      const {update,route,choice}=envelope,source=choice.answer_kind==='button'?update.callback_query:update.message;
      const message=choice.answer_kind==='button'?source.message:source;
      if(source.from?.id!==binding.sender_id||binding.sender_id!==binding.chat_id||message.chat?.id!==binding.chat_id||message.chat?.type!=='private')return false;
      const row=await db.get('SELECT * FROM dot_bridge_questions WHERE question_id=:id',{':id':choice.question_id});
      if(!row||!bindingMatches(row,binding)||row.question_message_id!==choice.question_message_id||row.question_message_date!==choice.question_message_date||row.question_plain!==choice.question_plain||row.route_json!==canonicalJson(route))return false;
      const result=await db.run(`UPDATE dot_bridge_questions SET state='accepted',accepted_update_id=:update,accepted_raw_update_json=:raw,accepted_choice_json=:choice,accepted_at=:at
        WHERE question_id=:id AND state='open' AND expires_at>:at AND accepted_update_id IS NULL AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND route_json=:route AND question_message_id=:message AND question_message_date=:date AND payload_sha256=:hash AND payload_json=:question_payload AND question_plain=:plain
        AND EXISTS (SELECT 1 FROM dot_bridge_attempts a JOIN dot_bridge_ux_attempts u ON u.attempt_key=a.attempt_key WHERE a.attempt_key=:attempt AND a.kind='reply' AND a.owner_id=:owner AND a.state='sent' AND a.telegram_message_id=:message AND a.text_hash=:hash AND u.payload_version=2 AND u.payload_sha256=:hash AND u.route_json=:route AND u.question_id=:id)
        AND length(CAST(:payload AS BLOB)) <= 65280 AND length(CAST(:envelope AS BLOB)) <= 65536
        AND NOT EXISTS (SELECT 1 FROM dot_bridge_ux_inbox WHERE update_id=:update)
        AND NOT EXISTS (SELECT 1 FROM dot_bridge_inbox WHERE update_id=:update)
        AND EXISTS (SELECT 1 FROM dot_bridge_ingress_control WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND accept_after<=:source_date)
        AND EXISTS (SELECT 1 FROM dot_bridge_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1)
        AND EXISTS (SELECT 1 FROM dot_bridge_ux_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender AND enabled=1)
        AND (:thread IS NULL OR EXISTS (SELECT 1 FROM dot_bridge_topics WHERE thread_id=:thread AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND state='open'))
        AND (:token IS NULL OR EXISTS (SELECT 1 FROM dot_bridge_question_options WHERE question_id=:id AND token=:token AND option_id=:option AND option_label=:label))`,{':hash':row.payload_sha256,':question_payload':row.payload_json,':plain':choice.question_plain,':attempt':'reply:'+row.request_key,':envelope':JSON.stringify(envelope),':source_date':choice.answer_kind==='button'?choice.question_message_date:update.message.date,':thread':route.kind==='topic'?route.thread_id:null,':token':choice.answer_kind==='button'?source.data:null,':option':choice.option_id,':label':choice.option_label,':payload':canonicalJson(relayIdentity(envelope)),':id':choice.question_id,':update':update.update_id,':raw':JSON.stringify(update),':choice':canonicalJson(choice),':at':now(),':owner':binding.owner_id,':bot':binding.bot_id,':chat':binding.chat_id,':sender':binding.sender_id,':route':canonicalJson(route),':message':choice.question_message_id,':date':choice.question_message_date});
      return Number(result.rowsAffected)===1;
    },
    async reconcileAcceptedQuestions(binding) {
      const rows=await db.all("SELECT * FROM dot_bridge_questions WHERE state='accepted' AND inbox_reconciled_at IS NULL AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender ORDER BY accepted_at,question_id LIMIT 10",{':owner':binding.owner_id,':bot':binding.bot_id,':chat':binding.chat_id,':sender':binding.sender_id});
      let count=0;
      for(const row of rows) {
        const envelope={v:2,update:JSON.parse(row.accepted_raw_update_json),route:JSON.parse(row.route_json),choice:JSON.parse(row.accepted_choice_json),issued_at:Math.floor(now()/1000)};
        const payload=canonicalJson(relayIdentity(envelope)),digest=await relayPayloadSha256(envelope);
        await db.run("INSERT OR IGNORE INTO dot_bridge_ux_inbox (update_id,payload_json,payload_sha256,state,created_at) VALUES (:id,:payload,:hash,'pending',:at)",{':id':row.accepted_update_id,':payload':payload,':hash':digest,':at':row.accepted_at});
        const saved=await db.get('SELECT * FROM dot_bridge_ux_inbox WHERE update_id=:id',{':id':row.accepted_update_id});
        if(!saved||saved.payload_json!==payload||saved.payload_sha256!==digest)throw Error('ux_inbox_payload_conflict');
        const result=await db.run("UPDATE dot_bridge_questions SET inbox_reconciled_at=:at WHERE question_id=:id AND state='accepted' AND accepted_update_id=:update AND accepted_raw_update_json=:raw AND accepted_choice_json=:choice AND inbox_reconciled_at IS NULL",{':at':now(),':id':row.question_id,':update':row.accepted_update_id,':raw':row.accepted_raw_update_json,':choice':row.accepted_choice_json});
        count+=Number(result.rowsAffected)===1?1:0;
      }
      return count;
    },
  };
}

/** Constant SQL and bound snapshots close the final choice reservation race.
 * No new primary may be reserved after any accepted/confirmed authority changes. */
function choiceReservationFence(authority,binding,kind,completionTarget) {
  if(authority===undefined)return {sql:'',params:{}};
  if(!exact(authority,['route','question','inbox']))throw Error('invalid_ux_attempt');
  const {question:q,inbox:i,route}=authority;
  if(!record(q)||!record(i)||!validateRoute(route)||!bindingMatches(q,binding)||q.state!=='accepted'||q.accepted_update_id!==i.update_id||q.route_json!==canonicalJson(route)||!hash(i.payload_sha256))throw Error('verified_route_required');
  const accepted=JSON.parse(q.accepted_raw_update_json),choice=JSON.parse(q.accepted_choice_json),payload=JSON.parse(q.payload_json);
  const params={':ca_content':payload.content.kind,':ca_token':choice.answer_kind==='button'?accepted.callback_query.data:null,':ca_option':choice.option_id,':ca_label':choice.option_label,':ca_id':q.question_id,':ca_update':q.accepted_update_id,':ca_raw':q.accepted_raw_update_json,':ca_choice':q.accepted_choice_json,':ca_inbox':i.payload_json,':ca_inbox_hash':i.payload_sha256,':ca_route':q.route_json,':ca_payload':q.payload_json,':ca_hash':q.payload_sha256,':ca_message':q.question_message_id,':ca_date':q.question_message_date,':ca_plain':q.question_plain,':ca_request':q.request_key,':ca_attempt':'reply:'+q.request_key,':ca_owner':binding.owner_id,':ca_bot':binding.bot_id,':ca_chat':binding.chat_id,':ca_sender':binding.sender_id,':ca_thread':route.kind==='topic'?route.thread_id:null};
  if(kind==='complete'){params[':ca_answer_attempt']='reply:'+binding.bot_id+':'+q.accepted_update_id;params[':ca_completion_target']=completionTarget;}
  const completionFence=kind==='complete'?` AND EXISTS (SELECT 1 FROM dot_bridge_attempts answer JOIN dot_bridge_ux_attempts metadata ON metadata.attempt_key=answer.attempt_key WHERE answer.attempt_key=:ca_answer_attempt AND answer.owner_id=:ca_owner AND answer.kind='reply' AND answer.state='sent' AND answer.telegram_message_id=:ca_completion_target AND answer.telegram_message_id<>:ca_message AND metadata.payload_version=2 AND metadata.route_json=:ca_route AND metadata.question_id IS NULL)`:'';
  return {params,sql:completionFence+` AND EXISTS (SELECT 1 FROM dot_bridge_questions q JOIN dot_bridge_ux_inbox i ON i.update_id=q.accepted_update_id JOIN dot_bridge_attempts a ON a.attempt_key=:ca_attempt JOIN dot_bridge_ux_attempts u ON u.attempt_key=a.attempt_key
    WHERE q.question_id=:ca_id AND q.state='accepted' AND q.owner_id=:ca_owner AND q.bot_id=:ca_bot AND q.chat_id=:ca_chat AND q.sender_id=:ca_sender AND q.accepted_update_id=:ca_update AND q.accepted_raw_update_json=:ca_raw AND q.accepted_choice_json=:ca_choice AND q.route_json=:ca_route AND q.payload_json=:ca_payload AND q.payload_sha256=:ca_hash AND q.question_message_id=:ca_message AND q.question_message_date=:ca_date AND q.question_plain=:ca_plain AND q.request_key=:ca_request
    AND i.update_id=:ca_update AND i.payload_json=:ca_inbox AND i.payload_sha256=:ca_inbox_hash
    AND a.owner_id=:ca_owner AND a.kind='reply' AND a.state='sent' AND a.telegram_message_id=:ca_message AND a.text_hash=:ca_hash AND u.payload_version=2 AND u.payload_sha256=:ca_hash AND u.route_json=:ca_route AND u.question_id=:ca_id AND u.content_kind=:ca_content
    AND (:ca_token IS NULL OR EXISTS (SELECT 1 FROM dot_bridge_question_options WHERE token=:ca_token AND question_id=:ca_id AND option_id=:ca_option AND option_label=:ca_label))
    AND EXISTS (SELECT 1 FROM dot_bridge_config WHERE singleton=1 AND owner_id=:ca_owner AND bot_id=:ca_bot AND chat_id=:ca_chat AND sender_id=:ca_sender AND enabled=1)
    AND EXISTS (SELECT 1 FROM dot_bridge_ux_config WHERE singleton=1 AND owner_id=:ca_owner AND bot_id=:ca_bot AND chat_id=:ca_chat AND sender_id=:ca_sender AND enabled=1)
    AND (:ca_thread IS NULL OR EXISTS (SELECT 1 FROM dot_bridge_topics WHERE thread_id=:ca_thread AND owner_id=:ca_owner AND bot_id=:ca_bot AND chat_id=:ca_chat AND state='open')))`};
}
