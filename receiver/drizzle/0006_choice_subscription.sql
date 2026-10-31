CREATE TABLE `receiver_choice_subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`message_subscription_id` text NOT NULL,
	`url` text NOT NULL,
	`secret` text,
	`previous_secret` text,
	`previous_until` integer,
	`state` text NOT NULL,
	`verification_window_started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`verified_at` integer,
	`verification_attempts` integer NOT NULL
);
