ALTER TABLE "weights" ADD COLUMN "measured_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "stable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "impedance_ohm" real;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "body_fat_pct" real;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "body_composition" jsonb;