CREATE TABLE "operator_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	CONSTRAINT "operator_invitations_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "invitation_terminal_state" CHECK ("operator_invitations"."revoked_at" is null or "operator_invitations"."redeemed_at" is null)
);
