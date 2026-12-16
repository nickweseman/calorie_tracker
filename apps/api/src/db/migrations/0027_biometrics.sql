CREATE TABLE "biometrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"measured_on" date NOT NULL,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"waist_cm" real,
	"caliper_method" text,
	"caliper_suprailiac_mm" real,
	"caliper_chest_mm" real,
	"caliper_abdomen_mm" real,
	"caliper_thigh_mm" real,
	"caliper_body_fat_pct" real,
	"note" text,
	"origin" "origin" DEFAULT 'web' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biometrics_user_date_uq" UNIQUE("user_id","measured_on")
);
--> statement-breakpoint
ALTER TABLE "biometrics" ADD CONSTRAINT "biometrics_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "biometrics_user_date_idx" ON "biometrics" USING btree ("user_id","measured_on");