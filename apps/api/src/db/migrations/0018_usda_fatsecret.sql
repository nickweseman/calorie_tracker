ALTER TYPE "public"."food_source" ADD VALUE 'usda';--> statement-breakpoint
ALTER TYPE "public"."food_source" ADD VALUE 'fatsecret';--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "source_id" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "grams_unknown" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "use_usda" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "use_fatsecret" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "foods_source_source_id_uq" UNIQUE("source","source_id");--> statement-breakpoint
-- Hand-edited: an Open Food Facts food's source id is its barcode
-- (docs/data-model.md -> Food sources), for rows cached before this column.
UPDATE "foods" SET "source_id" = "barcode" WHERE "source" = 'off' AND "source_id" IS NULL;