import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const state=path.join(root,'.configured.json');
const configured=fs.existsSync(state);
if(configured&&JSON.parse(fs.readFileSync(state,'utf8')).configured!==true)throw Error('Configuration interrupted. Rerun configure.py with the original config.');
if(!configured){
 const marker=path.join(root,'.bootstrap-config.json');
 const bootstrap=fs.existsSync(marker)&&JSON.parse(fs.readFileSync(marker,'utf8')).prepared!==false;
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
const receiver=fs.readFileSync(path.join(root,'receiver/worker/index.js'),'utf8');
if(!/^const RECEIVER_BOOTSTRAP_SHA256 = '[a-f0-9]{64}';$/m.test(receiver))throw Error('Missing configured Receiver bootstrap digest.');
const binding=fs.readFileSync(path.join(root,'receiver/worker/lib/callback.mjs'),'utf8');
if(/\b(botId: 100000002|chatId: 100000001)\b/.test(binding))throw Error('Fixture binding must not be deployed.');
const url=fs.readFileSync(path.join(root,'sender/lib/telegram-bridge-config.mjs'),'utf8');
if(url.includes('https://receiver.example.invalid/'))throw Error('Receiver destination is not configured.');
console.log('Local deployment configuration present; not proof of authorization or live readiness.');
