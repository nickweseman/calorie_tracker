CREATE TABLE "user_food_prefs" (
	"user_id" uuid NOT NULL,
	"food_id" uuid NOT NULL,
	"display_name" text,
	"pinned_order" integer,
	"icon_override" text,
	"curated_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_food_prefs_user_id_food_id_pk" PRIMARY KEY("user_id","food_id")
);
--> statement-breakpoint
ALTER TABLE "food_photos" ADD COLUMN "is_manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_food_prefs" ADD CONSTRAINT "user_food_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_food_prefs" ADD CONSTRAINT "user_food_prefs_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_food_prefs_pinned_idx" ON "user_food_prefs" USING btree ("user_id","pinned_order");