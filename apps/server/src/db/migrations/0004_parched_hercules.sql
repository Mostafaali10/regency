ALTER TABLE "auth_oauth_access_token" DROP CONSTRAINT "auth_oauth_access_token_client_id_auth_oauth_client_id_fk";
--> statement-breakpoint
ALTER TABLE "auth_oauth_client_resource" DROP CONSTRAINT "auth_oauth_client_resource_client_id_auth_oauth_client_id_fk";
--> statement-breakpoint
ALTER TABLE "auth_oauth_consent" DROP CONSTRAINT "auth_oauth_consent_client_id_auth_oauth_client_id_fk";
--> statement-breakpoint
ALTER TABLE "auth_oauth_refresh_token" DROP CONSTRAINT "auth_oauth_refresh_token_client_id_auth_oauth_client_id_fk";
--> statement-breakpoint
ALTER TABLE "auth_oauth_access_token" ADD CONSTRAINT "auth_oauth_access_token_client_id_auth_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."auth_oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_oauth_client_resource" ADD CONSTRAINT "auth_oauth_client_resource_client_id_auth_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."auth_oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_oauth_consent" ADD CONSTRAINT "auth_oauth_consent_client_id_auth_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."auth_oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_oauth_refresh_token" ADD CONSTRAINT "auth_oauth_refresh_token_client_id_auth_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."auth_oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;