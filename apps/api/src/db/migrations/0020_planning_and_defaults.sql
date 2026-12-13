CREATE TYPE "public"."default_override_mode" AS ENUM('skip', 'override');--> statement-breakpoint
CREATE TYPE "public"."entry_status" AS ENUM('planned', 'eaten');--> statement-breakpoint
CREATE TABLE "default_meal_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"default_meal_id" uuid NOT NULL,
	"food_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"grams" real NOT NULL,
	"grams_estimated" boolean DEFAULT false NOT NULL,
	"kcal" real NOT NULL,
	"fat_g" real NOT NULL,
	"carbs_g" real NOT NULL,
	"protein_g" real NOT NULL,
	"sat_fat_g" real,
	"trans_fat_g" real,
	"cholesterol_mg" real,
	"sodium_mg" real,
	"fiber_g" real,
	"sugars_g" real,
	"added_sugars_g" real,
	"sugar_alcohols_g" real,
	"allulose_g" real,
	"vitamin_d_mcg" real,
	"calcium_mg" real,
	"iron_mg" real,
	"potassium_mg" real,
	"net_carbs_g" real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "default_meal_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"slot_id" uuid NOT NULL,
	"date" date NOT NULL,
	"mode" "default_override_mode" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "default_meal_overrides_user_slot_date_uq" UNIQUE("user_id","slot_id","date")
);
--> statement-breakpoint
CREATE TABLE "default_meals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"slot_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"origin" "origin" DEFAULT 'web' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "default_meals_user_slot_date_uq" UNIQUE("user_id","slot_id","effective_from")
);
--> statement-breakpoint
CREATE TABLE "meal_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"slug" text,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"default_time" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_slots_user_slug_uq" UNIQUE("user_id","slug")
);
--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "slot_id" uuid;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "status" "entry_status" DEFAULT 'eaten' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "defaults_auto_eaten" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "default_meal_items" ADD CONSTRAINT "default_meal_items_default_meal_id_default_meals_id_fk" FOREIGN KEY ("default_meal_id") REFERENCES "public"."default_meals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "default_meal_items" ADD CONSTRAINT "default_meal_items_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "default_meal_overrides" ADD CONSTRAINT "default_meal_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "default_meal_overrides" ADD CONSTRAINT "default_meal_overrides_slot_id_meal_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."meal_slots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "default_meals" ADD CONSTRAINT "default_meals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "default_meals" ADD CONSTRAINT "default_meals_slot_id_meal_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."meal_slots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_slots" ADD CONSTRAINT "meal_slots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "default_meal_items_meal_idx" ON "default_meal_items" USING btree ("default_meal_id","sort_order");--> statement-breakpoint
CREATE INDEX "default_meal_items_food_idx" ON "default_meal_items" USING btree ("food_id");--> statement-breakpoint
CREATE INDEX "default_meal_overrides_user_date_idx" ON "default_meal_overrides" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "default_meals_user_date_idx" ON "default_meals" USING btree ("user_id","effective_from");--> statement-breakpoint
CREATE INDEX "meal_slots_user_order_idx" ON "meal_slots" USING btree ("user_id","sort_order");--> statement-breakpoint
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_slot_id_meal_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."meal_slots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Hand-edited: seed starter meal slots for every existing user and backfill log_entries.slot_id.
INSERT INTO "meal_slots" ("user_id", "slug", "name", "sort_order", "default_time")
SELECT u."id", s."slug", s."name", s."sort_order", s."default_time"
FROM "users" u
CROSS JOIN (
	VALUES
		('breakfast', 'Breakfast', 0, '08:00'),
		('lunch', 'Lunch', 1, '12:00'),
		('dinner', 'Dinner', 2, '18:00'),
		('snack', 'Snacks', 3, NULL)
) AS s("slug", "name", "sort_order", "default_time")
ON CONFLICT ("user_id", "slug") DO NOTHING;--> statement-breakpoint
UPDATE "log_entries" le
SET "slot_id" = ms."id"
FROM "meal_slots" ms
WHERE ms."user_id" = le."user_id"
  AND ms."slug" = le."meal"::text
  AND le."slot_id" IS NULL;
