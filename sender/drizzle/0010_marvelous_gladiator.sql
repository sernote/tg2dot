CREATE TABLE `telegram_serverless_verification` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`secret_hash` text NOT NULL,
	`bot_id` integer NOT NULL,
	`state` text NOT NULL,
	`result_code` text,
	`checked_at` text NOT NULL
);
