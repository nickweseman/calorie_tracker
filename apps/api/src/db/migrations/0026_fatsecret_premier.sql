ALTER TABLE "foods" ADD COLUMN "attributes" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avoid_allergens" text[] DEFAULT '{}'::text[] NOT NULL;