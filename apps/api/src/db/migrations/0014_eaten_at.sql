ALTER TABLE "log_entries" ADD COLUMN "eaten_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Before this, when it was logged was all there was to go on.
UPDATE "log_entries" SET "eaten_at" = "created_at";
