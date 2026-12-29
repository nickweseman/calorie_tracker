-- Native companion app (2026-12-29). Additive: new tables, and four columns with
-- defaults. The triggers at the end count edits on every row and, only for a
-- user with a native_accounts row that has health_from set, queue the change
-- for HealthKit. No such row exists until a phone is paired behind
-- NATIVE_ENABLED, so nothing is queued before then.
-- Rollback: src/db/rollback/0037_native_companion.down.sql
CREATE SEQUENCE "public"."native_cursor_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "healthkit_derived" (
	"user_id" uuid NOT NULL,
	"entity_kind" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"date" date NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"snapshot" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "healthkit_derived_user_id_entity_kind_entity_id_pk" PRIMARY KEY("user_id","entity_kind","entity_id")
);
--> statement-breakpoint
CREATE TABLE "healthkit_ledger" (
	"user_id" uuid NOT NULL,
	"entity_kind" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"state" text NOT NULL,
	"types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"partial" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"measured_on" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "healthkit_ledger_user_id_entity_kind_entity_id_pk" PRIMARY KEY("user_id","entity_kind","entity_id")
);
--> statement-breakpoint
CREATE TABLE "healthkit_ops" (
	"user_id" uuid NOT NULL,
	"entity_kind" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"op" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "healthkit_ops_user_id_entity_kind_entity_id_pk" PRIMARY KEY("user_id","entity_kind","entity_id")
);
--> statement-breakpoint
CREATE TABLE "native_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"health_from" date,
	"writer_state" text DEFAULT 'unknown' NOT NULL,
	"writers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"writer_accepted_at" timestamp with time zone,
	"checklist" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"optional_writes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"upload_veto" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"band_lb" real DEFAULT 7 NOT NULL,
	"out_of_band_count" integer DEFAULT 0 NOT NULL,
	"out_of_band_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "native_applied_ops" (
	"user_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"device_id" uuid,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload" jsonb,
	"captured_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "native_applied_ops_user_id_event_id_pk" PRIMARY KEY("user_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "native_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"device_token_hash" text NOT NULL,
	"ui_token_hash" text NOT NULL,
	"app_version" text,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "native_devices_device_token_hash_unique" UNIQUE("device_token_hash"),
	CONSTRAINT "native_devices_ui_token_hash_unique" UNIQUE("ui_token_hash")
);
--> statement-breakpoint
CREATE TABLE "native_pairings" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scale_quarantine" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"weight_kg" real NOT NULL,
	"impedance_ohm" real,
	"measured_on" date NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"capture_source" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weight_tombstones" (
	"user_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weight_tombstones_user_id_external_id_pk" PRIMARY KEY("user_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "log_entries" ADD COLUMN "eaten_at_inferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "capture_source" text;--> statement-breakpoint
ALTER TABLE "weights" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "healthkit_derived" ADD CONSTRAINT "healthkit_derived_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "healthkit_ledger" ADD CONSTRAINT "healthkit_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "healthkit_ops" ADD CONSTRAINT "healthkit_ops_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_accounts" ADD CONSTRAINT "native_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_applied_ops" ADD CONSTRAINT "native_applied_ops_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_applied_ops" ADD CONSTRAINT "native_applied_ops_device_id_native_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."native_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_devices" ADD CONSTRAINT "native_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_pairings" ADD CONSTRAINT "native_pairings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_quarantine" ADD CONSTRAINT "scale_quarantine_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weight_tombstones" ADD CONSTRAINT "weight_tombstones_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "healthkit_derived_day_idx" ON "healthkit_derived" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "healthkit_ledger_day_idx" ON "healthkit_ledger" USING btree ("user_id","measured_on");--> statement-breakpoint
CREATE INDEX "healthkit_ops_queue_idx" ON "healthkit_ops" USING btree ("user_id","queued_at");--> statement-breakpoint
CREATE INDEX "native_applied_ops_applied_idx" ON "native_applied_ops" USING btree ("user_id","applied_at");--> statement-breakpoint
CREATE INDEX "native_devices_user_idx" ON "native_devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "native_pairings_user_idx" ON "native_pairings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "scale_quarantine_user_idx" ON "scale_quarantine" USING btree ("user_id","measured_at");--> statement-breakpoint
CREATE INDEX "scale_quarantine_expires_idx" ON "scale_quarantine" USING btree ("expires_at");--> statement-breakpoint
CREATE FUNCTION "native_queue_health"(
	p_user uuid, p_kind text, p_id uuid, p_revision integer, p_write boolean
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
	-- Nothing was ever sent or promised, so there is nothing to take back.
	IF NOT p_write
		AND NOT EXISTS (SELECT 1 FROM healthkit_ops o
			WHERE o.user_id = p_user AND o.entity_kind = p_kind AND o.entity_id = p_id)
		AND NOT EXISTS (SELECT 1 FROM healthkit_ledger l
			WHERE l.user_id = p_user AND l.entity_kind = p_kind AND l.entity_id = p_id
				AND l.state = 'written')
	THEN
		RETURN;
	END IF;
	INSERT INTO healthkit_ops (user_id, entity_kind, entity_id, revision, op)
	VALUES (p_user, p_kind, p_id, p_revision, CASE WHEN p_write THEN 'write' ELSE 'delete' END)
	ON CONFLICT (user_id, entity_kind, entity_id) DO UPDATE
	SET revision = excluded.revision, op = excluded.op, attempts = 0, last_error = NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION "native_log_entry_version"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF ROW(NEW.food_id, NEW.logged_on, NEW.slot_id, NEW.status, NEW.grams, NEW.eaten_at,
			NEW.kcal, NEW.fat_g, NEW.carbs_g, NEW.protein_g, NEW.fiber_g, NEW.sugars_g, NEW.sodium_mg)
		IS DISTINCT FROM
		ROW(OLD.food_id, OLD.logged_on, OLD.slot_id, OLD.status, OLD.grams, OLD.eaten_at,
			OLD.kcal, OLD.fat_g, OLD.carbs_g, OLD.protein_g, OLD.fiber_g, OLD.sugars_g, OLD.sodium_mg)
	THEN
		NEW.revision := OLD.revision + 1;
	END IF;
	IF NEW.eaten_at IS DISTINCT FROM OLD.eaten_at OR NEW.status = 'planned' THEN
		NEW.eaten_at_inferred := false;
	ELSIF OLD.status = 'planned' AND NEW.status = 'eaten'
		AND abs(extract(epoch FROM (OLD.eaten_at - OLD.created_at))) < 120
	THEN
		-- The time on the row is when the plan was made, not when it was eaten.
		NEW.eaten_at_inferred := true;
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "log_entries_native_version" BEFORE UPDATE ON "log_entries"
	FOR EACH ROW EXECUTE FUNCTION "native_log_entry_version"();--> statement-breakpoint
CREATE FUNCTION "native_log_entry_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	health_from date;
	r log_entries%ROWTYPE;
BEGIN
	IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
	IF TG_OP = 'UPDATE' AND NEW.revision = OLD.revision THEN RETURN NULL; END IF;
	-- The join to users matters: when an account is being deleted its rows
	-- cascade through here, and a queue row for it could not be inserted.
	SELECT a.health_from INTO health_from
		FROM native_accounts a JOIN users u ON u.id = a.user_id
		WHERE a.user_id = r.user_id;
	IF health_from IS NULL THEN RETURN NULL; END IF;
	IF TG_OP = 'DELETE' THEN
		PERFORM native_queue_health(r.user_id, 'entry', r.id, r.revision + 1, false);
	ELSE
		PERFORM native_queue_health(r.user_id, 'entry', r.id, r.revision,
			r.status = 'eaten' AND r.logged_on >= health_from);
	END IF;
	RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "log_entries_native_changed" AFTER INSERT OR UPDATE OR DELETE ON "log_entries"
	FOR EACH ROW EXECUTE FUNCTION "native_log_entry_changed"();--> statement-breakpoint
CREATE FUNCTION "native_weight_version"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF ROW(NEW.weight_kg, NEW.measured_on, NEW.measured_at, NEW.origin)
		IS DISTINCT FROM ROW(OLD.weight_kg, OLD.measured_on, OLD.measured_at, OLD.origin)
	THEN
		NEW.revision := OLD.revision + 1;
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "weights_native_version" BEFORE UPDATE ON "weights"
	FOR EACH ROW EXECUTE FUNCTION "native_weight_version"();--> statement-breakpoint
CREATE FUNCTION "native_weight_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	account native_accounts%ROWTYPE;
	r weights%ROWTYPE;
BEGIN
	IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
	IF TG_OP = 'UPDATE' AND NEW.revision = OLD.revision THEN RETURN NULL; END IF;
	SELECT a.* INTO account
		FROM native_accounts a JOIN users u ON u.id = a.user_id
		WHERE a.user_id = r.user_id;
	IF NOT FOUND THEN RETURN NULL; END IF;
	-- A deleted import must not come back the next time Health is scanned.
	IF TG_OP = 'DELETE' AND r.external_id IS NOT NULL THEN
		INSERT INTO weight_tombstones (user_id, external_id) VALUES (r.user_id, r.external_id)
		ON CONFLICT DO NOTHING;
	END IF;
	IF account.health_from IS NULL THEN RETURN NULL; END IF;
	IF TG_OP = 'DELETE' THEN
		PERFORM native_queue_health(r.user_id, 'weight', r.id, r.revision + 1, false);
	ELSE
		-- Readings that came from Health are already there.
		PERFORM native_queue_health(r.user_id, 'weight', r.id, r.revision,
			r.origin NOT IN ('apple_health', 'vesync') AND r.measured_on >= account.health_from);
	END IF;
	RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "weights_native_changed" AFTER INSERT OR UPDATE OR DELETE ON "weights"
	FOR EACH ROW EXECUTE FUNCTION "native_weight_changed"();
