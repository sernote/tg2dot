import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const workerPath = resolve(projectRoot, "dist/server/index.js");
const manifestPath = resolve(projectRoot, "dist/.openai/hosting.json");

const [source, manifest] = await Promise.all([
  readFile(workerPath, "utf8"),
  readFile(manifestPath, "utf8"),
]);
JSON.parse(manifest);

// A data URL forces ESM parsing even though the generated output has no package.json.
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const workerModule = await import(moduleUrl);
assert.equal(
  typeof workerModule.default?.fetch,
  "function",
  `${pathToFileURL(workerPath)} must export default.fetch`,
);

console.log("Artifact is valid ESM and exports default.fetch");

const handoff = await readFile(resolve(projectRoot, '../docs/AGENT-HANDOFF.md'), 'utf8');
const digest = createHash('sha256').update(handoff).digest('hex');
const env = { DB: { prepare: () => ({ first: async () => ({ user_id: 'owner', bootstrap_sealed: 1 }) }) } };
async function resource(method, params = {}, user = 'owner') {
  const request = new Request('https://receiver.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', 'oai-authenticated-user-id': user },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return workerModule.default.fetch(request, env);
}
const listing = await (await resource('resources/list')).json();
const [descriptor] = listing.result.resources;
assert.equal(descriptor._meta['tg2dot/sha256'], digest);
assert.ok(descriptor.uri.endsWith('/v1/' + digest));
assert.equal(descriptor.text, undefined);
const read = await (await resource('resources/read', { uri: descriptor.uri })).json();
for (const result of [listing.result, read.result]) {
  assert.equal(result.resultType, 'complete');
  assert.equal(result.cacheScope, 'private');
  assert.equal(result.ttlMs, 0);
}
assert.equal(read.result.contents[0].text, handoff);
assert.equal((await resource('resources/read', { uri: descriptor.uri }, 'foreign')).status, 403);
assert.ok((await (await resource('resources/read', { uri: 'file:///etc/hosts' })).json()).error);
console.log('Verified owner-gated MCP resource against the exact handoff Markdown bytes.');
