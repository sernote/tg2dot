CREATE TABLE `mcp_event_delivery` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`event_id` text NOT NULL,
	`occurred_at` text NOT NULL,
	`state` text NOT NULL,
	`attempts` integer NOT NULL,
	`result_code` text,
	`http_status` integer
);
--> statement-breakpoint
CREATE TABLE `mcp_event_lease` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mcp_event_subscription` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`probe_key` text NOT NULL,
	`url` text,
	`secret` text,
	`previous_secret` text,
	`previous_until` integer,
	`state` text NOT NULL,
	`verification_window_started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`verified_at` integer,
	`verification_attempts` integer NOT NULL
);
