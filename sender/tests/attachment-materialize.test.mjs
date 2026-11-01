import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const script = new URL('../scripts/materialize-telegram-attachment.py', import.meta.url).pathname;
function run(dir, bytes, changes = {}) {
  const manifest = { data_base64: bytes.toString('base64'), size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime_type: 'text/plain', ...changes };
  const child = spawnSync('python3', [script, dir], { input: JSON.stringify(manifest) + '\n', encoding: 'utf8' });
  let result; try { result = JSON.parse(child.stdout.trim().split('\n').at(-1)); } catch { result = null; }
  return { status: child.status, result };
}
test('binary materialization verifies exact bytes and safely reuses a content-addressed file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-file-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('Actual file bytes\n'), first = run(dir, bytes);
  assert.equal(first.status, 0); assert.equal(first.result?.ok, true); assert.deepEqual(readFileSync(first.result.path), bytes);
  const again = run(dir, bytes); assert.equal(again.status, 0); assert.equal(again.result.path, first.result.path); assert.equal(readdirSync(dir).length, 1);
});
test('corrupt hashes sizes and unapproved selectors cannot write an attachment', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-file-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const changes of [{ sha256: 'a'.repeat(64) }, { size_bytes: 999 }, { filename: '../../oops' }, { data_base64: '!bad!' }]) assert.notEqual(run(dir, Buffer.from('safe'), changes).status, 0);
  assert.equal(readdirSync(dir).length, 0);
});

const TEN_MIB = 10 * 1024 * 1024;
test('materializer accepts exactly 10 MiB with the full bounded base64 envelope', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-file-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.alloc(TEN_MIB, 97), value = run(dir, bytes);
  assert.equal(value.status, 0); assert.equal(value.result?.size_bytes, TEN_MIB);
  assert.equal(readFileSync(value.result.path).length, TEN_MIB);
  assert.equal(createHash('sha256').update(readFileSync(value.result.path)).digest('hex'), value.result.sha256);
});
test('materializer rejects declared or actual 10 MiB plus one without writing bytes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-file-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.alloc(TEN_MIB + 1, 97);
  for (const changes of [{}, {size_bytes: TEN_MIB}]) {
    const value = run(dir, bytes, changes);
    assert.equal(value.status, 1); assert.equal(value.result?.code, 'attachment_too_large');
  }
  assert.equal(readdirSync(dir).length, 0);
});
test('materializer refuses an oversized envelope with a fixed private error', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-file-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const value = run(dir, Buffer.alloc(TEN_MIB + 32 * 1024, 97));
  assert.equal(value.status, 1); assert.equal(value.result?.code, 'attachment_envelope_too_large');
  assert.equal(readdirSync(dir).length, 0);
});
