"""Check that squashing preserves the retained D1 columns and index semantics."""
import hashlib
import json
from pathlib import Path
import sqlite3
import unittest


ROOT = Path(__file__).resolve().parents[2]


def schema_contract(db):
    tables = {}
    for (table,) in db.execute("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name"):
        columns = [row[1:] for row in db.execute(f'PRAGMA table_info("{table}")')]
        indexes = []
        for _, name, unique, origin, partial in db.execute(f'PRAGMA index_list("{table}")'):
            members = [row[2] for row in db.execute(f'PRAGMA index_info("{name}")')]
            # A UNIQUE constraint and an explicit UNIQUE index enforce the same key.
            indexes.append((unique, partial, members))
        tables[table] = [columns, sorted(indexes)]
    return hashlib.sha256(json.dumps(tables, sort_keys=True).encode()).hexdigest()


class BaselineTest(unittest.TestCase):
    def test_retains_schema_of_reviewed_legacy_chain(self):
        # Captured by applying 83525f6's 19/8 migrations in SQLite, then
        # removing only the retired choice tables and three choice columns.
        contracts = {
            'sender': 'b0e70efc93bde23350fd73a665a0b6f0edba9f233a9891a1683f0c30d4b8dcde',
            'receiver': '8cd6a05d4c12bf977655078be424d758ab42d989ef5ac605dfc3f236e09505ec',
        }
        for component, expected in contracts.items():
            with self.subTest(component=component), sqlite3.connect(':memory:') as db:
                directory = ROOT / component / 'drizzle'
                files = sorted(directory.glob('*.sql'))
                self.assertEqual([p.name for p in files], ['0000_baseline.sql'])
                journal = json.loads((directory / 'meta/_journal.json').read_text())
                self.assertEqual([entry['tag'] for entry in journal['entries']], [files[0].stem])
                db.executescript(files[0].read_text())
                self.assertEqual(schema_contract(db), expected)
