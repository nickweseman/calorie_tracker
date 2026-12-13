CREATE TABLE "barcode_scans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"barcode" text NOT NULL,
	"barcode_key" text NOT NULL,
	"food_id" uuid,
	"status" text DEFAULT 'ok' NOT NULL,
	"scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "barcode_scans_user_key_uq" UNIQUE("user_id","barcode_key")
);
--> statement-breakpoint
CREATE TABLE "food_barcodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"food_id" uuid NOT NULL,
	"user_id" uuid,
	"barcode" text NOT NULL,
	"barcode_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "food_barcodes_user_key_uq" UNIQUE("user_id","barcode_key"),
	CONSTRAINT "food_barcodes_food_key_uq" UNIQUE("food_id","barcode_key")
);
--> statement-breakpoint
ALTER TABLE "barcode_scans" ADD CONSTRAINT "barcode_scans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcode_scans" ADD CONSTRAINT "barcode_scans_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_barcodes" ADD CONSTRAINT "food_barcodes_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_barcodes" ADD CONSTRAINT "food_barcodes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "barcode_scans_user_time_idx" ON "barcode_scans" USING btree ("user_id","scanned_at");--> statement-breakpoint
CREATE INDEX "food_barcodes_key_idx" ON "food_barcodes" USING btree ("barcode_key");--> statement-breakpoint
CREATE INDEX "food_barcodes_food_idx" ON "food_barcodes" USING btree ("food_id");--> statement-breakpoint
-- Hand-edited: backfill existing single barcodes into food_barcodes so multi-barcode
-- lookups and reassignments start from everything already stored.
INSERT INTO "food_barcodes" ("food_id", "user_id", "barcode", "barcode_key")
SELECT "id",
       CASE WHEN "source" = 'custom' THEN "created_by" ELSE NULL END,
       "barcode",
       COALESCE(NULLIF(ltrim("barcode", '0'), ''), '0')
FROM "foods"
WHERE "barcode" IS NOT NULL AND "barcode" <> ''
ON CONFLICT DO NOTHING;
