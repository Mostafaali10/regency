ALTER TABLE "accounts" ALTER COLUMN "google_sub" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "auth_user_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_accounts_auth_user_id" ON "accounts" USING btree ("auth_user_id");