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
CREATE TABLE `telegram_bridge_operation` (
	`event_key` text PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_bridge_progress` (
	`event_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`began_at` integer NOT NULL,
	`reaction_state` text NOT NULL,
	`draft_state` text NOT NULL,
	`last_draft_at` integer NOT NULL
);
