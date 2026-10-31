CREATE TABLE `telegram_ux_attempt_metadata` (
	`transport_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`payload_version` integer NOT NULL,
	`payload_sha256` text NOT NULL,
	`route_json` text NOT NULL,
	`content_kind` text NOT NULL,
	`question_id` text
);
--> statement-breakpoint
CREATE TABLE `telegram_ux_feature_state` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer DEFAULT 0 NOT NULL,
	`topic_activation_at` integer
);
