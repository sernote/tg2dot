import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { handleMcp } from '../../receiver/worker/index.js';
import { database } from '../../receiver/tests/helpers/database.mjs';

const schema = JSON.parse(readFileSync(new URL('./fixtures/mcp-2026-07-28.schema.json', import.meta.url)));
const ajv = new Ajv({ strict: false, validateFormats: false }).addSchema(schema, 'mcp');
const text = readFileSync(new URL('../../docs/AGENT-HANDOFF.md', import.meta.url), 'utf8');
const digest = createHash('sha256').update(text).digest('hex');
const uri = 'tg2dot://agent/handoff/v1/' + digest;

test('direct Receiver imports serve the canonical handoff behind the owner gate on both MCP versions', async t => {
  const { DB, sql } = database();
  t.after(() => sql.close());
  sql.prepare('INSERT INTO receiver_owner VALUES (1,?,?,1)').run('owner', 1);
  async function call(method, params, modern, owner = 'owner') {
    const headers = { 'content-type': 'application/json', 'oai-authenticated-user-id': owner };
    if (modern) headers['mcp-protocol-version'] = '2026-07-28';
    return handleMcp(new Request('https://receiver.test/mcp', { method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), { DB });
  }
  for (const modern of [true, false]) {
    const { result: list } = await (await call('resources/list', {}, modern)).json();
    const { result: read } = await (await call('resources/read', { uri }, modern)).json();
    assert.equal(list.resources.length, 1);
    const [item] = list.resources;
    assert.equal(item.uri, uri);
    assert.equal(item._meta['tg2dot/sha256'], digest);
    assert.equal(item._meta['tg2dot/version'], 1);
    assert.equal(item.text, undefined);
    assert.deepEqual(read.contents, [{ uri, mimeType: 'text/markdown', text }]);
    for (const [name, result] of [['ListResourcesResult', list], ['ReadResourceResult', read]]) {
      if (modern) {
        assert.ok(ajv.validate('mcp#/$defs/' + name, result), ajv.errorsText());
        assert.equal(result.cacheScope, 'private');
      } else {
        assert.ok(!Object.hasOwn(result, 'resultType'));
      }
    }
    assert.equal((await call('resources/list', {}, modern, 'other')).status, 403);
    assert.equal((await call('resources/read', { uri }, modern, '')).status, 401);
    assert.ok((await (await call('resources/read', { uri: 'tg2dot://agent/handoff/v2' }, modern)).json()).error);
  }
});
