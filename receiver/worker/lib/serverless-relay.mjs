import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {validateRelayV2,canonicalJson,relayIdentity} from '../../../shared/ux-contract.mjs';
import { normalizeWebhookSecret, validWebhookSecret, validEventId } from './callback.mjs';

const MAX_BODY_BYTES = 65_536;
const MAX_CLOCK_SKEW_SECONDS = 300;
const TERMINAL_REASONS = new Set(['before_accept_after', 'future_message', 'unsupported_update', 'payload_too_large', 'payload_conflict']);
const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function signedAck(envelope, key, rejection) {
  const update=envelope.update;
  const body = JSON.stringify({ ...(envelope.v===2?{v:2}:{}), ok: true, update_id: update.update_id,
    payload_sha256: createHash('sha256').update(envelope.v===2?'dot-serverless-payload-v2.'+canonicalJson(relayIdentity(envelope)):JSON.stringify(update)).digest('hex'),
    ...(rejection ? { accepted: false, rejected: true, reason: rejection } : { accepted: true }) });
  return new Response(body, { headers: { ...headers,
    'X-Dot-Relay-Ack': createHmac('sha256', key).update('dot-serverless-ack-v'+envelope.v+'.' + body).digest('hex') } });
}

async function boundedBody(request) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw { status: 415 };
  if (!request.body) throw { status: 400 };
  const reader = request.body.getReader(), chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { try { await reader.cancel(); } catch { /* Retain the bounded-body failure. */ } throw { status: 413 }; }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

// This helper has no key-export/provisioning surface. Its production route is
// separately compile-time gated in index.js.
export async function handleServerlessRelay(request, env, acceptUpdate, { now = Date.now } = {}) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const secret = normalizeWebhookSecret(env.TELEGRAM_WEBHOOK_SECRET);
  if (!validWebhookSecret(secret)) return json({ error: 'Receiver unavailable' }, 503);
  const supplied = request.headers.get('X-Dot-Relay-Signature');
  if (!supplied || !/^[a-fA-F0-9]{64}$/.test(supplied)) return json({ error: 'Forbidden' }, 403);
  try {
    const body = await boundedBody(request);
    const key = createHmac('sha256', secret).update('dot-serverless-relay-key-v1').digest();
    let envelope;
    try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { return json({ error: 'Invalid relay body' }, 400); }
    const version=envelope?.v===2?2:1;
    const expected=createHmac('sha256',key).update('dot-serverless-relay-v'+version+'.').update(body).digest();
    if(!timingSafeEqual(expected,Buffer.from(supplied,'hex')))return json({error:'Forbidden'},403);
    if (!(version===2 ? validateRelayV2(envelope) : object(envelope) && Object.keys(envelope).length===3 && envelope.v===1 && object(envelope.update))
      || !Number.isSafeInteger(envelope.update.update_id) || envelope.update.update_id < 0
      || !Number.isSafeInteger(envelope.issued_at) || Math.abs(Math.floor(now() / 1000) - envelope.issued_at) > MAX_CLOCK_SKEW_SECONDS) {
      return json({ error: 'Invalid relay body' }, 400);
    }
    // acceptUpdate uses the original fixed-owner/private-chat parser, immutable
    // cutoff, subscription checks, delivery lease, durable outcome and deduplication.
    // Choice support has its own explicit registration gate in the distinct branch.
    const proof={relay_version:version,update_id:envelope.update.update_id,payload_sha256:createHash('sha256').update(version===2?'dot-serverless-payload-v2.'+canonicalJson(relayIdentity(envelope)):JSON.stringify(envelope.update)).digest('hex')};
    const outcome = await acceptUpdate(envelope.update, version===2?envelope:null, proof);
    if ([400, 409, 413, 422].includes(outcome.status) && TERMINAL_REASONS.has(outcome.rejection)) {
      return signedAck(envelope, key, outcome.rejection);
    }
    if (outcome.status !== 200 || !validEventId(outcome.event_id)) {
      const response = json({ error: 'Update not accepted' }, outcome.status === 200 ? 422 : outcome.status);
      if (outcome.retry_after) response.headers.set('Retry-After', String(outcome.retry_after));
      return response;
    }
    // Issuance time can change on retry; the exact parsed Update identity cannot.
    return signedAck(envelope, key);
  } catch (error) { return json({ error: 'Receiver unavailable' }, [400, 413, 415].includes(error?.status) ? error.status : 503); }
}

// Public non-secret transport probes: never read, reflect, log or persist input.
export function handleServerlessProbe(request) {
  if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed' }, 405);
  if (new URL(request.url).pathname === '/bridge/serverless/redirect-probe') {
    return new Response(null, { status: 307, headers: { ...headers, Location: '/bridge/serverless/redirect-target' } });
  }
  return json({ ok: true, marker: 'dot-serverless-redirect-target-v1' });
}
