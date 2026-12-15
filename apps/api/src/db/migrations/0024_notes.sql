CREATE TABLE "day_notes" (
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"note" text NOT NULL,
	"origin" "origin" DEFAULT 'web' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "day_notes_user_id_date_pk" PRIMARY KEY("user_id","date")
);
--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "day_notes" ADD CONSTRAINT "day_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;