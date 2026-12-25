ALTER TABLE "step_ups" ADD COLUMN "binding" text;--> statement-breakpoint
ALTER TABLE "step_ups" ADD COLUMN "signer_id" uuid;--> statement-breakpoint
ALTER TABLE "step_ups" ADD CONSTRAINT "step_ups_signer_id_passkeys_id_fk" FOREIGN KEY ("signer_id") REFERENCES "public"."passkeys"("id") ON DELETE cascade ON UPDATE no action;