import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const text = await readFile(new URL('../../docs/AGENT-HANDOFF.md', import.meta.url), 'utf8');
await build({
  entryPoints: ['worker/entry.js'], outfile: 'dist/server/index.js', bundle: true,
  platform: 'browser', format: 'esm', target: 'es2022',
  external: ['node:crypto', 'node:buffer'], sourcemap: false, logLevel: 'warning',
  define: { TG2DOT_AGENT_HANDOFF_TEXT: JSON.stringify(text) },
});
