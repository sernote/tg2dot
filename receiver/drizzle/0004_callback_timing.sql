ALTER TABLE `telegram_updates` ADD `callback_attempt_started_at_ms` integer;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `callback_response_at_ms` integer;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `first_callback_accepted_at_ms` integer;