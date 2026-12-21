-- OAuth dual auth (2026-12-21): confidential-client secrets and refresh-token
-- families. The drizzle snapshot written alongside this migration also catches
-- up with packshot_cache (0033) and voice_pending_approvals (0035), which were
-- hand-written migrations; those tables already exist and are not touched here.
ALTER TABLE "oauth_clients" ADD COLUMN "client_secret_hash" text;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN "family_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
CREATE INDEX "oauth_tokens_family_idx" ON "oauth_tokens" USING btree ("family_id");
