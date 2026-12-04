/** Additive, fixed bootstrap only. No dynamic SQL, deploy, webhook or token. */
export const SCHEMA = Object.freeze([
  { name: 'dot_bridge_config', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_config (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
    bot_id INTEGER NOT NULL CHECK (bot_id > 0),
    chat_id INTEGER NOT NULL CHECK (chat_id > 0),
    sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
  )` },
  { name: 'dot_bridge_attempts', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_attempts (
    attempt_key TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('reply', 'complete', 'notify')),
    owner_id TEXT NOT NULL,
    text_hash TEXT NOT NULL CHECK (length(text_hash) = 64),
    state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'rejected', 'ambiguous')),
    attempted_at INTEGER NOT NULL,
    telegram_message_id INTEGER,
    result_code TEXT,
    telegram_http_status INTEGER,
    rejection_reason TEXT
  )` },
  { name: 'dot_bridge_progress', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_progress (
    event_key TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL,
    began_at INTEGER NOT NULL,
    reaction_state TEXT NOT NULL CHECK (reaction_state IN ('sending', 'sent', 'rejected', 'ambiguous')),
    draft_state TEXT NOT NULL CHECK (draft_state IN ('not_started', 'sending', 'sent', 'rejected', 'ambiguous')),
    last_draft_at INTEGER NOT NULL,
    last_draft_text TEXT NOT NULL DEFAULT ''
  )` },
  { name: 'dot_bridge_operations', sql: `CREATE TABLE IF NOT EXISTS dot_bridge_operations (
    event_key TEXT PRIMARY KEY NOT NULL,
    holder TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )` },
]);
const normalizeSql = value => value.replace(/\bIF\s+NOT\s+EXISTS\s+/gi, '').replace(/\s+/g, ' ').trim().replace(/;$/, '').toLowerCase();
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
const positive = value => Number.isSafeInteger(value) && value > 0;
const fail = code => ({ ok: false, code, automatic_retry_allowed: false });
const bindingKeys = ['owner_id', 'bot_id', 'chat_id', 'sender_id'];
function managementContext(ctx, binding) {
  return exact(ctx, ['contract', 'owner_id', 'bot_id']) && ctx.contract === 'dot-bridge-management-v1' && ctx.owner_id === binding.owner_id && ctx.bot_id === binding.bot_id;
}
async function inspectSchema(db, requireAll = false) {
  for (const table of SCHEMA) {
    const row = await db.get('SELECT type,sql FROM sqlite_master WHERE name=:name', { ':name': table.name });
    if (!row) { if (requireAll) return false; continue; }
    if (row.type !== 'table' || typeof row.sql !== 'string' || normalizeSql(row.sql) !== normalizeSql(table.sql)) return false;
  }
  return true;
}
async function matchingBot(api, botId) {
  const me = await api.getMe();
  return positive(me?.id) && me.is_bot === true && me.id === botId;
}

export function createInitializer({ db, api }) {
  return async function initialize(input, ctx) {
    if (!exact(input, bindingKeys) || typeof input.owner_id !== 'string' || !input.owner_id || !positive(input.bot_id) || !positive(input.chat_id) || input.chat_id !== input.sender_id || !managementContext(ctx, input)) return fail('invalid_initialization_contract');
    try {
      // Inspect every existing table first. Do not partially add a fresh schema
      // over a known incompatible one, and never rewrite an existing binding.
      if (!await inspectSchema(db)) return fail('existing_schema_mismatch');
      const configTable = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_config'", {});
      const before = configTable ? await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1', {}) : null;
      if (before && bindingKeys.some(key => before[key] !== input[key])) return fail('existing_binding_mismatch');
      if (!await matchingBot(api, input.bot_id)) return fail('bot_identity_changed');
      for (const table of SCHEMA) await db.run(table.sql, {});
      await db.run('INSERT OR IGNORE INTO dot_bridge_config (singleton,owner_id,bot_id,chat_id,sender_id,enabled) VALUES (1,:owner,:bot,:chat,:sender,0)', { ':owner': input.owner_id, ':bot': input.bot_id, ':chat': input.chat_id, ':sender': input.sender_id });
      const stored = await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1', {});
      if (!stored || bindingKeys.some(key => stored[key] !== input[key])) return fail('existing_binding_mismatch');
      if (![0, 1].includes(stored.enabled) || !await inspectSchema(db, true)) return fail('existing_schema_mismatch');
      return { ok: true, initialized: true, already_initialized: !!before, enabled: stored.enabled === 1, table_count: SCHEMA.length, telegram_contacted: true, telegram_message_sent: false };
    } catch { return fail('initialization_outcome_uncertain'); }
  };
}

export function createSetEnabled({ db, api }) {
  return async function setEnabled(input, ctx) {
    if (!exact(input, ['enabled']) || ![0, 1].includes(input.enabled)) return fail('invalid_activation_contract');
    try {
      const config = await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1', {});
      if (!config || !managementContext(ctx, config)) return fail('management_binding_mismatch');
      // Disable is purely local and still available when Telegram is unavailable.
      if (input.enabled === 1 && (!await inspectSchema(db, true) || !await matchingBot(api, config.bot_id))) return fail('activation_verification_failed');
      await db.run('UPDATE dot_bridge_config SET enabled=:enabled WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND sender_id=:sender', { ':enabled': input.enabled, ':owner': config.owner_id, ':bot': config.bot_id, ':chat': config.chat_id, ':sender': config.sender_id });
      const stored = await db.get('SELECT * FROM dot_bridge_config WHERE singleton=1', {});
      if (!stored || bindingKeys.some(key => stored[key] !== config[key]) || stored.enabled !== input.enabled) return fail('activation_outcome_uncertain');
      return { ok: true, enabled: stored.enabled === 1, telegram_contacted: input.enabled === 1, telegram_message_sent: false, durable_attempts_preserved: true };
    } catch { return fail('activation_outcome_uncertain'); }
  };
}

// Frozen additive transport schemas, shared without importing runtime handlers.
export const INBOX_SCHEMA = `CREATE TABLE IF NOT EXISTS dot_bridge_inbox (
  update_id INTEGER PRIMARY KEY NOT NULL CHECK (update_id >= 0),
  message_id INTEGER NOT NULL CHECK (message_id > 0),
  message_date INTEGER NOT NULL CHECK (message_date > 0),
  payload_json TEXT NOT NULL CHECK (length(CAST(payload_json AS BLOB)) <= 65280),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  state TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'rejected')),
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  relay_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (relay_attempt_count >= 0),
  accepted_at INTEGER,
  rejected_at INTEGER,
  rejection_reason TEXT CHECK (rejection_reason IN ('before_accept_after', 'future_message', 'unsupported_update', 'payload_too_large', 'payload_conflict')),
  CHECK ((state = 'pending' AND accepted_at IS NULL AND rejected_at IS NULL AND rejection_reason IS NULL)
    OR (state = 'accepted' AND accepted_at > 0 AND rejected_at IS NULL AND rejection_reason IS NULL)
    OR (state = 'rejected' AND accepted_at IS NULL AND rejected_at > 0 AND rejection_reason IS NOT NULL))
)`;
export const INGRESS_CONTROL_SCHEMA = `CREATE TABLE IF NOT EXISTS dot_bridge_ingress_control (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
  bot_id INTEGER NOT NULL CHECK (bot_id > 0),
  chat_id INTEGER NOT NULL CHECK (chat_id > 0),
  sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
  accept_after INTEGER NOT NULL CHECK (accept_after > 0),
  last_command_at INTEGER NOT NULL DEFAULT 0,
  last_command_date INTEGER NOT NULL DEFAULT 0,
  last_seen_command_date INTEGER NOT NULL DEFAULT 0
)`;
export const RELAY_SCHEMA = `CREATE TABLE IF NOT EXISTS dot_bridge_relay_config (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
  bot_id INTEGER NOT NULL CHECK (bot_id > 0),
  chat_id INTEGER NOT NULL CHECK (chat_id > 0),
  sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
  relay_key_hex TEXT NOT NULL CHECK (length(relay_key_hex) = 64),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
)`;
