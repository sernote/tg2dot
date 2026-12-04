import contextlib
import io
from pathlib import Path
import sqlite3
import tempfile
import unittest

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import upgrade


class UpgradeTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)

    def legacy(self, component):
        path = Path(self.temp.name) / f'{component}.sqlite'
        with sqlite3.connect(path) as db:
            db.executescript((upgrade.ROOT / component / 'drizzle/0000_baseline.sql').read_text())
            db.executescript((Path(__file__).parent / 'fixtures' / f'{component}-83525f6.sql').read_text())
            db.executescript("CREATE TABLE d1_migrations (name TEXT); INSERT INTO d1_migrations VALUES('original');")
        return path

    def test_upgrades_keep_ownership_journals_pending_and_unknown_targets(self):
        fixtures = {
            'receiver': [
                "INSERT INTO receiver_owner VALUES(1,'owner',55,1)",
                "INSERT INTO telegram_updates(update_id,bot_id,chat_id,sender_id,message_id,message_date,received_at,kind,text,state,event_id) "
                "VALUES(7,1,2,2,3,1,2,'text','original','pending','stable')",
            ],
            'sender': [
                "INSERT INTO probe_owner VALUES(1,'owner')",
                "INSERT INTO telegram_serverless_transport VALUES('k','b','owner','notify','notify','h','ambiguous',NULL,'t','t')",
                "INSERT INTO telegram_ux_attempt_metadata(transport_key,user_id,payload_version,payload_sha256,route_json,content_kind) "
                "VALUES('k','owner',2,'h','{}','plain')",
            ],
        }
        for component, setup in fixtures.items():
            with self.subTest(component=component):
                path = self.legacy(component)
                with sqlite3.connect(path) as db:
                    for q in setup:
                        db.execute(q)
                    before = upgrade.schema(db)
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    upgrade.run(component, path)
                    with sqlite3.connect(path) as db:
                        self.assertEqual(upgrade.schema(db), before)
                    upgrade.run(component, path, apply=True)
                    upgrade.run(component, path, apply=True)
                self.assertIn('already at baseline', out.getvalue())
                with sqlite3.connect(path) as db:
                    self.assertEqual(db.execute('SELECT * FROM d1_migrations').fetchall(), [('original',)])
                    if component == 'receiver':
                        self.assertEqual(db.execute('SELECT * FROM receiver_owner').fetchone(), (1, 'owner', 55, 1))
                        self.assertEqual(db.execute('SELECT state,event_id,text FROM telegram_updates').fetchone(),
                                         ('pending', 'stable', 'original'))
                    else:
                        self.assertEqual(db.execute('SELECT * FROM probe_owner').fetchone(), (1, 'owner'))
                        self.assertEqual(db.execute('SELECT state FROM telegram_serverless_transport').fetchone(), ('ambiguous',))
                        self.assertEqual(db.execute('SELECT reply_message_id FROM telegram_ux_attempt_metadata').fetchone(), (None,))

    def test_emitted_plan_rechecks_intervening_data_and_schema_changes_atomically(self):
        path = self.legacy('sender')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            upgrade.run('sender', path, emit_sql=True)
        with sqlite3.connect(path) as db:
            original = upgrade.schema(db)
            with self.assertRaises(sqlite3.IntegrityError), db:
                db.execute("INSERT INTO telegram_ux_feature_state(singleton,user_id,question_admission_enabled) VALUES(1,'old',1)")
                db.commit()
                db.executescript('BEGIN;\n' + out.getvalue())
            self.assertEqual(upgrade.schema(db), original)
            with self.assertRaisesRegex(ValueError, 'Retired choice state'):
                upgrade.run('sender', path, apply=True)
            db.execute('DELETE FROM telegram_ux_feature_state')
            db.commit()
            db.executescript('CREATE INDEX custom_index ON probe_owner(user_id)')
            with self.assertRaisesRegex(ValueError, 'Unrecognized schema'):
                upgrade.run('sender', path, apply=True)
            db.executescript('DROP INDEX custom_index')
            db.executescript('BEGIN;\n' + out.getvalue() + '\nCOMMIT;')
            with sqlite3.connect(':memory:') as fresh:
                fresh.executescript((upgrade.ROOT / 'sender/drizzle/0000_baseline.sql').read_text())
                self.assertEqual(upgrade.schema(db), upgrade.schema(fresh))

    def test_missing_database_is_never_created(self):
        path = Path(self.temp.name) / 'absent.sqlite'
        with self.assertRaises(sqlite3.OperationalError):
            upgrade.run('receiver', path, apply=True)
        self.assertFalse(path.exists())
