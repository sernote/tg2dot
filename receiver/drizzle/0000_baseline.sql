CREATE TABLE `receiver_control` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`accept_after` integer NOT NULL,
	`armed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `receiver_lease` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `receiver_owner` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bound_at` integer NOT NULL,
	`bootstrap_sealed` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `receiver_subscription` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`id` text NOT NULL,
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
CREATE TABLE `telegram_relay_provenance` (
	`user_id` text NOT NULL,
	`relay_version` integer NOT NULL,
	`update_id` integer NOT NULL,
	`payload_sha256` text NOT NULL,
	`terminal_reason` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `relay_version`, `update_id`, `payload_sha256`)
);
--> statement-breakpoint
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
	`state` text NOT NULL,
	`user_id` text,
	`subscription_id` text,
	`event_id` text,
	`envelope` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`result_code` text,
	`http_status` integer,
	`context_json` text DEFAULT '{}' NOT NULL,
	`attachments_json` text DEFAULT '[]' NOT NULL,
	`callback_attempt_started_at_ms` integer,
	`callback_response_at_ms` integer,
	`first_callback_accepted_at_ms` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `telegram_update_event_id` ON `telegram_updates` (`event_id`);--> statement-breakpoint
CREATE TABLE `telegram_ux_event_metadata` (
	`update_id` integer PRIMARY KEY NOT NULL,
	`route_json` text NOT NULL,
	`source_json` text NOT NULL
);
