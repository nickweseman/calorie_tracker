CREATE TYPE "public"."health_metric_type" AS ENUM('steps', 'active_kcal', 'sleep_min', 'resting_hr', 'workout');--> statement-breakpoint
ALTER TYPE "public"."origin" ADD VALUE 'apple_health';--> statement-breakpoint
ALTER TYPE "public"."origin" ADD VALUE 'vesync';--> statement-breakpoint
CREATE TABLE "health_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"metric_type" "health_metric_type" NOT NULL,
	"measured_on" date NOT NULL,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"value" real NOT NULL,
	"unit" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"external_id" text,
	"source_name" text,
	"metadata" jsonb,
	"origin" "origin" DEFAULT 'api' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "health_metrics_user_type_key_uq" UNIQUE("user_id","metric_type","dedupe_key")
);
--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "health_metrics" ADD CONSTRAINT "health_metrics_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "health_metrics_user_date_idx" ON "health_metrics" USING btree ("user_id","measured_on");--> statement-breakpoint
CREATE INDEX "weights_user_external_idx" ON "weights" USING btree ("user_id","external_id");