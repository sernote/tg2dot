#!/usr/bin/env python3
"""Offline smoke checks for template configuration; never touches external services."""
import json,pathlib,shutil,subprocess,tempfile,hashlib
root=pathlib.Path(__file__).resolve().parents[1]
def run(args,cwd,ok):
 p=subprocess.run(args,cwd=cwd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
 assert (p.returncode==0)==ok,(args,p.stdout,p.stderr)
with tempfile.TemporaryDirectory(prefix='telegram-starter-') as tmp:
 d=pathlib.Path(tmp)/'copy';shutil.copytree(root,d,ignore=shutil.ignore_patterns('node_modules','dist','.git','.configured.json','.bootstrap-config.json','config.local.json'))
 run(['node','tools/check-config.mjs'],d,False)
 run(['python3','tools/configure-recovery.py','https://sender.example.com'],d,False)
 # Fail after the guard is written, then finish the same preparation exactly once.
 manifest=d/'sender/.openai/hosting.json'
 original_manifest=manifest.read_bytes()
 manifest.write_text('invalid')
 run(['python3','tools/prepare-bootstrap.py','appgprj_fixture_sender'],d,False)
 run(['python3','tools/prepare-bootstrap.py','appgprj_foreign'],d,False)
 run(['node','../tools/check-config.mjs'],d/'sender',False)
 manifest.write_bytes(original_manifest)
 run(['python3','tools/prepare-bootstrap.py','appgprj_fixture_sender'],d,True)
 source=(d/'sender/lib/probe.mjs').read_text()
 assert source.count('// BEGIN PORTABLE PRIVATE BOOTSTRAP GUARD')==1
 assert "pathname==='/mcp-admin'" in source[source.index('// BEGIN PORTABLE PRIVATE BOOTSTRAP GUARD'):source.index('// END PORTABLE PRIVATE BOOTSTRAP GUARD')]

 run(['node','../tools/check-config.mjs'],d/'sender',True)
 run(['node','../tools/check-config.mjs'],d/'receiver',False)
 c=dict(sender_project_id='appgprj_fixture_sender',receiver_project_id='appgprj_fixture_receiver',receiver_origin='https://Receiver.Example.com:443/',verified_bot_id=200000002,verified_owner_chat_id=200000001,fresh_install_ack=True)
 for variant in ({**c,'receiver_project_id':c['sender_project_id']},{**c,'verified_bot_id':9007199254740992},{**c,'fresh_install_ack':False}):
  (d/'test.json').write_text(json.dumps(variant));run(['python3','tools/configure.py','test.json'],d,False)
 (d/'test.json').write_text(json.dumps(c));run(['python3','tools/configure.py','test.json'],d,True)
 run(['node','tools/check-config.mjs'],d,True)
 reviewed=json.loads((d/'sender/serverless/reviewed/current.json').read_text())
 sources={name:(d/'sender/serverless/tgcloud'/str(name+'.js')).read_text() for name in reviewed['modules']}
 actual=hashlib.sha256(json.dumps(sorted(sources.items()),separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
 state=d/'.configured.json'
 nonce=json.loads(state.read_text())['bootstrap_nonce']
 assert len(bytes.fromhex(nonce))==32 and state.stat().st_mode & 0o077 == 0
 pin=hashlib.sha256(nonce.encode()).hexdigest()
 source=(d/'receiver/worker/index.js').read_text()
 assert nonce not in source and f"const RECEIVER_BOOTSTRAP_SHA256 = '{pin}';" in source
 assert actual==reviewed['source_sha256']
 assert actual in (d/'sender/scripts/build-serverless-bundle.mjs').read_text()
 assert 'https://receiver.example.com' in (d/'sender/lib/telegram-bridge-config.mjs').read_text()
 for rel in ('sender/lib/telegram-bridge-config.mjs','sender/serverless/tgcloud/lib/dotRelay.js','sender/lib/serverless-runtime-bundle.mjs'):
  content=(d/rel).read_text()
  assert c['receiver_origin'].rstrip('/') not in content, 'Receiver origin must match Fetch canonical URL'
  assert 'https://receiver.example.com' in content
 assert str(c['verified_owner_chat_id']) in (d/'receiver/worker/lib/callback.mjs').read_text()
 assert '100000001' not in (d/'receiver/worker/lib/callback.mjs').read_text()
 run(['node','--check','sender/lib/probe.mjs'],d,True)
 run(['python3','tools/configure.py','test.json'],d,False)
 assert 'BEGIN PORTABLE PRIVATE BOOTSTRAP GUARD' not in (d/'sender/lib/probe.mjs').read_text()
 for invalid in ('http://sender.example.com','https://sender.example.com/other','https://user:secret@sender.example.com','https://sender.example.invalid'):
  run(['python3','tools/configure-recovery.py',invalid],d,False)
 run(['python3','tools/configure-recovery.py','https://Sender.Example.com:443'],d,True)
 for component in ('sender/lib/telegram-recovery.mjs','sender/recovery-worker/index.mjs'):
  assert 'https://sender.example.com/api/telegram-recovery' in (d/component).read_text()
 run(['python3','tools/configure-recovery.py','https://foreign.example.com'],d,False)
 print('PASS: unconfigured rejection, bootstrap isolation, distinct projects, safe IDs, exact acknowledgement, configure+rehash, reconfigure rejection.')

# Non-default ports must survive canonicalization in every fixed relay destination.
with tempfile.TemporaryDirectory(prefix='telegram-origin-') as tmp:
 d=pathlib.Path(tmp)/'copy';shutil.copytree(root,d,ignore=shutil.ignore_patterns('node_modules','dist','.git','.configured.json','.bootstrap-config.json','.recovery-configured.json','config.local.json'))
 c=dict(sender_project_id='appgprj_fixture_sender',receiver_project_id='appgprj_fixture_receiver',receiver_origin='https://Receiver.Example.com:8443/',verified_bot_id=200000002,verified_owner_chat_id=100000001234,fresh_install_ack=True)
 # Interrupt after writing the Receiver pin and native pins. A resume must use
 # the original nonce, exact same binding, and succeed with competing installers.
 (d/'test.json').write_text(json.dumps(c))
 builder=d/'sender/scripts/build-serverless-bundle.mjs'
 failure="throw Error('synthetic interrupted build');\n"
 builder.write_text(failure+builder.read_text())
 run(['python3','tools/configure.py','test.json'],d,False)
 state=d/'.configured.json'
 pending=json.loads(state.read_text())
 assert pending['configured'] is False
 run(['node','tools/check-config.mjs'],d,False)
 run(['python3','tools/configure-recovery.py','https://sender.example.org'],d,False)
 (d/'different.json').write_text(json.dumps({**c,'verified_owner_chat_id':234567890}))
 run(['python3','tools/configure.py','different.json'],d,False)
 builder.write_text(builder.read_text().removeprefix(failure))
 processes=[subprocess.Popen(['python3','tools/configure.py','test.json'],cwd=d,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL) for _ in range(2)]
 assert sorted(p.wait() for p in processes)==[0,1]
 assert json.loads(state.read_text())['bootstrap_nonce']==pending['bootstrap_nonce']
 assert f"chatId: {c['verified_owner_chat_id']}," in (d/'receiver/worker/lib/callback.mjs').read_text()
 run(['node','tools/check-config.mjs'],d,True)
 for rel in ('sender/lib/telegram-bridge-config.mjs','sender/serverless/tgcloud/lib/dotRelay.js','sender/lib/serverless-runtime-bundle.mjs'):
  content=(d/rel).read_text()
  assert 'https://receiver.example.com:8443' in content
  assert 'https://Receiver.Example.com' not in content
 print('PASS: Receiver origin canonicalized consistently; non-default HTTPS port preserved.')
