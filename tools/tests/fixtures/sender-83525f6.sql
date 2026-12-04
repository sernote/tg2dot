-- Recreate the changed legacy table definitions for the upgrade regression.
DROP TABLE telegram_bridge_indications;
DROP TABLE telegram_bridge_progress;
DROP TABLE telegram_recovery_wake;
DROP TABLE telegram_ux_attempt_metadata;
DROP TABLE telegram_ux_feature_state;
DROP TABLE telegram_voice_test_outbox;
CREATE TABLE telegram_bridge_indications (
  request_key TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'finished', 'waiting', 'expired')),
  generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation BETWEEN 0 AND 9007199254740991),
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'typing')),
  began_at INTEGER NOT NULL CHECK (began_at >= 0),
  refreshed_at INTEGER NOT NULL CHECK (refreshed_at >= began_at),
  expires_at INTEGER NOT NULL CHECK (expires_at >= began_at)
);
CREATE TABLE `telegram_bridge_progress` (
	`event_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`began_at` integer NOT NULL,
	`reaction_state` text NOT NULL,
	`draft_state` text NOT NULL,
	`last_draft_at` integer NOT NULL
, `last_draft_text` text DEFAULT '' NOT NULL);
CREATE TABLE telegram_recovery_wake (
 user_id TEXT NOT NULL,
 wake_id TEXT NOT NULL,
 minute_slot INTEGER NOT NULL,
 admitted_at INTEGER NOT NULL,
 lease_until INTEGER NOT NULL,
 state TEXT NOT NULL CHECK (state IN ('active','finished','uncertain')),
 PRIMARY KEY (user_id,wake_id),
 UNIQUE (user_id,minute_slot),
 CHECK (length(wake_id)=64),
 CHECK (lease_until>=admitted_at)
);
CREATE TABLE `telegram_ux_attempt_metadata` (
	`transport_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`payload_version` integer NOT NULL,
	`payload_sha256` text NOT NULL,
	`route_json` text NOT NULL,
	`content_kind` text NOT NULL,
	`question_id` text
, `reply_message_id` integer CONSTRAINT `telegram_ux_reply_target_positive` CHECK (`reply_message_id` > 0), `topic_key` text);
CREATE TABLE `telegram_ux_feature_state` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer DEFAULT 0 NOT NULL,
	`topic_activation_at` integer
, `question_admission_enabled` integer DEFAULT 0 NOT NULL);
CREATE TABLE `telegram_voice_test_outbox` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`event_key` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	`update_id` integer NOT NULL,
	`audio_sha256` text NOT NULL,
	`state` text NOT NULL,
	`attempted_at` text NOT NULL,
	`telegram_message_id` integer,
	`result_code` text
, `telegram_http_status` integer, `rejection_reason` text);
CREATE INDEX telegram_recovery_wake_lease ON telegram_recovery_wake(user_id,state,lease_until);
