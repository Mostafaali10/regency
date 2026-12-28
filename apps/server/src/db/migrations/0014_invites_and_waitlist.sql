ALTER TABLE "accounts" ADD COLUMN "invite_code" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "invite_quota" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "admission" text DEFAULT 'admitted' NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "invited_by_account_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "admitted_at" timestamp with time zone;--> statement-breakpoint
-- Every account that already exists gets its code here, not on first read: a person whose
-- dashboard has never been opened still has a link to share. Ten hex characters from md5 is not
-- the alphabet the code generator uses, and it does not need to be: both are opaque strings of the
-- same length, and the unique index below is what makes either one resolve to a single account.
UPDATE "accounts" SET "invite_code" = substr(md5("id"::text || random()::text), 1, 10) WHERE "invite_code" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_accounts_invite_code" ON "accounts" USING btree ("invite_code");--> statement-breakpoint
CREATE TABLE "invite_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inviter_account_id" uuid NOT NULL,
	"invitee_account_id" uuid NOT NULL,
	"code" text NOT NULL,
	"redeemed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "waitlist_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email_hash" text NOT NULL,
	"email_encrypted" text NOT NULL,
	"auth_user_id" text,
	"account_id" uuid,
	"status" text DEFAULT 'waiting' NOT NULL,
	"source" text DEFAULT 'landing' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"admitted_at" timestamp with time zone,
	"admitted_by" uuid
);
--> statement-breakpoint
ALTER TABLE "invite_redemptions" ADD CONSTRAINT "invite_redemptions_inviter_account_id_accounts_id_fk" FOREIGN KEY ("inviter_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_redemptions" ADD CONSTRAINT "invite_redemptions_invitee_account_id_accounts_id_fk" FOREIGN KEY ("invitee_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_invite_redemptions_invitee" ON "invite_redemptions" USING btree ("invitee_account_id");--> statement-breakpoint
CREATE INDEX "idx_invite_redemptions_inviter" ON "invite_redemptions" USING btree ("inviter_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_waitlist_entries_email" ON "waitlist_entries" USING btree ("email_hash");--> statement-breakpoint
CREATE INDEX "idx_waitlist_entries_requested" ON "waitlist_entries" USING btree ("requested_at");
