ALTER TABLE "log_entries" ALTER COLUMN "slot_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "log_entries" DROP COLUMN "meal";--> statement-breakpoint
DROP TYPE "public"."meal";