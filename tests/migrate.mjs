import { readFileSync } from 'node:fs';

export async function migrateDatabase(db, root = '../drizzle/') {
  const read = path => readFileSync(new URL(root + path, import.meta.url), 'utf8');
  for (const { tag } of JSON.parse(read('meta/_journal.json')).entries) {
    const sql = read(tag + '.sql');
    await db.batch(sql.split('--> statement-breakpoint').map(s => db.prepare(s.trim())));
  }
}
