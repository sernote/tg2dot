-- Fixed additive schema. No credentials or owner identifiers.
CREATE TABLE IF NOT EXISTS dot_bridge_config (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
    bot_id INTEGER NOT NULL CHECK (bot_id > 0),
    chat_id INTEGER NOT NULL CHECK (chat_id > 0),
    sender_id INTEGER NOT NULL CHECK (sender_id = chat_id),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
  );

CREATE TABLE IF NOT EXISTS dot_bridge_attempts (
    attempt_key TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('reply', 'complete', 'notify')),
    owner_id TEXT NOT NULL,
    text_hash TEXT NOT NULL CHECK (length(text_hash) = 64),
    state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'rejected', 'ambiguous')),
    attempted_at INTEGER NOT NULL,
    telegram_message_id INTEGER,
    result_code TEXT,
    telegram_http_status INTEGER,
    rejection_reason TEXT
  );

CREATE TABLE IF NOT EXISTS dot_bridge_progress (
    event_key TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL,
    began_at INTEGER NOT NULL,
    reaction_state TEXT NOT NULL CHECK (reaction_state IN ('sending', 'sent', 'rejected', 'ambiguous')),
    draft_state TEXT NOT NULL CHECK (draft_state IN ('not_started', 'sending', 'sent', 'rejected', 'ambiguous')),
    last_draft_at INTEGER NOT NULL,
    last_draft_text TEXT NOT NULL DEFAULT ''
  );

CREATE TABLE IF NOT EXISTS dot_bridge_operations (
    event_key TEXT PRIMARY KEY NOT NULL,
    holder TEXT NOT NULL,
    started_at INTEGER NOT NULL
  );
