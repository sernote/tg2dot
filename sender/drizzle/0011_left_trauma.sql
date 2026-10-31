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
