CREATE TABLE telegram_recovery_wake (
 user_id TEXT NOT NULL,
 wake_id TEXT NOT NULL,
 minute_slot INTEGER NOT NULL,
 admitted_at INTEGER NOT NULL,
 lease_until INTEGER NOT NULL,
 state TEXT NOT NULL CHECK (state IN ('active','finished','uncertain')),
 PRIMARY KEY (user_id,wake_id),
 UNIQUE (user_id,minute_slot),
 CHECK (length(wake_id)=64),
 CHECK (lease_until>=admitted_at)
);
--> statement-breakpoint
CREATE INDEX telegram_recovery_wake_lease ON telegram_recovery_wake(user_id,state,lease_until);
