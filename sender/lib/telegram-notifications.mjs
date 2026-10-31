import {contentSchema,uxSchemaDefs} from './ux-tool-schemas.mjs';
/** Standalone owner-pinned notifications to the immutable verified owner chat only. */
import { validateContent } from '../serverless/tgcloud/lib/ux-contract.js';
import { createHash } from 'node:crypto';
import { telegramApi, telegramBotIdentity, TelegramError } from './telegram.mjs';

const keySchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Stable innocuous identifier for this notification. Reuse the exact key and text to inspect an attempt; never choose a new key to retry an uncertain or rejected send. Do not include personal data.' };
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
export const notificationTools = [
  { name: 'telegram_send_owner_message', description: 'Send one ordinary standalone task reminder, status or result to the existing verified owner private Telegram chat, under the owner’s bounded standing permission. No incoming message or receipt is needed. Cannot choose a recipient. Use legacy plain text (maximum 4000 characters) or readiness-gated bounded native Content. Optional opaque topic_key resolves only through the fixed native registry; no thread ID selector. Preserve notification_key across retries: a durable outbox locks all attempted sends, including rejected or ambiguous outcomes; never change key to resend. No sensitive disclosure or consequential approval is granted by this tool. Obtain any required consequential approval in the original dot chat.', inputSchema: {$defs:uxSchemaDefs,...object({ notification_key: keySchema, text: { type: 'string', minLength: 1, maxLength: 4000 },content:contentSchema,topic_key:keySchema },['notification_key']),oneOf:[{required:['text'],not:{anyOf:[{required:['content']},{required:['topic_key']}]}},{required:['content'],not:{required:['text']}}]}, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
  { name: 'telegram_owner_message_status', description: 'Read local standalone-send availability, attempt count, and optionally the durable outcome for one notification_key. Does not contact Telegram, send, reset or retry. Returns no message contents, credentials or destination IDs. A sent outcome means Telegram accepted the message, not that the owner read it.', inputSchema: object({ notification_key: keySchema }, []), annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
];
export function validNotificationArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  const keys = Object.keys(args);
  const validKey = typeof args.notification_key === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(args.notification_key);
  if (name === 'telegram_owner_message_status') return keys.length === 0 || (keys.length === 1 && validKey);
  if(name==='telegram_send_owner_message'&&Object.hasOwn(args,'content'))return validKey&&keys.every(k=>['notification_key','content','topic_key'].includes(k))&&validateContent(args.content)&&(!Object.hasOwn(args,'topic_key')||typeof args.topic_key==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(args.topic_key));
  return name === 'telegram_send_owner_message' && keys.length === 2 && validKey && typeof args.text === 'string' && args.text.trim().length > 0 && args.text.length <= 4000;
}
const hash = value => createHash('sha256').update(value).digest('hex');
const positive = value => Number.isSafeInteger(value) && value > 0;
const fail = code => ({ ok: false, code, automatic_retry_allowed: false });
const outcome = (row, replayed) => ({ ok: row.state === 'sent', status: row.state === 'sending' ? 'ambiguous' : row.state, telegram_message_id: row.telegram_message_id ?? null, code: row.result_code ?? null, telegram_http_status: row.telegram_http_status ?? null, rejection_reason: row.rejection_reason ?? null, replayed, automatic_retry_allowed: false });
const outbox = (db, userId, key) => db.prepare('SELECT * FROM telegram_owner_outbox WHERE notification_key=? AND user_id=?').bind(key, userId).first();

export async function runNotificationTool(name, args, { db, userId, token, secret, receiverUrl, fetcher = fetch, now = Date.now, runtime = null }) {
  if (!validNotificationArgs(name, args)) return fail('invalid_notification_arguments');
  try {
    const owner = await db.prepare('SELECT user_id FROM probe_owner WHERE singleton=1').first();
    if (!userId || owner?.user_id !== userId) return fail('site_owner_not_bound');
    const bound = await db.prepare('SELECT * FROM telegram_binding WHERE singleton=1 AND user_id=?').bind(userId).first();
    const validBinding = !!bound && positive(bound.bot_id) && positive(bound.chat_id) && bound.chat_id === bound.sender_id;
    const secretReady = typeof secret === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(secret.trim());
    const tokenReady = typeof token === 'string' && /^[0-9]{1,20}:[A-Za-z0-9_-]{20,200}$/.test(token.trim());
    const config = await db.prepare('SELECT receiver_url,secret_hash FROM telegram_bridge_config WHERE singleton=1 AND user_id=?').bind(userId).first();
    const active = !!config && secretReady && typeof receiverUrl === 'string' && config.receiver_url === receiverUrl && config.secret_hash === hash(secret.trim());
    if (name === 'telegram_owner_message_status') {
      const count = await db.prepare('SELECT COUNT(*) count FROM telegram_owner_outbox WHERE user_id=?').bind(userId).first();
      const row = args.notification_key ? await outbox(db, userId, args.notification_key) : null;
      const remote = runtime ? await runtime.status({db,userId,notification_key:args.notification_key}) : null;
      if(remote?.ok===false&&!row)return {...remote,standalone_send_available:false,owner_verified:validBinding,bridge_active:active,telegram_contacted:false};
      if(remote?.remote_owned)return {standalone_send_available:validBinding&&tokenReady&&active,owner_verified:validBinding,bridge_active:active,...remote,attempt_count:Number(count?.count??0)+Number(remote.attempt_count??0),telegram_contacted:false};
      return { ok: true, standalone_send_available: validBinding && tokenReady && active, owner_verified: validBinding, bridge_active: active, attempt_count: Number(count?.count ?? 0)+Number(remote?.attempt_count??0), telegram_contacted: false, ...(args.notification_key ? { found: !!row, outcome: row ? outcome(row, true) : null } : {}) };
    }
    if (!validBinding) return fail('chat_not_bound');
    const rich=Object.hasOwn(args,'content');
    const textHash = rich?null:hash(args.text);
    const prior = await outbox(db, userId, args.notification_key);
    if (prior) return prior.text_hash === textHash ? outcome(prior, true) : fail('notification_key_content_mismatch');
    if (!active) return fail('bridge_not_active');
    if(runtime){const remote=await runtime.route('notify',args,{db,userId,bound,now});if(remote.handled)return remote.result;}
    if (rich) return fail('native_ux_route_required');
    if (!tokenReady) return fail('token_missing_or_invalid');
    token = token.trim();
    const bot = await telegramBotIdentity(token, fetcher);
    if (bot.id !== bound.bot_id) return fail('bot_identity_changed');
    // This unique durable reservation is the authority to attempt exactly one
    // send. A crash before/after the request stays locked; no timed lease retry.
    const inserted = await db.prepare("INSERT OR IGNORE INTO telegram_owner_outbox (notification_key,user_id,bot_id,chat_id,text_hash,state,attempted_at) VALUES (?,?,?,?,?,'sending',?)").bind(args.notification_key, userId, bound.bot_id, bound.chat_id, textHash, new Date(now()).toISOString()).run();
    if (Number(inserted.meta?.changes) !== 1) {
      const saved = await outbox(db, userId, args.notification_key);
      return saved?.text_hash === textHash ? outcome(saved, true) : fail('notification_key_content_mismatch');
    }
    let state = 'ambiguous', messageId = null, code = 'telegram_response_uncertain', httpStatus = null, rejectionReason = null;
    try {
      const sent = await telegramApi(token, 'sendMessage', { chat_id: bound.chat_id, text: args.text, link_preview_options: { is_disabled: true } }, fetcher);
      if (positive(sent?.message_id) && sent.chat?.type === 'private' && sent.chat.id === bound.chat_id && sent.text === args.text) { state = 'sent'; messageId = sent.message_id; code = null; }
    } catch (error) {
      code = error instanceof TelegramError ? error.code : 'telegram_network_uncertain';
      state = ['telegram_auth_failed', 'telegram_conflict', 'telegram_rate_limited', 'telegram_rejected', 'token_format_invalid', 'token_missing'].includes(code) ? 'rejected' : 'ambiguous';
      if (error instanceof TelegramError) { httpStatus = error.httpStatus; rejectionReason = error.rejectionReason; }
    }
    try {
      await db.prepare('UPDATE telegram_owner_outbox SET state=?,telegram_message_id=?,result_code=?,telegram_http_status=?,rejection_reason=? WHERE notification_key=? AND user_id=?').bind(state, messageId, code, httpStatus, rejectionReason, args.notification_key, userId).run();
    } catch { return { ...fail('send_outcome_storage_uncertain'), status: 'ambiguous' }; }
    return outcome({ state, telegram_message_id: messageId, result_code: code, telegram_http_status: httpStatus, rejection_reason: rejectionReason }, false);
  } catch (error) { return fail(error instanceof TelegramError ? error.code : 'notification_storage_unavailable'); }
}
