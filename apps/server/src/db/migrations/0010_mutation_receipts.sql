CREATE TABLE "mutation_receipts" (
	"action_id" text PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"device_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"args_hash" "bytea" NOT NULL,
	"receipt" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_mutation_receipts_created" ON "mutation_receipts" USING btree ("created_at");