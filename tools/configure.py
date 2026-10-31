#!/usr/bin/env python3
"""Local non-secret configuration for a FRESH template only (private Sender bootstrap is allowed). No network."""
import argparse,json,pathlib,hashlib,subprocess,sys,urllib.parse
ROOT=pathlib.Path(__file__).resolve().parents[1]
p=argparse.ArgumentParser(description=__doc__);p.add_argument('config');a=p.parse_args()
c=json.loads(pathlib.Path(a.config).read_text()); expected={'sender_project_id','receiver_project_id','receiver_origin','verified_bot_id','verified_owner_chat_id','fresh_install_ack'}
if set(c)!=expected or c['fresh_install_ack'] is not True:sys.exit('Expected exact non-secret config and fresh_install_ack=true.')
if c['sender_project_id']==c['receiver_project_id']:sys.exit('Sender and Receiver must be distinct Sites projects.')
if (ROOT/'.configured.json').exists():sys.exit('Already configured: refusing rebind/rotation. Use a fresh export, never overwrite a live instance.')
for k in ('sender_project_id','receiver_project_id'):
 if not isinstance(c[k],str) or not c[k].startswith('appgprj_') or 'REPLACE' in c[k]:sys.exit('Use exact returned Sites project IDs.')
for k in ('verified_bot_id','verified_owner_chat_id'):
 if type(c[k]) is not int or c[k]<=0 or c[k]>9007199254740991 or c[k] in (100000001,100000002):sys.exit('Use verified positive IDs from the new owner binding, not fixtures.')
u=urllib.parse.urlsplit(c['receiver_origin'])
if u.scheme!='https' or not u.hostname or u.username or u.password or u.query or u.fragment or u.path not in ('','/') or u.hostname.endswith('.invalid'):sys.exit('Expected exact new HTTPS receiver origin, without credentials/path.')
# Match the platform Fetch/Request URL serialization before pinning any sources.
# Otherwise mixed-case hosts or :443 fail the relay's exact response.url check.
canonical=subprocess.run(['node','-e','console.log(new URL(process.argv[1]).origin)','--',c['receiver_origin']],capture_output=True,text=True)
if canonical.returncode!=0:sys.exit('Invalid Receiver HTTPS origin.')
origin=canonical.stdout.strip()
boot=ROOT/'.bootstrap-config.json'
if boot.exists():
 b=json.loads(boot.read_text())
 if b.get('sender_project_id')!=c['sender_project_id']:sys.exit('Bootstrap Sender project mismatch; refusing rebind.')
 source=ROOT/'sender/lib/probe.mjs';s=source.read_text();start=s.find('  // BEGIN PORTABLE PRIVATE BOOTSTRAP GUARD');end=s.find('  // END PORTABLE PRIVATE BOOTSTRAP GUARD')
 if start<0 or end<0:sys.exit('Missing bootstrap guard; inspect before proceeding.')
 source.write_text(s[:start]+s[end+len('  // END PORTABLE PRIVATE BOOTSTRAP GUARD')+1:])

# Only fresh source configuration. IDs in tests remain synthetic; update address fixtures
# because several tests assert the fixed destination. Never import runtime state.
for component in ('sender','receiver'):
 d=ROOT/component
 for f in d.rglob('*'):
  if not f.is_file() or 'node_modules' in f.parts or 'dist' in f.parts:continue
  try:s=f.read_text()
  except UnicodeError:continue
  s=s.replace('https://receiver.example.invalid',origin)
  if component=='receiver' or '/tests/' in str(f):
   s=s.replace('100000001',str(c['verified_owner_chat_id'])).replace('100000002',str(c['verified_bot_id']))
  f.write_text(s)
 m=d/'.openai/hosting.json';j=json.loads(m.read_text());j['project_id']=c[component+'_project_id'];m.write_text(json.dumps(j,indent=2)+'\n')
# New template lineage. Rehash every sanitized immutable snapshot, then update its
# assertions. This is deliberately forbidden after first configuration.
sender=ROOT/'sender'
for f in (sender/'serverless/reviewed').glob('*.json'):
 j=json.loads(f.read_text());old=j['source_sha256'];sources={name:(sender/'serverless/tgcloud'/str(name+'.js')).read_text() for name in j['modules']};new=hashlib.sha256(json.dumps(sorted(sources.items()),separators=(',',':'),ensure_ascii=False).encode()).hexdigest();j['source_sha256']=new;f.write_text(json.dumps(j,ensure_ascii=False,separators=(',',':'))+'\n')
 for target in sender.rglob('*'):
  if target.is_file() and 'node_modules' not in target.parts and 'dist' not in target.parts:
   try:s=target.read_text()
   except UnicodeError:continue
   if old in s:target.write_text(s.replace(old,new))
subprocess.run(['node','scripts/build-serverless-bundle.mjs'],cwd=sender,check=True)
(ROOT/'.configured.json').write_text(json.dumps({'configured':True,'fresh_install_only':True})+'\n')
print('Fresh local template configured. Nothing deployed; no secrets accepted. Run checks and follow docs/SETUP.md.')
