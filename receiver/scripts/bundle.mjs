import { build } from 'esbuild';
await build({ entryPoints: ['worker/entry.js'], outfile: 'dist/server/index.js', bundle: true, platform: 'browser', format: 'esm', target: 'es2022', external: ['node:crypto', 'node:buffer'], sourcemap: false, logLevel: 'warning' });
