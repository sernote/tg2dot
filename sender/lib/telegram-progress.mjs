import { statusStorageAvailable, readIndication, retainIndicationHistory, transitionIndication, indicationInterval, indicationLifetime, indicationBudget } from '../serverless/tgcloud/lib/ux-status.js';
import { createHash } from 'node:crypto';
import { telegramApi, telegramBotIdentity, TelegramError } from './telegram.mjs';

// Serialize all mutations for an incoming message. Ephemeral progress cannot race
// a final response, and a completion can only edit a confirmed prior reply.
export async function withBridgeOperation(db, eventKey, operation, now = Date.now) {
  const holder = crypto.randomUUID();
  let locked;
  try {
    locked = await db.prepare('INSERT OR IGNORE INTO telegram_bridge_operation (event_key,holder,expires_at) VALUES (?,?,?)').bind(eventKey, holder, now() + 90_000).run();
  } catch (error) {
    // The insert can commit before its acknowledgement fails. No operation
    // callback has started in this invocation, so only its exact holder may be
    // cleaned up. This is not expiry-based reclamation or downstream recovery.
    // A cleanup failure (or a late unconfirmed insert) remains fenced; callers
    // still receive the acquisition failure and must not infer send authority.
    try { await db.prepare('DELETE FROM telegram_bridge_operation WHERE event_key=? AND holder=?').bind(eventKey, holder).run(); } catch { /* Preserve the acquisition failure; never claim recovery. */ }
    throw error;
  }
  if (Number(locked.meta?.changes) !== 1) return { ok: false, code: 'bridge_operation_in_progress' };
  const current = async () => {
    const row = await db.prepare('SELECT holder,expires_at FROM telegram_bridge_operation WHERE event_key=?').bind(eventKey).first();
    if (row?.holder !== holder) throw Error('operation_lease_lost');
  };
  try { return await operation(current); }
  finally { await db.prepare('DELETE FROM telegram_bridge_operation WHERE event_key=? AND holder=?').bind(eventKey, holder).run(); }
}

// The legacy D1 facade uses positional parameters. Both runtimes execute the
// same fixed lifecycle statements; no caller supplies SQL or a table selector.
function indicationDb(db) {
 const statement=(query,params)=>{
  const values=[];
  const sql=query.replaceAll('dot_bridge_indications','telegram_bridge_indications').replace(/:[a-z_]+/g,key=>{values.push(params[key]);return '?';});
  return db.prepare(sql).bind(...values);
 };
 return {async get(q,p={}){const row=await statement(q,p).first();return row?.sql?{...row,sql:row.sql.replaceAll('telegram_bridge_indications','dot_bridge_indications')}:row;},async run(q,p={}){const r=await statement(q,p).run();return {rowsAffected:Number(r.meta?.changes)};}};
}
export async function finishResponseIndication(db,eventKey,current,now=Date.now) {
 const storage=indicationDb(db);
 if(!await statusStorageAvailable(storage))return;
 await current();
 await retainIndicationHistory(eventKey,await db.prepare('SELECT * FROM telegram_bridge_progress WHERE event_key=?').bind(eventKey).first(),storage);
 await transitionIndication({request_key:eventKey,event:'finish',now:now()},storage);
}

const outcome = (row, replayed) => ({ ok: row.state === 'sent', status: row.state === 'sending' ? 'ambiguous' : row.state, telegram_message_id: row.telegram_message_id, code: row.result_code ?? null, replayed, automatic_retry_allowed: false });
const codeFor = e => e instanceof TelegramError ? e.code : 'telegram_network_uncertain';
const failedState = code => ['telegram_auth_failed','telegram_conflict','telegram_rate_limited','telegram_rejected','token_format_invalid','token_missing'].includes(code) ? 'rejected' : 'ambiguous';

