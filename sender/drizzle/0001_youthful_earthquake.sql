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
