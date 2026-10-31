CREATE TABLE `telegram_bridge_config` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`receiver_url` text NOT NULL,
	`secret_hash` text NOT NULL,
	`activated_at` integer NOT NULL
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