export async function runProgressTool(name, args, ctx) {
  const { db, userId, bound, proof, eventKey, token, fetcher, current, now = Date.now } = ctx;
  const final = await db.prepare('SELECT * FROM telegram_bridge_outbox WHERE event_key=? AND user_id=?').bind(eventKey, userId).first();
  if (name === 'telegram_complete_bridge_request') {
    if (final?.state !== 'sent' || !Number.isSafeInteger(final.telegram_message_id)) return { ok: false, code: 'confirmed_reply_required' };
    const textHash = createHash('sha256').update(args.text).digest('hex');
    const prior = await db.prepare('SELECT * FROM telegram_bridge_completion WHERE event_key=? AND user_id=?').bind(eventKey, userId).first();
    if (prior) return prior.text_hash === textHash ? outcome(prior, true) : { ok: false, code: 'completion_already_attempted_with_other_text' };
    const bot = await telegramBotIdentity(token, fetcher);
    if (bot.id !== bound.bot_id) return { ok: false, code: 'bot_identity_changed' };
    await current();
    await db.prepare("INSERT INTO telegram_bridge_completion (event_key,user_id,text_hash,state,attempted_at,telegram_message_id) VALUES (?,?,?,'sending',?,?)").bind(eventKey, userId, textHash, new Date(now()).toISOString(), final.telegram_message_id).run();
    await finishResponseIndication(db,eventKey,current,now);
    let state = 'ambiguous', code = 'telegram_response_uncertain';
    try {
      await current();
      const sent = await telegramApi(token, 'editMessageText', { chat_id: bound.chat_id, message_id: final.telegram_message_id, text: args.text, link_preview_options: { is_disabled: true } }, fetcher);
      if (sent?.message_id === final.telegram_message_id && sent.chat?.id === bound.chat_id && sent.chat?.type === 'private' && sent.text === args.text) { state = 'sent'; code = null; }
    } catch (e) { code = codeFor(e); state = failedState(code); }
    try { await db.prepare('UPDATE telegram_bridge_completion SET state=?,result_code=? WHERE event_key=? AND user_id=?').bind(state, code, eventKey, userId).run(); }
    catch { return { ok: false, status: 'ambiguous', code: 'edit_outcome_storage_uncertain', automatic_retry_allowed: false }; }
    return outcome({ state, result_code: code, telegram_message_id: final.telegram_message_id }, false);
  }
  const storage=indicationDb(db),bounded=await statusStorageAvailable(storage);
  let progress=await db.prepare('SELECT * FROM telegram_bridge_progress WHERE event_key=? AND user_id=?').bind(eventKey,userId).first();
  if(bounded)await retainIndicationHistory(eventKey,progress,storage);
  const prior=bounded?await readIndication(eventKey,storage):null;
  const kind=args.kind??prior?.kind??'draft';
  if(kind==='typing'&&Object.hasOwn(args,'text'))return {ok:false,code:'invalid_runtime_arguments',automatic_retry_allowed:false};
  const transition=event=>transitionIndication({request_key:eventKey,event,now:now(),kind},storage);
  if(name==='telegram_end_response') {
    if(!bounded)return {ok:false,code:'status_storage_required',automatic_retry_allowed:false};
    await current();const lease=await transition(args.reason==='finished'?'finish':'wait');
    return {ok:true,state:lease.state,generation:lease.generation,telegram_contacted:false};
  }
  if (final) return { ok: false, code: 'response_already_finished' };
  if(kind==='typing'&&!bounded)return {ok:false,code:'status_storage_required',automatic_retry_allowed:false};
  if(prior&&prior.state!=='active')return {ok:false,code:prior.state==='expired'?'response_activity_expired':'response_already_finished'};
  if (name === 'telegram_keep_response_active' && !progress) return { ok: false, code: 'response_not_started' };
  if(progress&&now()>=progress.began_at+1800000) {if(bounded)await transition('refresh');return {ok:false,code:'response_activity_expired'};}
  if(prior&&now()>=prior.expires_at)await transition('refresh');
  if(prior&&prior.kind!==kind)return {ok:false,code:'indicator_kind_mismatch',automatic_retry_allowed:false};
  const budget=()=>indicationBudget(kind,progress.began_at,progress.last_draft_at,now(),prior?.expires_at);
  if (progress && name === 'telegram_begin_response') return { ok: progress.reaction_state === 'sent' && progress.draft_state === 'sent', replayed: true, read_indication: progress.reaction_state, thinking: progress.draft_state, expires_after_seconds: indicationLifetime(kind)/1000, ...budget() };
  if (progress && progress.draft_state !== 'sent') return { ok: false, code: 'draft_outcome_uncertain', thinking: progress.draft_state === 'sending' ? 'ambiguous' : progress.draft_state, automatic_retry_allowed: false };
  const interval=indicationInterval(kind);
  if (progress && now() - progress.last_draft_at < interval) return { ok: true, replayed: true, ...budget() };
  const bot = await telegramBotIdentity(token, fetcher);
  if (bot.id !== bound.bot_id) return { ok: false, code: 'bot_identity_changed' };
  await current();
  const starting = !progress;
  const draftText = Object.hasOwn(args, 'text') ? args.text : (progress?.last_draft_text ?? '');
  const lease=bounded?await transition(starting?'begin':'refresh'):null;
  const active=async()=>{
    await current();if(!lease)return;
    const row=await readIndication(eventKey,storage);
    if(row?.state!=='active'||row.generation!==lease.generation||row.kind!==kind||now()>=row.expires_at||now()>=row.began_at+1800000)throw Error('response_activity_expired');
  };
  if (starting) await db.prepare("INSERT INTO telegram_bridge_progress (event_key,user_id,began_at,reaction_state,draft_state,last_draft_at) VALUES (?,?,?,'sending','not_started',0)").bind(eventKey, userId, now()).run();
  await current();
  const sentAt=now();
  await db.prepare("UPDATE telegram_bridge_progress SET draft_state='sending',last_draft_at=? WHERE event_key=? AND user_id=?").bind(sentAt, eventKey, userId).run();
  const markRead = async () => {
    if (!starting) return progress.reaction_state;
    let state = 'ambiguous';
    try { await active(); if (await telegramApi(token, 'setMessageReaction', { chat_id: bound.chat_id, message_id: proof.message_id, reaction: [{ type: 'emoji', emoji: '👀' }], is_big: false }, fetcher) === true) state = 'sent'; }
    catch (e) { state = failedState(codeFor(e)); }
    await db.prepare('UPDATE telegram_bridge_progress SET reaction_state=? WHERE event_key=? AND user_id=?').bind(state, eventKey, userId).run();
    return state;
  };
  const showThinking = async () => {
    let state = 'ambiguous';
    try {
      await active();
      const method=kind==='typing'?'sendChatAction':'sendMessageDraft';
      const params=kind==='typing'?{chat_id:bound.chat_id,action:'typing'}:{chat_id:bound.chat_id,draft_id:proof.message_id,text:draftText};
      if(await telegramApi(token,method,params,fetcher)===true)state='sent';
    } catch (e) { state = failedState(codeFor(e)); }
    if (state === 'sent') await db.prepare('UPDATE telegram_bridge_progress SET draft_state=?,last_draft_text=? WHERE event_key=? AND user_id=?').bind(state, draftText, eventKey, userId).run();
    else await db.prepare('UPDATE telegram_bridge_progress SET draft_state=? WHERE event_key=? AND user_id=?').bind(state, eventKey, userId).run();
    return state;
  };
  // Hold the operation lock until every started API call settles. Ending the
  // indication later never erases independent ambiguous reaction/draft outcomes.
  const results = await Promise.allSettled([markRead(), showThinking()]);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  const [reactionState, draftState] = results.map(result => result.value);
  return { ok: reactionState === 'sent' && draftState === 'sent', replayed: false, read_indication: reactionState, thinking: draftState, expires_after_seconds: indicationLifetime(kind)/1000, ...indicationBudget(kind,progress?.began_at??sentAt,sentAt,now(),lease?.expires_at) };
}
