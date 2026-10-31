CREATE TABLE `telegram_serverless_native_migration` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`phase` text NOT NULL,
	`source_hash` text NOT NULL,
	`revision` integer,
	`result_code` text,
	`updated_at` text NOT NULL
);
