CREATE TABLE `telegram_serverless_ux_upgrade` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`bot_id` integer NOT NULL,
	`chat_id` integer NOT NULL,
	`sender_id` integer NOT NULL,
	`phase` text NOT NULL,
	`baseline_revision` integer NOT NULL,
	`target_revision` integer NOT NULL,
	`baseline_hash` text NOT NULL,
	`source_hash` text NOT NULL,
	`pending_operation` text,
	`updated_at` text NOT NULL,
	CONSTRAINT "telegram_ux_upgrade_singleton" CHECK("telegram_serverless_ux_upgrade"."singleton" = 1),
	CONSTRAINT "telegram_ux_upgrade_bot" CHECK("telegram_serverless_ux_upgrade"."bot_id" > 0),
	CONSTRAINT "telegram_ux_upgrade_chat" CHECK("telegram_serverless_ux_upgrade"."chat_id" > 0 AND "telegram_serverless_ux_upgrade"."sender_id" = "telegram_serverless_ux_upgrade"."chat_id"),
	CONSTRAINT "telegram_ux_upgrade_revision" CHECK("telegram_serverless_ux_upgrade"."baseline_revision" = 1 AND "telegram_serverless_ux_upgrade"."target_revision" = 2),
	CONSTRAINT "telegram_ux_upgrade_phase" CHECK("telegram_serverless_ux_upgrade"."phase" IN ('preparing','prepared','deploying','deployed','webhook_ready','native_active','active','paused','rich_native_active','rich_active','rich_paused'))
);
