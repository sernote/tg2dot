/** Verified topic lifecycle and admission. Names are display-only, never keys. */
import { assertUxSchema, assertUxConfigSchema } from './ux-schema.js';
import { canonicalJson, validateRoute, validateRelayV2, relayPayloadSha256, validateTopicName } from './ux-contract.js';
const positive = n => Number.isSafeInteger(n) && n > 0;
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const bound = (a, b) => a && ['owner_id', 'bot_id', 'chat_id'].every(k => a[k] === b[k]);
const ownerMessage = (m, c) => record(m) && positive(m.message_id) && positive(m.date) && m.chat?.type === 'private' && m.chat.id === c.chat_id && m.from?.id === c.sender_id && m.from.is_bot === false && !m.sender_chat && !m.is_automatic_forward && !['business_connection_id', 'sender_business_bot', 'edit_date', 'guest_query_id', 'receiver_user', 'ephemeral_message_id', 'direct_messages_topic'].some(key => own(m, key));
async function readUxConfigBinding(db, binding) {
  const exists = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_ux_config'", {});
  if (!exists)
    return null;
  // A disabled partial initialization must not break unrelated v1 work.
  // Its config and persisted cutoff are still trusted only after exact checks.
  await assertUxConfigSchema(db);
  const config = await db.get('SELECT * FROM dot_bridge_ux_config WHERE singleton=1', {});
  // The fixed additive upgrader creates this table before its disabled row.
  // An absent row grants no UX authority and must not interrupt legacy work.
  if (!config) return null;
  if (!bound(config, binding) || config.sender_id !== binding.sender_id || ![0, 1].includes(config.enabled) || (config.topic_activation_at !== null && !positive(config.topic_activation_at)))
    throw Error('ux_binding_mismatch');
  return config;
}
/** A cutoff check needs only the exactly validated fixed-binding singleton.
 * It does not authorize UX operations or require enabled UX tables. */
