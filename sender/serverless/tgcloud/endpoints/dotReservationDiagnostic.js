import { db, api, BotApiError } from 'sdk';
import { createRuntimeEntry, runtimeModuleLoadCapabilities } from './dotBridge.js';

// Fixed INSERT diagnostic. It may reserve one permanent synthetic attempt, but
// real Telegram send/edit/draft methods are never exposed or even selected.
const BOOTSTRAP = 'SELECT owner_id,bot_id,chat_id,sender_id,enabled FROM dot_bridge_config WHERE singleton=1';
const CONFIG = 'SELECT * FROM dot_bridge_config WHERE singleton=1';
const UX_TABLE = "SELECT name FROM sqlite_master WHERE type='table' AND name='dot_bridge_ux_attempts'";
const UX_ATTEMPT = 'SELECT attempt_key FROM dot_bridge_ux_attempts WHERE attempt_key=:p0';
const UX_INSERT = "INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) SELECT :p0,:p1,:p2,:p3,'sending',:p4,:p5 WHERE NOT EXISTS (SELECT 1 FROM dot_bridge_ux_attempts WHERE attempt_key=:p6)";
const ATTEMPT = 'SELECT * FROM dot_bridge_attempts WHERE attempt_key=:p0';
const INSERT = "INSERT OR IGNORE INTO dot_bridge_attempts (attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES (:p0,:p1,:p2,:p3,'sending',:p4,:p5)";
const UPDATE = 'UPDATE dot_bridge_attempts SET state=:p0,telegram_message_id=:p1,result_code=:p2,telegram_http_status=:p3,rejection_reason=:p4 WHERE attempt_key=:p5';
const KEY = 'notify:serverless_reservation_diagnostic_20261023';
const HASH = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const NAMES = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'BotApiError', 'AggregateError'];
const STATES = ['sending', 'sent', 'rejected', 'ambiguous'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
const positive = value => Number.isSafeInteger(value) && value > 0;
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

export default async function dotReservationDiagnostic(input = {}, ctx = {}) {
  const report = { diagnostic_version: 1, ok: false, phase: 'unexpected_path', error_name: null, error_category: null, attempt_found: false, state: null, send_blocked: false, no_message_sent: true, lifecycle: {
    module_crypto: runtimeModuleLoadCapabilities.crypto,
    module_subtle: runtimeModuleLoadCapabilities.subtle,
    request_crypto: typeof globalThis.crypto === 'object',
    request_subtle: typeof globalThis.crypto?.subtle === 'object',
  } };
  if (!exact(input, []) || !exact(ctx, ['contract', 'owner_id', 'bot_id']) || ctx.contract !== 'dot-bridge-management-v1' || typeof ctx.owner_id !== 'string' || !ctx.owner_id || !positive(ctx.bot_id)) return report;
  const capture = async (phase, action) => {
    if (report.error_name === null) report.phase = phase;
    try { return await action(); }
    catch (error) {
      if (report.error_name === null) {
        report.phase = phase;
        report.error_name = NAMES.includes(error?.name) ? error.name : 'UnknownError';
        report.error_category = errorCategory(error);
      }
      throw error;
    }
  };
  const refuse = () => { report.phase = 'unexpected_path'; throw new Error('fixed_diagnostic_guard'); };
  try {
    const config = await capture('config_read', () => db.get(BOOTSTRAP, {}));
    if (!config || typeof config.owner_id !== 'string' || !config.owner_id || !positive(config.bot_id) || !positive(config.chat_id) || config.chat_id !== config.sender_id || config.enabled !== 1 || ctx.owner_id !== config.owner_id || ctx.bot_id !== config.bot_id) return report;
    let configReads = 0, attemptReads = 0, inserts = 0, updates = 0, botReads = 0, digests = 0;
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
        if (sql === CONFIG && exact(params, []) && configReads < 3) {
          configReads++;
          return capture(configReads === 1 ? 'config_read' : 'config_reread', () => db.get(CONFIG, {}));
        }
        if (sql === ATTEMPT && exact(params, [':p0']) && params[':p0'] === KEY && attemptReads < 2) {
          attemptReads++;
          return capture('attempt_read', () => db.get(ATTEMPT, params));
        }
        return refuse();
      },
      async run(sql, params) {
        if (!exact(params, sql === UX_INSERT ? [':p0', ':p1', ':p2', ':p3', ':p4', ':p5', ':p6'] : [':p0', ':p1', ':p2', ':p3', ':p4', ':p5']) || (sql === UX_INSERT && params[':p6'] !== KEY)) return refuse();
        if ([INSERT, UX_INSERT].includes(sql) && inserts === 0 && params[':p0'] === KEY && params[':p1'] === 'notify' && params[':p2'] === config.owner_id && params[':p3'] === HASH && positive(params[':p4']) && params[':p5'] === null && botReads === 1 && digests === 1) {
          inserts++;
          return capture('reservation_insert', () => db.run(sql, params));
        }
        if (sql === UPDATE && inserts === 1 && updates === 0 && report.send_blocked && params[':p0'] === 'ambiguous' && params[':p1'] === null && params[':p2'] === 'telegram_network_uncertain' && params[':p3'] === null && params[':p4'] === null && params[':p5'] === KEY) {
          updates++;
          return capture('result_persist', () => db.run(UPDATE, params));
        }
        return refuse();
      },
    };
    const guardedApi = {
      async getMe() {
        if (botReads !== 0) return refuse();
        botReads++;
        return capture('bot_identity', () => api.getMe());
      },
      async sendMessage(params) {
        if (report.send_blocked || inserts !== 1 || !exact(params, ['chat_id', 'text', 'link_preview_options']) || params.chat_id !== config.chat_id || params.text !== 'abc' || !exact(params.link_preview_options, ['is_disabled']) || params.link_preview_options.is_disabled !== true) return refuse();
        // This local function is NOT the SDK method. No api.sendMessage access.
        report.send_blocked = true; report.phase = 'send_blocked';
        throw new Error('fixed_diagnostic_local_send_block');
      },
    };
    const guardedCrypto = { subtle: {
      async digest(algorithm, bytes) {
        if (digests !== 0 || algorithm !== 'SHA-256' || bytes?.length !== 3 || bytes[0] !== 97 || bytes[1] !== 98 || bytes[2] !== 99) return refuse();
        digests++;
        return capture('digest', () => globalThis.crypto.subtle.digest(algorithm, bytes));
      },
    } };
    const result = await createRuntimeEntry({ db: guardedDb, api: guardedApi, BotApiError, crypto: guardedCrypto })(
      { operation: 'notify', args: { notification_key: 'serverless_reservation_diagnostic_20261023', text: 'abc' } },
      { contract: ctx.contract, owner_id: ctx.owner_id, bot_id: ctx.bot_id },
    );
    const row = await capture('attempt_readback', () => db.get(ATTEMPT, { ':p0': KEY }));
    report.attempt_found = !!row;
    report.state = STATES.includes(row?.state) ? row.state : null;
    const confirmed = row?.owner_id === config.owner_id && row.kind === 'notify' && row.text_hash === HASH && row.state === 'ambiguous' && row.result_code === 'telegram_network_uncertain' && row.telegram_message_id === null;
    if (report.error_name === null && confirmed && result.status === 'ambiguous' && (report.send_blocked || result.replayed === true)) {
      report.ok = true; report.phase = report.send_blocked ? 'diagnostic_complete' : 'already_recorded';
    }
  } catch { /* Never expose raw SDK errors or data. */ }
  return report;
}
