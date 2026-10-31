CREATE TABLE `telegram_relay_provenance` (
	`user_id` text NOT NULL,
	`relay_version` integer NOT NULL,
	`update_id` integer NOT NULL,
	`payload_sha256` text NOT NULL,
	`terminal_reason` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `relay_version`, `update_id`, `payload_sha256`)
);
