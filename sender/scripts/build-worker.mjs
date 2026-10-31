import {build} from 'esbuild';
import {mkdir,rm,copyFile,cp} from 'node:fs/promises';
await rm('dist',{recursive:true,force:true});
await mkdir('dist/server',{recursive:true});await mkdir('dist/.openai',{recursive:true});
await build({entryPoints:['worker/entry.mjs'],outfile:'dist/server/index.js',bundle:true,platform:'browser',format:'esm',target:'es2022',external:['node:crypto','node:buffer'],sourcemap:false,logLevel:'warning'});
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
await cp('drizzle','dist/.openai/drizzle',{recursive:true});
console.log('Built dist: owner-private Sites MCP worker; deploy behind Sites authentication only.');
