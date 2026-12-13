ALTER TABLE "foods" ADD COLUMN "sat_fat_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "trans_fat_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "cholesterol_mg_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "sodium_mg_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "fiber_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "sugars_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "added_sugars_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "sugar_alcohols_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "allulose_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "vitamin_d_mcg_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "calcium_mg_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "iron_mg_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "potassium_mg_100g" real;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "sugar_alcohol_factor" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "sat_fat_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "trans_fat_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "cholesterol_mg" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "sodium_mg" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "fiber_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "sugars_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "added_sugars_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "sugar_alcohols_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "allulose_g" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "vitamin_d_mcg" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "calcium_mg" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "iron_mg" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "potassium_mg" real;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "net_carbs_g" real DEFAULT 0 NOT NULL;