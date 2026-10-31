CREATE TABLE `telegram_owner_outbox` (
	`notification_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`text_hash` text NOT NULL,
	`state` text NOT NULL,
	`attempted_at` text NOT NULL,
	`telegram_message_id` integer,
	`result_code` text,
	`telegram_http_status` integer,
	`rejection_reason` text
);
