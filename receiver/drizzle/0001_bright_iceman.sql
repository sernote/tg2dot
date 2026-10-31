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
ALTER TABLE `telegram_updates` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `subscription_id` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `event_id` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `envelope` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `next_attempt_at` integer;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `result_code` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `http_status` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `telegram_update_event_id` ON `telegram_updates` (`event_id`);