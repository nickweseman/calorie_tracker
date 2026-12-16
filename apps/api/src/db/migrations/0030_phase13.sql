ALTER TYPE "public"."origin" ADD VALUE 'default_freeze';--> statement-breakpoint
CREATE TABLE "food_photos" (
	"food_id" uuid PRIMARY KEY NOT NULL,
	"mime" text NOT NULL,
	"data_base64" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"status_code" integer NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
ALTER TABLE "default_meal_items" ADD COLUMN "alcohol_g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "alcohol_100g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "alcohol_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "saved_meal_id" uuid;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "default_meal_id" uuid;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "edited_after_day" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "saved_meal_items" ADD COLUMN "snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "scale_min_lb" real;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "scale_max_lb" real;--> statement-breakpoint
ALTER TABLE "food_photos" ADD CONSTRAINT "food_photos_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_idx" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_saved_meal_id_saved_meals_id_fk" FOREIGN KEY ("saved_meal_id") REFERENCES "public"."saved_meals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_default_meal_id_default_meals_id_fk" FOREIGN KEY ("default_meal_id") REFERENCES "public"."default_meals"("id") ON DELETE set null ON UPDATE no action;