export async function readTopicActivationAt(db, binding) {
  return (await readUxConfigBinding(db, binding))?.topic_activation_at ?? null;
}
export async function readUxConfig(db, binding, { includeDisabled = false } = {}) {
  const config = await readUxConfigBinding(db, binding);
  if (config?.enabled === 1) await assertUxSchema(db);
  return config?.enabled === 1 || includeDisabled ? config : null;
}
export function admitRoute(message, config, topicState) {
  if (!ownerMessage(message, config))
    throw Error('topic_owner_required');
  if (!own(message, 'message_thread_id') && message.is_topic_message !== true) {
    if (config.topic_activation_at !== null && config.topic_activation_at !== undefined)
      throw Error('topic_route_required');
    return { kind: 'legacy_general' };
  }
  if (!positive(message.message_thread_id) || !bound(topicState, config) || topicState.thread_id !== message.message_thread_id || topicState.state !== 'open')
    throw Error('topic_unavailable');
  return { kind: 'topic', thread_id: topicState.thread_id };
}
const SERVICES = ['forum_topic_created', 'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened'];
export async function applyTopicService(message, config, db) {
  const kinds = SERVICES.filter(k => own(message, k));
  if (!kinds.length)
    return { handled: false };
  if (kinds.length !== 1 || !ownerMessage(message, config) || !positive(message.message_thread_id) || message.text !== undefined || message.caption !== undefined)
    throw Error('invalid_topic_service');
  const kind = kinds[0], value = message[kind];
  if (!record(value))
    throw Error('invalid_topic_service');
  const allowed = kind === 'forum_topic_created' ? ['name', 'icon_color', 'icon_custom_emoji_id', 'is_name_implicit'] : kind === 'forum_topic_edited' ? ['name', 'icon_custom_emoji_id'] : [];
  if ((own(value, 'is_name_implicit') && value.is_name_implicit !== true) || Object.keys(value).some(k => !allowed.includes(k)) || (kind === 'forum_topic_created' && !validateTopicName(value.name)) || (own(value, 'name') && !validateTopicName(value.name)))
    throw Error('invalid_topic_service');
  const params = { ':id': message.message_thread_id, ':owner': config.owner_id, ':bot': config.bot_id, ':chat': config.chat_id, ':at': message.date * 1000, ':message': message.message_id };
  const row = await db.get('SELECT * FROM dot_bridge_topics WHERE thread_id=:id', { ':id': params[':id'] });
  if (kind === 'forum_topic_created') {
    if (row) {
      if (!bound(row, config) || row.state === 'deleted')
        throw Error('topic_identity_conflict');
      // A first-seen ordinary owner message may predate receipt of creation.
      // Binding + thread ID are identity, not an observed creation timestamp.
      // Late creation supplies display metadata only; never changes state or
      // lifecycle order, and cannot roll back a newer rename. Sentinel 1 is
      // only an empty name-order watermark, never routing authority.
      await db.run("UPDATE dot_bridge_topics SET name=:name,name_updated_at=:at,name_message_id=:message WHERE thread_id=:id AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND state!='deleted' AND (name_updated_at<:at OR (name_updated_at=:at AND name_message_id<:message))", { ...params, ':name': value.name });
      return { handled: true };
    }
    await db.run("INSERT OR IGNORE INTO dot_bridge_topics(thread_id,topic_key,owner_id,bot_id,chat_id,name,state,created_at,updated_at,lifecycle_message_id,name_updated_at,name_message_id) SELECT :id,:key,:owner,:bot,:chat,:name,'open',:at,:at,:message,:at,:message WHERE EXISTS (SELECT 1 FROM dot_bridge_ux_config WHERE singleton=1 AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND enabled=1)", { ...params, ':key': 'telegram_topic_' + params[':id'], ':name': value.name });
  }
  else {
    if (!bound(row, config) || row.state === 'deleted')
      throw Error('topic_unavailable');
    // Fixed-chat native order is lexicographic (message.date, message_id).
    // Strict comparison makes exact duplicates no-ops, independent of arrival.
    // Separate name order must never advance/suppress lifecycle evidence;
    // neither order defines the timestamp-based activation cutoff.
    const guard = " WHERE thread_id=:id AND owner_id=:owner AND bot_id=:bot AND chat_id=:chat AND state!='deleted'";
    if (kind === 'forum_topic_edited') {
      if (own(value, 'name')) {
        await db.run('UPDATE dot_bridge_topics SET name=:name,name_updated_at=:at,name_message_id=:message' + guard + ' AND (name_updated_at<:at OR (name_updated_at=:at AND name_message_id<:message))', { ...params, ':name': value.name });
      }
    }
    else {
      await db.run('UPDATE dot_bridge_topics SET state=:state,updated_at=:at,lifecycle_message_id=:message' + guard + ' AND (updated_at<:at OR (updated_at=:at AND lifecycle_message_id<:message))', { ...params, ':state': kind === 'forum_topic_closed' ? 'closed' : 'open' });
    }
  }
  const saved = await db.get('SELECT * FROM dot_bridge_topics WHERE thread_id=:id', { ':id': params[':id'] });
  if (!bound(saved, config))
    throw Error('topic_storage_uncertain');
  return { handled: true };
}
/** Trusted native storage, not caller-supplied timestamps, resolves old general routes. */
export async function admitProofRoute(proof, binding, db, textHash) {
  const config = await readUxConfig(db, binding, { includeDisabled: true });
  if (!config) {
    if (proof.v === 2)
      throw Error('ux_not_active');
    return { kind: 'legacy_general' };
  }
  if (proof.v === 2) {
    if (config.enabled !== 1)
      throw Error('ux_not_active');
    if (!validateRoute(proof.route) || proof.source.kind !== 'message')
      throw Error('unsupported_receipt_source');
    const row = await db.get('SELECT * FROM dot_bridge_ux_inbox WHERE update_id=:id', { ':id': proof.update_id });
    if (!row)
      throw Error('verified_route_required');
    const identity = JSON.parse(row.payload_json), m = identity.update?.message;
    if (identity.v !== 2 || identity.choice !== null || canonicalJson(identity.route) !== canonicalJson(proof.route) || !m || m.message_id !== proof.message_id || m.date !== proof.message_date || await textHash(m.text ?? m.caption ?? '') !== proof.text_sha256)
      throw Error('verified_route_required');
    if (proof.route.kind === 'topic')
      return admitRoute(m, config, await db.get('SELECT * FROM dot_bridge_topics WHERE thread_id=:id', { ':id': proof.route.thread_id }));
    if (config.topic_activation_at !== null && row.created_at >= config.topic_activation_at * 1000)
      throw Error('topic_route_required');
    return proof.route;
  }
  if (config.topic_activation_at === null)
    return { kind: 'legacy_general' };
  const row = await db.get('SELECT * FROM dot_bridge_inbox WHERE update_id=:id', { ':id': proof.update_id });
  if (!row || row.created_at >= config.topic_activation_at * 1000)
    throw Error('verified_historical_route_required');
  const m = JSON.parse(row.payload_json).message;
  if (!ownerMessage(m, binding) || own(m, 'message_thread_id') || m.is_topic_message === true || m.message_id !== proof.message_id || m.date !== proof.message_date || await textHash(m.text ?? m.caption ?? '') !== proof.text_sha256)
    throw Error('verified_historical_route_required');
  return { kind: 'legacy_general' };
}
