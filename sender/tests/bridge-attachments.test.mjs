import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { database } from './helpers/database.mjs';
import { handleMcp } from '../lib/probe.mjs';
const token = '0:' + 'synthetic'.repeat(5), secret = 'synthetic_webhook_secret_0123456789abcdef';
const receiverUrl = 'https://receiver.example.com/telegram/webhook', at = Math.floor(Date.now() / 1000);
function receipt(attachment = {}, changes = {}, signingSecret = secret) {
  const proof = { v: 1, bot_id: 90001, chat_id: 10001, sender_id: 10001, message_id: 701, update_id: 501, received_at: at, attachment: { kind: 'document', file_id: 'fixture_file_abc', file_name: '../../unsafe.txt', mime_type: 'text/plain', ...attachment }, ...changes };
  const encoded = Buffer.from(JSON.stringify(proof)).toString('base64url');
  return encoded + '.' + createHmac('sha256', signingSecret).update('telegram-attachment-receipt-v1.' + encoded).digest('base64url');
}
function fixture(t, options = {}) {
  const f = database(); t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO probe_owner VALUES (1,?)').run('owner-a');
  f.sql.prepare('INSERT INTO telegram_binding VALUES (1,?,?,?,?,?,?,?,?)').run('owner-a', 90001, 10001, 10001, 700, 500, '90001:500', at);
  f.sql.prepare('INSERT INTO telegram_bridge_config VALUES (1,?,?,?,?)').run('owner-a', receiverUrl, createHash('sha256').update(secret).digest('hex'), at);
  const calls = [], bytes = options.bytes ?? Buffer.from('A harmless UTF-8 document\n');
  const fetcher = async (url, init) => {
    calls.push({ url, init }); assert.equal(init.redirect, 'manual');
    if (url.endsWith('/getFile')) {
      assert.equal(JSON.parse(init.body).file_id, 'fixture_file_abc');
      return Response.json({ ok: true, result: { file_id: 'fixture_file_abc', file_path: options.path ?? 'documents/file_1.txt', ...(options.size !== undefined ? { file_size: options.size } : {}) } });
    }
    assert.equal(url, `https://api.telegram.org/file/bot${token}/documents/file_1.txt`);
    assert.equal(init.method, 'GET');
    return options.response ? options.response() : new Response(bytes);
  };
  return { ...f, calls, bytes, call: async (proof = receipt(), extra = {}, user = 'owner-a') => {
    const response = await handleMcp(new Request('https://example.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...(user ? { 'oai-authenticated-user-id': user } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'telegram_read_attachment', arguments: { attachment_receipt: proof, ...extra } } }) }), { DB: f.DB, TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret }, { bridge: { fetcher, receiverUrl } });
    return { status: response.status, body: await response.json() };
  } };
}
test('verified document bytes cross authenticated MCP without exposing the Telegram credential URL', async t => {
  const f = fixture(t), r = await f.call(), result = r.body.result;
  assert.equal(result?.structuredContent?.ok, true);
  const resource = result.content.find(c => c.type === 'resource').resource;
  assert.deepEqual(Buffer.from(resource.blob, 'base64'), f.bytes);
  assert.equal(result.structuredContent.sha256, createHash('sha256').update(f.bytes).digest('hex'));
  assert.equal(result.structuredContent.size_bytes, f.bytes.length);
  assert.equal(result.structuredContent.file_name, 'unsafe.txt');
  assert.equal(f.calls.length, 2);
  assert.ok(!JSON.stringify(r).includes(token)); assert.ok(!JSON.stringify(r).includes(secret)); assert.ok(!JSON.stringify(r).includes('api.telegram.org'));
});
test('photo bytes return genuine image content instead of a caption or URL', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXxkAAAAASUVORK5CYII=', 'base64');
  const f = fixture(t, { bytes: png }), r = await f.call(receipt({ kind: 'photo', mime_type: 'image/png', file_name: 'photo.png' }));
  const image = r.body.result?.content.find(c => c.type === 'image');
  assert.equal(image?.mimeType, 'image/png'); assert.deepEqual(Buffer.from(image.data, 'base64'), png);
  assert.ok(!('data' in r.body.result.structuredContent));
});
test('anonymous, foreign, stale, tampered and arbitrary-selector attachment reads are rejected before network', async t => {
  const f = fixture(t);
  for (const user of [null, 'other']) assert.equal((await f.call(receipt(), {}, user)).status, user ? 403 : 401);
  for (const proof of [receipt({}, { chat_id: 10002 }), receipt({}, { received_at: at - 86401 }), receipt({}, {}, 'wrong_secret'), receipt({ file_id: '../arbitrary' })]) assert.equal((await f.call(proof)).body.result?.structuredContent?.ok, false);
  assert.equal((await f.call(receipt(), { url: 'https://evil.example' })).body.error.code, -32602);
  assert.equal(f.calls.length, 0);
});
test('reported sizes, streamed bytes, unsafe paths, redirects and MIME mismatches fail closed', async t => {
  for (const options of [{ size: 1048577 }, { bytes: Buffer.alloc(1048577) }, { path: '../private/file' }, { path: 'https://evil.example/x' }, { path: 'documents/a%2fb' }, { response: () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }) }, { response: () => new Response('small', { headers: { 'content-length': '1048577' } }) }]) {
    const f = fixture(t, options), r = await f.call(); assert.equal(r.body.result?.structuredContent?.ok, false); assert.ok(f.calls.length <= 2); assert.ok(!JSON.stringify(r).includes(token));
  }
  const f = fixture(t); const r = await f.call(receipt({ kind: 'photo', mime_type: 'image/png' })); assert.equal(r.body.result?.structuredContent?.code, 'attachment_mime_mismatch');
});
test('signed original size over the bridge cap never calls getFile', async t => {
  const f = fixture(t), r = await f.call(receipt({ file_size: 1048577 }));
  assert.equal(r.body.result?.structuredContent?.code, 'attachment_too_large'); assert.equal(f.calls.length, 0);
});
