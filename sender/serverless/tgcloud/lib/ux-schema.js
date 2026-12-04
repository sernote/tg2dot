/** Additive UX storage only. No activation, sends, subscriptions or dynamic SQL.
 * Helpers accept internally verified inputs, not raw public tool arguments.
 * SDK get/run statements are individually atomic; no transaction API is assumed.
 */
import { APPROVAL_SCHEMA } from './approvals.js';
import { STATUS_SCHEMA } from './ux-status.js';
import { SCHEMA, INBOX_SCHEMA, INGRESS_CONTROL_SCHEMA, RELAY_SCHEMA } from './schema-init.js';
import { canonicalJson, validateRoute } from './ux-contract.js';

export const UX_SCHEMA = Object.freeze([
  { name: 'dot_bridge_ux_config', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_ux_config (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
    bot_id INTEGER NOT NULL CHECK (bot_id > 0),
    chat_id INTEGER NOT NULL CHECK (chat_id > 0),
    sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    topic_activation_at INTEGER CHECK (topic_activation_at > 0)
  )` },
  { name: 'dot_bridge_ux_attempts', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_ux_attempts (
    attempt_key TEXT PRIMARY KEY NOT NULL,
    payload_version INTEGER NOT NULL CHECK (payload_version = 2),
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
    route_json TEXT NOT NULL,
    content_kind TEXT NOT NULL CHECK (content_kind IN ('plain', 'rich'))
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
    topic_brief TEXT CHECK (topic_brief IS NULL OR length(topic_brief) BETWEEN 1 AND 320),
    state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'deleted')),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at > 0),
    lifecycle_message_id INTEGER NOT NULL CHECK (lifecycle_message_id > 0),
    name_updated_at INTEGER NOT NULL CHECK (name_updated_at > 0),
    name_message_id INTEGER NOT NULL CHECK (name_message_id > 0)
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
  APPROVAL_SCHEMA,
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
      const required=['attempt_key','kind','owner_id','payload_sha256','route','content_kind'];
      const optional=['primary_text_sha256'];
      if(!record(input)||Object.keys(input).some(k=>![...required,...optional].includes(k))||required.some(k=>!own(input,k))||!['reply','complete','notify'].includes(input.kind)||!validAttemptKey(input.attempt_key,input.kind)||!hash(input.payload_sha256)||!validateRoute(input.route)||!['plain','rich'].includes(input.content_kind)||(own(input,'primary_text_sha256')&&!hash(input.primary_text_sha256)))throw Error('invalid_ux_attempt');
      const config=await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1',{});
      if(!validBinding(config)||config.owner_id!==input.owner_id)throw Error('management_binding_mismatch');
      const params={':key':input.attempt_key,':hash':input.payload_sha256,':route':canonicalJson(input.route),':content':input.content_kind};
      await db.run(`INSERT OR IGNORE INTO dot_bridge_ux_attempts (attempt_key,payload_version,payload_sha256,route_json,content_kind)
        SELECT :key,2,:hash,:route,:content WHERE NOT EXISTS (SELECT 1 FROM dot_bridge_attempts WHERE attempt_key=:key)`,params);
      const metadata=await readMetadata(input.attempt_key);
      if(!metadata)throw Error('ux_attempt_version_conflict');
      if(metadata.payload_version!==2||metadata.payload_sha256!==input.payload_sha256||metadata.route_json!==params[':route']||metadata.content_kind!==input.content_kind)throw Error('ux_attempt_payload_conflict');
      const result=await db.run(`INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at)
        SELECT :key,:kind,:owner,:primary_hash,'sending',:at WHERE EXISTS (SELECT 1 FROM dot_bridge_ux_attempts WHERE attempt_key=:key AND payload_version=2 AND payload_sha256=:hash AND route_json=:route AND content_kind=:content)`,{...params,':kind':input.kind,':owner':input.owner_id,':primary_hash':input.primary_text_sha256??input.payload_sha256,':at':now()});
      const stored=await readAttempt(input.attempt_key);
      if(!stored||stored.owner_id!==input.owner_id||stored.kind!==input.kind||stored.text_hash!==(input.primary_text_sha256??input.payload_sha256))throw Error('ux_attempt_version_conflict');
      return {reserved:Number(result.rowsAffected)===1,attempt:stored};
    },
  };
}
