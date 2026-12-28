ALTER TABLE outbox ADD COLUMN http_status INTEGER;
--> statement-breakpoint
ALTER TABLE outbox ADD COLUMN telegram_error_code INTEGER;
--> statement-breakpoint
ALTER TABLE outbox ADD COLUMN failure_reason TEXT;
