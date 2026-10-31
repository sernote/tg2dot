#!/usr/bin/env python3
"""Check an UNCONFIGURED redistribution tree; excludes no delivered files."""
import pathlib,re,sys
root=pathlib.Path(__file__).resolve().parents[1]
forbidden_parts={'.git','node_modules','dist','.next','.wrangler','.sites-runtime','.superpowers','__pycache__'}
patterns=[r'appgprj_[a-f0-9]{20,}',r'appgdep_[a-f0-9]+',r'asdk_app_sites_[a-f0-9]+',r'\b\d{8,12}:AA[A-Za-z0-9_-]{20,}',r'Sentinel_[a-f0-9]+']
errors=[];count=0
for p in root.rglob('*'):
 rel=p.relative_to(root)
 if p.is_symlink():errors.append(str(rel)+': symlink');continue
 if any(x in forbidden_parts for x in rel.parts):errors.append(str(rel)+': excluded artifact');continue
 if not p.is_file():continue
 count+=1
 if p.name in {'.configured.json','.bootstrap-config.json','.recovery-configured.json','config.local.json'} or p.name.startswith('.env') or p.suffix.lower() in {'.log','.pyc'} or re.search(r'\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm|journal))?$',p.name,re.I):errors.append(str(rel)+': runtime/local data')
 try:s=p.read_text()
 except UnicodeError:continue
 if p.name=='check-package.py':continue # patterns are explicit deny-list, not live values
 for pattern in patterns:
  if re.search(pattern,s):errors.append(str(rel)+': matched forbidden identity/credential pattern')
if errors:print('\n'.join(errors));sys.exit(1)
print(f'PASS: {count} regular files; no excluded runtime/dependency trees, symlinks or known identity/credential patterns. Manual review is still required.')
