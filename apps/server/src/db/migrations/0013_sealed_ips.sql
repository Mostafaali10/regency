ALTER TABLE "sessions" ALTER COLUMN "ip" TYPE text USING "ip"::text;
--> statement-breakpoint
ALTER TABLE "audit_events" ALTER COLUMN "ip" TYPE text USING "ip"::text;
