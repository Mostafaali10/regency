-- D29: there is no device-side approval for any tool. The table that held one decision per call
-- goes, and so does the column that recorded which decision a call was waiting on.
--
-- `outcome` and `error_code` stay: they are the trail. A row that was mid-prompt when this ran
-- keeps its outcome, and nothing is rewritten.
--
-- The rows are not exported first. D29 records the change, the beta is 5-10 people, and the audit
-- trail of what actually happened (tool_calls, audit_events) is untouched by this migration.
ALTER TABLE "approvals" DROP CONSTRAINT IF EXISTS "ck_approvals_decision";--> statement-breakpoint
ALTER TABLE "tool_calls" DROP CONSTRAINT IF EXISTS "ck_tool_calls_decision";--> statement-breakpoint
DROP TABLE IF EXISTS "approvals";--> statement-breakpoint
ALTER TABLE "tool_calls" DROP COLUMN IF EXISTS "decision";
