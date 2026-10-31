import { db, api, BotApiError } from 'sdk';
import { createRuntime } from '../lib/dotBridge.js';

// Fixed diagnostic of the real runtime. The only SDK write-path statement is
// an exact INSERT SELECT WHERE 0: zero rows, no row triggers, no outbound message.
const BOOTSTRAP = 'SELECT owner_id,bot_id,chat_id,sender_id,enabled FROM dot_bridge_config WHERE singleton=1';
const CONFIG = 'SELECT * FROM dot_bridge_config WHERE singleton=1';
const UX_TABLE = "SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_ux_attempts'";
const UX_ATTEMPT = 'SELECT attempt_key FROM dot_bridge_ux_attempts WHERE attempt_key=:p0';
const UX_INSERT = "INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) SELECT :p0,:p1,:p2,:p3,'sending',:p4,:p5 WHERE NOT EXISTS (SELECT 1 FROM dot_bridge_ux_attempts WHERE attempt_key=:p6)";
const ATTEMPT = 'SELECT * FROM dot_bridge_attempts WHERE attempt_key=:p0';
const RESERVATION = "INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES (:p0,:p1,:p2,:p3,'sending',:p4,:p5)";
const ZERO_ROW = "INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) SELECT :p0,:p1,:p2,:p3,'sending',:p4,:p5 WHERE 0";
const KEY = 'notify:fixed_read_only_preflight_never_send';
const HASH = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const NAMES = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'BotApiError', 'AggregateError'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
const positive = value => Number.isSafeInteger(value) && value > 0;

