import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const configured=fs.existsSync(path.join(root,'.configured.json'));
if(!configured){
 const bootstrap=fs.existsSync(path.join(root,'.bootstrap-config.json'));
 const source=fs.readFileSync(path.join(root,'sender/lib/probe.mjs'),'utf8');
 if(bootstrap&&process.cwd()===path.join(root,'sender')&&source.includes('// BEGIN PORTABLE PRIVATE BOOTSTRAP GUARD')){
  console.log('Private bootstrap-only Sender build; owner-private publication required.');process.exit(0);
 }
 throw Error('Unconfigured template: follow docs/SETUP.md before building for deployment.');
}
for(const part of ['sender','receiver']){
 const m=JSON.parse(fs.readFileSync(path.join(root,part,'.openai/hosting.json'),'utf8'));
 if(typeof m.project_id!=='string'||!m.project_id.startsWith('appgprj_'))throw Error('Missing returned project ID.');
}
const binding=fs.readFileSync(path.join(root,'receiver/worker/lib/callback.mjs'),'utf8');
if(binding.includes('botId: 100000002')||binding.includes('chatId: 100000001'))throw Error('Fixture binding must not be deployed.');
const url=fs.readFileSync(path.join(root,'sender/lib/telegram-bridge-config.mjs'),'utf8');
if(url.includes('example.invalid'))throw Error('Receiver destination is not configured.');
console.log('Local deployment configuration present; not proof of authorization or live readiness.');
