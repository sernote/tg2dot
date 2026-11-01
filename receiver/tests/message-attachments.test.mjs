import test from 'node:test';
import assert from 'node:assert/strict';
import { messageAttachment } from '../worker/lib/message-attachments.mjs';

const photo = (file_id, width, file_size) => ({ file_id, width, height: width, ...(file_size === undefined ? {} : { file_size }) });

test('photo selection retains the highest-resolution candidate at exactly 10 MiB', () => {
  const selected = messageAttachment({ photo: [photo('thumbnail', 100, 1000), photo('full_size', 2000, 10_485_760)] });
  assert.equal(selected.file_id, 'full_size');
  assert.equal(selected.file_size, 10_485_760);
});

test('photo selection skips a candidate one byte over 10 MiB for the largest allowed resolution', () => {
  const selected = messageAttachment({ photo: [photo('thumbnail', 100, 1000), photo('allowed', 2000, 10_485_760), photo('oversized', 3000, 10_485_761)] });
  assert.equal(selected.file_id, 'allowed');
});

test('unknown photo file size remains eligible for bounded download-time validation', () => {
  const selected = messageAttachment({ photo: [photo('known', 100, 1000), photo('unknown_size', 2000)] });
  assert.equal(selected.file_id, 'unknown_size');
  assert.equal(Object.hasOwn(selected, 'file_size'), false);
});

test('all oversized photos preserve metadata for a user-visible download refusal', () => {
  const selected = messageAttachment({ photo: [photo('smaller', 1000, 10_485_761), photo('largest', 2000, 12_000_000)] });
  assert.equal(selected.file_id, 'largest');
  assert.equal(selected.file_size, 12_000_000);
});

test('voice duration is preserved as metadata rather than an intake cutoff', () => {
  for (const duration of [154, 1200, 1201]) {
    assert.deepEqual(messageAttachment({ voice: { file_id: 'voice_fixture', file_size: 3_183_222, duration } }),
      { kind: 'voice', file_id: 'voice_fixture', file_size: 3_183_222, duration });
  }
});
