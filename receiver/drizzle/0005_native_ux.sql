CREATE TABLE `telegram_ux_event_metadata` (
	`update_id` integer PRIMARY KEY NOT NULL,
	`route_json` text NOT NULL,
	`source_json` text NOT NULL,
	`choice_json` text
);
--> statement-breakpoint
CREATE TABLE `telegram_ux_event_registrations` (
	`subscription_id` text NOT NULL,
	`event_name` text NOT NULL,
	`state` text DEFAULT 'disabled' NOT NULL,
	`version` integer DEFAULT 2 NOT NULL,
	PRIMARY KEY(`subscription_id`, `event_name`)
);