// Convert known SDK/SQLite error wording to fixed categories; never expose
// message text, SQL, identifiers, parameters or stack traces.
function errorCategory(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/^fixed_preflight_(?:null|explain|zero_row)_result$/.test(message)) return 'unexpected_result';
  if (/\bexplain\b.*(?:not supported|unsupported|not allowed)|(?:not supported|unsupported|not allowed).*\bexplain\b|near\s+["']?EXPLAIN/i.test(message)) return 'explain_unsupported';
  if (/no such table/i.test(message)) return 'missing_table';
  if (/no such column|has no column named/i.test(message)) return 'missing_column';
  if (/\b(?:bind|binding|parameter|parameters)\b/i.test(message)) return 'parameter_binding';
  if (/syntax error/i.test(message)) return 'sql_syntax';
  if (/constraint|SQLITE_CONSTRAINT/i.test(message)) return 'constraint_violation';
  if (/database (?:is )?(?:locked|busy)|SQLITE_BUSY|SQLITE_LOCKED/i.test(message)) return 'database_busy';
  if (/not authorized|permission denied|access denied|prohibited/i.test(message)) return 'permission_denied';
  return 'unclassified_error';
}

export default async function dotReadOnlyPreflight(input = {}, ctx = {}) {
  const report = { preflight_version: 1, passed: false, phase: 'unexpected_path', error_name: null, error_category: null, explain_category: null };
  if (!exact(input, []) || !record(ctx) || Object.prototype.hasOwnProperty.call(ctx, 'initData')) return report;
  const capture = async (phase, action) => {
    report.phase = phase; report.error_name = null; report.error_category = null;
    try { return await action(); }
    catch (error) { report.error_name = NAMES.includes(error?.name) ? error.name : 'UnknownError'; report.error_category = errorCategory(error); throw error; }
  };
  const refuse = () => { report.phase = 'unexpected_path'; throw new Error('fixed_preflight_guard'); };
  try {
    const config = await capture('config_read', () => db.get(BOOTSTRAP, {}));
    if (!config || typeof config.owner_id !== 'string' || !config.owner_id || !positive(config.bot_id) || !positive(config.chat_id) || config.chat_id !== config.sender_id || config.enabled !== 1) return report;
    let configReads = 0, attemptReads = 0, botReads = 0, digests = 0;
    let uxTableReads = 0, uxAttemptReads = 0;
    const cutoffReads=new Set();
    const guardedDb = {
      async get(sql, params) {
        const fixedCutoffRead = (sql === "SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_ux_config'" || sql === 'SELECT * FROM dot_bridge_ux_config WHERE singleton=1') ? exact(params,[])
          : (sql === 'SELECT type,sql FROM sqlite_master WHERE name=:name' || sql === "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=:name LIMIT 1") && exact(params,[':name']) && params[':name']==='dot_bridge_ux_config';
        if (fixedCutoffRead && !cutoffReads.has(sql)) {
          cutoffReads.add(sql);
          return capture('config_read', () => db.get(sql,params));
        }
        // Only fixed optional ownership reads; no caller-selected table or key.
        if (sql === UX_TABLE && exact(params, []) && uxTableReads < 3) {
          uxTableReads++;
          return capture('attempt_read', () => db.get(UX_TABLE, {}));
        }
        if (sql === UX_ATTEMPT && exact(params, [':p0']) && params[':p0'] === KEY && uxAttemptReads < 2) {
          uxAttemptReads++;
          return capture('attempt_read', () => db.get(UX_ATTEMPT, params));
        }
        if (sql === CONFIG && exact(params, []) && configReads < 2) {
          configReads++;
          return capture(configReads === 1 ? 'config_read' : 'config_reread', () => db.get(CONFIG, {}));
        }
        if (sql === ATTEMPT && exact(params, [':p0']) && params[':p0'] === KEY && attemptReads === 0) {
          attemptReads++;
          return capture('attempt_read', () => db.get(ATTEMPT, params));
        }
        return refuse();
      },
      async run(sql, params) {
        if (![RESERVATION, UX_INSERT].includes(sql) || !exact(params, sql === UX_INSERT ? [':p0', ':p1', ':p2', ':p3', ':p4', ':p5', ':p6'] : [':p0', ':p1', ':p2', ':p3', ':p4', ':p5']) || (sql === UX_INSERT && params[':p6'] !== KEY) || params[':p0'] !== KEY || params[':p1'] !== 'notify' || params[':p2'] !== config.owner_id || params[':p3'] !== HASH || !positive(params[':p4']) || params[':p5'] !== null || configReads !== 2 || attemptReads !== 1 || botReads !== 1 || digests !== 1) return refuse();
        // Never execute the VALUES reservation. Only the fixed zero-row SELECT
        // form can reach sdk db.run, with this same checked parameter object.
        await capture('null_binding', async () => {
          const row = await db.get('SELECT :p0 IS NULL AS n', { ':p0': null });
          if (row?.n !== 1) throw new Error('fixed_preflight_null_result');
        });
        try {
          await capture('reservation_explain', async () => {
            const explanation = await db.get('EXPLAIN ' + sql, params);
            if (!record(explanation)) throw new Error('fixed_preflight_explain_result');
          });
        } catch { report.explain_category = report.error_category; }
        await capture('zero_row_run', async () => {
          const zeroParams = Object.fromEntries(Object.entries(params).filter(([key]) => key !== ':p6'));
          const result = await db.run(ZERO_ROW, zeroParams);
          if (!record(result) || result.rowsAffected !== 0) throw new Error('fixed_preflight_zero_row_result');
        });
        report.phase = 'reservation_verified'; report.passed = true;
        throw new Error('fixed_preflight_stop_before_reservation');
      },
    };
    const guardedApi = {
      async getMe() {
        if (botReads !== 0) return refuse();
        botReads++;
        return capture('bot_identity', () => api.getMe());
      },
    };
    const guardedCrypto = { subtle: {
      async digest(algorithm, bytes) {
        if (digests !== 0 || algorithm !== 'SHA-256' || bytes?.length !== 3 || bytes[0] !== 97 || bytes[1] !== 98 || bytes[2] !== 99) return refuse();
        digests++;
        return capture('digest', () => globalThis.crypto.subtle.digest(algorithm, bytes));
      },
    } };
    await createRuntime({ db: guardedDb, api: guardedApi, BotApiError, crypto: guardedCrypto })(
      { operation: 'notify', args: { notification_key: 'fixed_read_only_preflight_never_send', text: 'abc' } },
      { contract: 'dot-bridge-management-v1', owner_id: config.owner_id, bot_id: config.bot_id },
    );
  } catch { /* The report carries only an allowlisted name, never raw details. */ }
  return report;
}
