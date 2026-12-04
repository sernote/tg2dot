#!/usr/bin/env python3
"""Check or upgrade the application schema of a local tg2dot D1 SQLite export."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import sys


ROOT = Path(__file__).resolve().parents[1]
# sqlite_schema of 83525f6 after Sender 0018 / Receiver 0007. Includes
# constraint definitions, index keys and all application views and triggers.
LEGACY = {
    'sender': '1a4280fe41fb217d27c3705dd1ecd0af770e809902ac06f4f9e4d56fb60866b6',
    'receiver': '3b774164c11b6bdda983d645663c4ebb714a70a9ebc604c1836a7b5529fc8ddd',
}
OBJECTS = """SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL
    AND name NOT GLOB 'sqlite_*' AND NOT (type='table' AND
    name IN ('d1_migrations','__drizzle_migrations','_cf_KV','_cf_METADATA'))"""
UNUSED = {
    'sender': [
        'SELECT 1 FROM telegram_ux_attempt_metadata WHERE question_id IS NOT NULL',
        'SELECT 1 FROM telegram_ux_feature_state WHERE question_admission_enabled IS NOT 0',
    ],
    'receiver': [
        'SELECT 1 FROM receiver_choice_subscription',
        'SELECT 1 FROM telegram_ux_event_registrations',
        'SELECT 1 FROM telegram_ux_event_metadata WHERE choice_json IS NOT NULL',
    ],
}


def schema(db):
    return list(db.execute(OBJECTS + ' ORDER BY type,name'))


def fingerprint(rows):
    return hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def transition(db, target, component):
    old = schema(db)
    new = schema(target)
    if old == new:
        return []
    if fingerprint(old) != LEGACY[component]:
        raise ValueError('Unrecognized schema. Expected the complete legacy chain or current baseline.')
    if any(db.execute(q + ' LIMIT 1').fetchone() for q in UNUSED[component]):
        raise ValueError('Retired choice state contains data. Migration requires a separate data-preserving review.')

    # Check again inside the transaction that consumes the plan. Render only
    # reviewed schema SQL, never owner IDs, messages, secrets or row values.
    checks = [f"(SELECT count(*) FROM ({OBJECTS}) WHERE name<>'tg2dot_upgrade_guard') = {len(old)}"]
    for kind, name, ddl in old:
        checks.append(f'EXISTS (SELECT 1 FROM sqlite_schema WHERE type={literal(kind)} '
                      f'AND name={literal(name)} AND sql={literal(ddl)})')
    checks.extend(f'NOT EXISTS ({q})' for q in UNUSED[component])
    statements = ['CREATE TABLE tg2dot_upgrade_guard (valid INTEGER NOT NULL CHECK(valid = 1))']
    statements.extend(f'INSERT INTO tg2dot_upgrade_guard VALUES ({check})' for check in checks)
    old_tables = {name: ddl for kind, name, ddl in old if kind == 'table'}
    new_tables = {name: ddl for kind, name, ddl in new if kind == 'table'}
    for name, ddl in old_tables.items():
        if name not in new_tables:
            statements.append(f'DROP TABLE "{name}"')
            continue
        if ddl == new_tables[name]:
            continue
        columns = [row[1] for row in target.execute(f'PRAGMA table_info("{name}")')]
        fields = ', '.join(['rowid', *(f'"{col}"' for col in columns)])
        statements.extend([
            f'ALTER TABLE "{name}" RENAME TO tg2dot_upgrade_rows',
            new_tables[name],
            f'INSERT INTO "{name}" ({fields}) SELECT {fields} FROM tg2dot_upgrade_rows',
            'DROP TABLE tg2dot_upgrade_rows',
        ])
    # Recreate each index on a rebuilt table after dropping the old copy.
    for table, ddl in target.execute("SELECT tbl_name,sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL"):
        if old_tables.get(table) != new_tables[table]:
            statements.append(ddl)
    statements.append('DROP TABLE tg2dot_upgrade_guard')
    return statements


def run(component, path, apply=False, emit_sql=False):
    mode = 'rw' if apply else 'ro'
    uri = path.resolve().as_uri() + '?mode=' + mode
    with sqlite3.connect(uri, uri=True) as db, sqlite3.connect(':memory:') as target:
        target.executescript((ROOT / component / 'drizzle/0000_baseline.sql').read_text())
        db.execute('BEGIN IMMEDIATE' if apply else 'BEGIN')
        plan = transition(db, target, component)
        if emit_sql:
            print(';\n'.join(plan) + ';' if plan else '-- Already at baseline.')
            return
        if not plan:
            print(f'{component}: already at baseline.')
            return
        if apply:
            for statement in plan:
                db.execute(statement)
            if schema(db) != schema(target):
                raise ValueError('Post-migration schema mismatch. Rolling back.')
    if apply:
        print(f'{component}: upgraded local D1 schema.')
    else:
        print(f'{component}: eligible for the D1 baseline upgrade.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('component', choices=LEGACY)
    parser.add_argument('database', type=Path, help='Existing local SQLite copy of the component D1 database')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--apply', action='store_true', help='Apply in one local SQLite transaction')
    mode.add_argument('--sql', action='store_true', help='Print a schema-only plan for one transactional D1 migration')
    args = parser.parse_args()
    try:
        run(args.component, args.database, args.apply, args.sql)
    except (OSError, ValueError, sqlite3.Error) as exc:
        sys.exit(str(exc))
