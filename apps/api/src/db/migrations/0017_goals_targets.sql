CREATE TYPE "public"."origin" AS ENUM('web', 'claude', 'gemini', 'muse', 'api', 'scale');--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "origin" "origin" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "targets" jsonb;--> statement-breakpoint
-- Hand-edited: the four fixed goal columns become the targets map. Calories,
-- fat and carbs are limits, protein a target (docs/data-model.md -> Goals).
UPDATE "goals" SET "targets" = jsonb_build_object(
  'kcal', jsonb_build_object('amount', "calories", 'kind', 'limit'),
  'fatG', jsonb_build_object('amount', "fat_g", 'kind', 'limit'),
  'carbsG', jsonb_build_object('amount', "carbs_g", 'kind', 'limit'),
  'proteinG', jsonb_build_object('amount', "protein_g", 'kind', 'target')
);--> statement-breakpoint
ALTER TABLE "goals" ALTER COLUMN "targets" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "origin" "origin" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "origin" "origin" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "origin" "origin" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" DROP COLUMN "calories";--> statement-breakpoint
ALTER TABLE "goals" DROP COLUMN "fat_g";--> statement-breakpoint
ALTER TABLE "goals" DROP COLUMN "carbs_g";--> statement-breakpoint
ALTER TABLE "goals" DROP COLUMN "protein_g";