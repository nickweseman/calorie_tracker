ALTER TABLE "log_entries" ADD COLUMN "grams_estimated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "agent_history" boolean DEFAULT false NOT NULL;