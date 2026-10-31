import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
export function database(path = ':memory:', initialize = true) {
  const sql = new DatabaseSync(path);
  if (initialize) for (const file of readdirSync(new URL('../../drizzle/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL('../../drizzle/' + file, import.meta.url), 'utf8'));
  const prepare = (query, args = []) => ({
    bind(...a) { return prepare(query, a); },
    async first() { return sql.prepare(query).get(...args) ?? null; },
    async all() { return { results: sql.prepare(query).all(...args) }; },
    async run() { return { meta: { changes: sql.prepare(query).run(...args).changes } }; },
  });
  return { DB: { prepare }, sql };
}
