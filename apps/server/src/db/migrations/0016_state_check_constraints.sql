-- Stop before any DDL. Report only the field, without exposing or rewriting the row.
-- NOT IN leaves NULL alone, preserving the existing nullability of each column.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "accounts" WHERE "status" NOT IN ('active', 'suspended')) THEN
    RAISE EXCEPTION 'Unknown state in accounts.status' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "accounts" WHERE "admission" NOT IN ('admitted', 'waiting')) THEN
    RAISE EXCEPTION 'Unknown state in accounts.admission' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "approvals" WHERE "decision" NOT IN ('approved', 'denied', 'expired', 'auto')) THEN
    RAISE EXCEPTION 'Unknown state in approvals.decision' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "devices" WHERE "status" NOT IN ('pending', 'active', 'revoked')) THEN
    RAISE EXCEPTION 'Unknown state in devices.status' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "pairing_requests" WHERE "status" NOT IN ('pending', 'confirmed')) THEN
    RAISE EXCEPTION 'Unknown state in pairing_requests.status' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "tool_calls" WHERE "decision" NOT IN ('requested', 'not_required', 'approved', 'denied')) THEN
    RAISE EXCEPTION 'Unknown state in tool_calls.decision' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "tool_calls" WHERE "outcome" NOT IN ('running', 'ok', 'failed', 'unknown')) THEN
    RAISE EXCEPTION 'Unknown state in tool_calls.outcome' USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM "waitlist_entries" WHERE "status" NOT IN ('waiting', 'admitted')) THEN
    RAISE EXCEPTION 'Unknown state in waitlist_entries.status' USING ERRCODE = '23514';
  END IF;
END;
$$;
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_status" CHECK ("accounts"."status" IN ('active', 'suspended'));--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_admission" CHECK ("accounts"."admission" IN ('admitted', 'waiting'));--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "ck_approvals_decision" CHECK ("approvals"."decision" IN ('approved', 'denied', 'expired', 'auto'));--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "ck_devices_status" CHECK ("devices"."status" IN ('pending', 'active', 'revoked'));--> statement-breakpoint
ALTER TABLE "pairing_requests" ADD CONSTRAINT "ck_pairing_requests_status" CHECK ("pairing_requests"."status" IN ('pending', 'confirmed'));--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "ck_tool_calls_decision" CHECK ("tool_calls"."decision" IN ('requested', 'not_required', 'approved', 'denied'));--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "ck_tool_calls_outcome" CHECK ("tool_calls"."outcome" IN ('running', 'ok', 'failed', 'unknown'));--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "ck_waitlist_entries_status" CHECK ("waitlist_entries"."status" IN ('waiting', 'admitted'));
