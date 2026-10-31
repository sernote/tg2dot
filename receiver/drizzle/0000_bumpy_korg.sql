CREATE TABLE `receiver_owner` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bound_at` integer NOT NULL,
	`bootstrap_sealed` integer NOT NULL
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
	`state` text NOT NULL
);
