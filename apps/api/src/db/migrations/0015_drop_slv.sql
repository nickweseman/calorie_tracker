ALTER TABLE "foods" ALTER COLUMN "source" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."food_source";--> statement-breakpoint
CREATE TYPE "public"."food_source" AS ENUM('off', 'custom');--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "source" SET DATA TYPE "public"."food_source" USING "source"::"public"."food_source";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "use_slv";