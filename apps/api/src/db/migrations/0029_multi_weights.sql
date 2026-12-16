ALTER TABLE "weights" DROP CONSTRAINT "weights_user_date_uq";--> statement-breakpoint
CREATE INDEX "weights_user_date_time_idx" ON "weights" USING btree ("user_id","measured_on","measured_at");