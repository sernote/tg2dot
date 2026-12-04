-- Recreate the changed legacy table definitions for the upgrade regression.
DROP TABLE telegram_updates;
DROP TABLE telegram_ux_event_metadata;
CREATE TABLE `receiver_choice_subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`message_subscription_id` text NOT NULL,
	`url` text NOT NULL,
	`secret` text,
	`previous_secret` text,
	`previous_until` integer,
	`state` text NOT NULL,
	`verification_window_started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`verified_at` integer,
	`verification_attempts` integer NOT NULL
);
CREATE TABLE `telegram_updates` (
	`update_id` integer PRIMARY KEY NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`sender_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	`message_date` integer NOT NULL,
	`received_at` integer NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`state` text NOT NULL
, `user_id` text, `subscription_id` text, `event_id` text, `envelope` text, `attempts` integer DEFAULT 0 NOT NULL, `next_attempt_at` integer, `result_code` text, `http_status` integer, `context_json` text DEFAULT '{}' NOT NULL, `attachments_json` text DEFAULT '[]' NOT NULL, `callback_attempt_started_at_ms` integer, `callback_response_at_ms` integer, `first_callback_accepted_at_ms` integer);
CREATE TABLE `telegram_ux_event_metadata` (
	`update_id` integer PRIMARY KEY NOT NULL,
	`route_json` text NOT NULL,
	`source_json` text NOT NULL,
	`choice_json` text
);
CREATE TABLE `telegram_ux_event_registrations` (
	`subscription_id` text NOT NULL,
	`event_name` text NOT NULL,
	`state` text DEFAULT 'disabled' NOT NULL,
	`version` integer DEFAULT 2 NOT NULL,
	PRIMARY KEY(`subscription_id`, `event_name`)
);
CREATE UNIQUE INDEX `telegram_update_event_id` ON `telegram_updates` (`event_id`);
