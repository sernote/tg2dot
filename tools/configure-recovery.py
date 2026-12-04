#!/usr/bin/env python3
"""Bind the disabled recovery code to this fresh installation's verified Sender origin. No network or credentials."""
import json
import pathlib
import subprocess
import sys
import urllib.parse

root = pathlib.Path(__file__).resolve().parents[1]
if len(sys.argv) != 2:
    sys.exit('Usage: python3 tools/configure-recovery.py https://<verified-private-Sender-origin>')
install_state = root / '.configured.json'
if not install_state.exists() or json.loads(install_state.read_text()).get('configured') is not True:
    sys.exit('Configure the fresh installation first; recovery does not bootstrap or rebind an owner.')
marker = root / '.recovery-configured.json'
if marker.exists():
    sys.exit('Already configured. Refusing recovery destination rotation; use a newly reviewed release.')
u = urllib.parse.urlsplit(sys.argv[1])
if u.scheme != 'https' or not u.hostname or u.username or u.password or u.query or u.fragment or u.path not in ('', '/') or u.hostname.endswith('.invalid'):
    sys.exit('Expected the verified new private Sender HTTPS origin without a path or credentials.')
# Use the runtime's URL parser: Request.url normalizes case, IDNs and :443.
canonical = subprocess.run(['node', '-e', 'console.log(new URL(process.argv[1]).origin)', '--', sys.argv[1]], capture_output=True, text=True)
if canonical.returncode != 0:
    sys.exit('Invalid Sender HTTPS origin.')
origin = canonical.stdout.strip()
old = 'https://sender.example.invalid/api/telegram-recovery'
paths = [root / 'sender/lib/telegram-recovery.mjs', root / 'sender/recovery-worker/index.mjs']
contents = [p.read_text() for p in paths]
if any(s.count(old) != 1 for s in contents):
    sys.exit('Expected one unconfigured recovery destination in each component; refusing partial reconfiguration.')
for p, s in zip(paths, contents):
    p.write_text(s.replace(old, origin + '/api/telegram-recovery'))
# Keep fixed-target contract fixtures runnable after fresh configuration, as
# configure.py already does for the Receiver origin and synthetic owner IDs.
for rel in ('sender/tests/telegram-recovery.test.mjs', 'sender/tests/recovery-worker.test.mjs', 'sender/tests/helpers/recovery-fixture.mjs'):
    p = root / rel
    p.write_text(p.read_text().replace(old, origin + '/api/telegram-recovery'))
marker.write_text(json.dumps({'sender_origin': origin, 'enabled': False}) + '\n')
print('Recovery destination bound locally. Both flags remain disabled; no credentials, deployment or schedule created.')
