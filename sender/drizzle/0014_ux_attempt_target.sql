ALTER TABLE `telegram_ux_attempt_metadata` ADD COLUMN `reply_message_id` integer CONSTRAINT `telegram_ux_reply_target_positive` CHECK (`reply_message_id` > 0);
--> statement-breakpoint
ALTER TABLE `telegram_ux_attempt_metadata` ADD COLUMN `topic_key` text;
