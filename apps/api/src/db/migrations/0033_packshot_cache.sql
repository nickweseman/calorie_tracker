CREATE TABLE IF NOT EXISTS "packshot_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_hit" boolean DEFAULT false NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "packshot_cache_expires_idx" ON "packshot_cache" USING btree ("expires_at");
