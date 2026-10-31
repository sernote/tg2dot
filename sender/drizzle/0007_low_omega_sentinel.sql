CREATE TABLE `telegram_command_cleanup` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`snapshot_sha256` text NOT NULL,
	`before_json` text NOT NULL,
	`after_json` text,
	`outcomes_json` text NOT NULL,
	`state` text NOT NULL,
	`result_code` text,
	`attempted_at` text NOT NULL
);
