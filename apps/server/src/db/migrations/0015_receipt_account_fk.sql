-- Never infer ownership from a device or discard a retry claim.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "mutation_receipts" r
    WHERE NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."id" = r."account_id")
  ) THEN
    RAISE EXCEPTION 'Unmatched mutation receipt account' USING ERRCODE = '23503';
  END IF;
END;
$$;
--> statement-breakpoint
ALTER TABLE "mutation_receipts" ADD CONSTRAINT "mutation_receipts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;
