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
