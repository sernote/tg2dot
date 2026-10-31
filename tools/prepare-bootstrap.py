#!/usr/bin/env python3
"""Prepare only a fresh owner-private Sender bootstrap. No network or credentials."""
import pathlib,json,sys
r=pathlib.Path(__file__).resolve().parents[1]
if len(sys.argv)!=2 or not sys.argv[1].startswith('appgprj_'):sys.exit('Usage: python3 tools/prepare-bootstrap.py EXACT_NEW_SENDER_PROJECT_ID')
if (r/'.configured.json').exists() or (r/'.bootstrap-config.json').exists():sys.exit('Already prepared/configured. Refusing to overwrite.')
f=r/'sender/lib/probe.mjs';s=f.read_text();needle="  if(body.method==='initialize')"
block="""  // BEGIN PORTABLE PRIVATE BOOTSTRAP GUARD
  const bootstrapTools=new Set(['connector_status','bootstrap_sender_owner','telegram_health','telegram_inspect_test','telegram_bind_test_chat','telegram_send_test_reply']);
  if(body.method==='events/subscribe'||body.method==='events/unsubscribe')return error(id,-32003,'Private bootstrap only',403);
  if(body.method==='tools/call'&&!bootstrapTools.has(body.params?.name))return error(id,-32003,'Private bootstrap only',403);
  if(body.method==='tools/list')return rpc(id,{tools:tools.filter(t=>bootstrapTools.has(t.name))});
  // END PORTABLE PRIVATE BOOTSTRAP GUARD
"""
if needle not in s:sys.exit('Unexpected source; stop.')
f.write_text(s.replace(needle,block+needle,1));m=r/'sender/.openai/hosting.json';j=json.loads(m.read_text());j['project_id']=sys.argv[1];m.write_text(json.dumps(j,indent=2)+'\n');(r/'.bootstrap-config.json').write_text(json.dumps({'sender_project_id':sys.argv[1],'owner_private_required':True})+'\n')
print('Sender bootstrap-only prepared. Publish owner-private only. No Receiver build, native or subscription operations admitted.')
