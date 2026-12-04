CREATE TABLE `mcp_event_delivery` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`event_id` text NOT NULL,
	`occurred_at` text NOT NULL,
	`state` text NOT NULL,
	`attempts` integer NOT NULL,
	`result_code` text,
	`http_status` integer
);
--> statement-breakpoint
CREATE TABLE `mcp_event_lease` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mcp_event_subscription` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`probe_key` text NOT NULL,
	`url` text,
	`secret` text,
	`previous_secret` text,
	`previous_until` integer,
	`state` text NOT NULL,
	`verification_window_started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`verified_at` integer,
	`verification_attempts` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `probe_events` (
	`event_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` text NOT NULL,
	`message` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `probe_owner` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_binding` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`sender_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	`update_id` integer NOT NULL,
	`candidate_ref` text NOT NULL,
	`bound_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_bridge_completion` (
	`event_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`text_hash` text NOT NULL,
	`state` text NOT NULL,
	`attempted_at` text NOT NULL,
	`telegram_message_id` integer NOT NULL,
	`result_code` text
);
--> statement-breakpoint
CREATE TABLE `telegram_bridge_config` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`receiver_url` text NOT NULL,
	`secret_hash` text NOT NULL,
	`activated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE telegram_bridge_indications (
  request_key TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'finished', 'waiting', 'expired')),
  generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation BETWEEN 0 AND 9007199254740991),
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'typing')),
  began_at INTEGER NOT NULL CHECK (began_at >= 0),
  refreshed_at INTEGER NOT NULL CHECK (refreshed_at >= began_at),
  expires_at INTEGER NOT NULL CHECK (expires_at >= began_at)
);
--> statement-breakpoint
CREATE TABLE `telegram_bridge_operation` (
	`event_key` text PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_bridge_outbox` (
	`event_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	`update_id` integer NOT NULL,
	`text_hash` text NOT NULL,
	`state` text NOT NULL,
	`attempted_at` text NOT NULL,
	`telegram_message_id` integer,
	`result_code` text
);
--> statement-breakpoint
CREATE TABLE `telegram_bridge_progress` (
	`event_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`began_at` integer NOT NULL,
	`reaction_state` text NOT NULL,
	`draft_state` text NOT NULL,
	`last_draft_at` integer NOT NULL,
	`last_draft_text` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_candidates` (
	`candidate_ref` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`sender_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	`update_id` integer NOT NULL,
	`challenge_hash` text NOT NULL,
	`message_date` integer NOT NULL,
	`observed_at` integer NOT NULL,
	`sender_label` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_command_cleanup` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`snapshot_sha256` text NOT NULL,
	`before_json` text NOT NULL,
	`after_json` text,
	`outcomes_json` text NOT NULL,
	`state` text NOT NULL,
	`result_code` text,
	`attempted_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_lease` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_outbox` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`state` text NOT NULL,
	`attempted_at` text NOT NULL,
	`telegram_message_id` integer,
	`result_code` text
);
--> statement-breakpoint
CREATE TABLE `telegram_owner_outbox` (
	`notification_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`text_hash` text NOT NULL,
	`state` text NOT NULL,
	`attempted_at` text NOT NULL,
	`telegram_message_id` integer,
	`result_code` text,
	`telegram_http_status` integer,
	`rejection_reason` text
);
--> statement-breakpoint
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
--> statement-breakpoint
CREATE INDEX telegram_recovery_wake_lease ON telegram_recovery_wake(user_id,state,lease_until);
--> statement-breakpoint
CREATE TABLE `telegram_serverless_native_migration` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`phase` text NOT NULL,
	`source_hash` text NOT NULL,
	`revision` integer,
	`result_code` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_serverless_route_state` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`mode` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_serverless_transport` (
	`key` text PRIMARY KEY NOT NULL,
	`base_key` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`operation` text NOT NULL,
	`text_hash` text,
	`state` text NOT NULL,
	`result_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_serverless_ux_upgrade` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`sender_id` integer NOT NULL,
	`phase` text NOT NULL,
	`baseline_revision` integer NOT NULL,
	`target_revision` integer NOT NULL,
	`baseline_hash` text NOT NULL,
	`source_hash` text NOT NULL,
	`pending_operation` text,
	`updated_at` text NOT NULL,
	CONSTRAINT "telegram_ux_upgrade_singleton" CHECK("telegram_serverless_ux_upgrade"."singleton" = 1),
	CONSTRAINT "telegram_ux_upgrade_bot" CHECK("telegram_serverless_ux_upgrade"."bot_id" > 0),
	CONSTRAINT "telegram_ux_upgrade_chat" CHECK("telegram_serverless_ux_upgrade"."chat_id" > 0 AND "telegram_serverless_ux_upgrade"."sender_id" = "telegram_serverless_ux_upgrade"."chat_id"),
	CONSTRAINT "telegram_ux_upgrade_revision" CHECK("telegram_serverless_ux_upgrade"."baseline_revision" = 1 AND "telegram_serverless_ux_upgrade"."target_revision" = 2),
	CONSTRAINT "telegram_ux_upgrade_phase" CHECK("telegram_serverless_ux_upgrade"."phase" IN ('preparing','prepared','deploying','deployed','webhook_ready','native_active','active','paused','rich_native_active','rich_active','rich_paused'))
);
--> statement-breakpoint
CREATE TABLE `telegram_serverless_verification` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`secret_hash` text NOT NULL,
	`bot_id` integer NOT NULL,
	`state` text NOT NULL,
	`result_code` text,
	`checked_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_ux_attempt_metadata` (
	`transport_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`payload_version` integer NOT NULL,
	`payload_sha256` text NOT NULL,
	`route_json` text NOT NULL,
	`content_kind` text NOT NULL,
	`reply_message_id` integer,
	`topic_key` text,
	CONSTRAINT "telegram_ux_reply_target_positive" CHECK("telegram_ux_attempt_metadata"."reply_message_id" > 0)
);
--> statement-breakpoint
CREATE TABLE `telegram_ux_feature_state` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer DEFAULT 0 NOT NULL,
	`topic_activation_at` integer
);
--> statement-breakpoint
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
	`result_code` text,
	`telegram_http_status` integer,
	`rejection_reason` text
);
