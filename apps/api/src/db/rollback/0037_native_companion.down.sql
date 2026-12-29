-- Undoes 0037_native_companion.sql. Every food entry and weigh-in stays; what
-- goes is the companion app's own state (paired phones, outbox answers,
-- quarantined readings, the HealthKit queue and ledger) and the edit counters.
-- Run it with: npm run db:rollback:native --workspace @eats/api
DROP TRIGGER IF EXISTS "log_entries_native_changed" ON "log_entries";
DROP TRIGGER IF EXISTS "log_entries_native_version" ON "log_entries";
DROP TRIGGER IF EXISTS "weights_native_changed" ON "weights";
DROP TRIGGER IF EXISTS "weights_native_version" ON "weights";
DROP FUNCTION IF EXISTS "native_log_entry_changed"();
DROP FUNCTION IF EXISTS "native_log_entry_version"();
DROP FUNCTION IF EXISTS "native_weight_changed"();
DROP FUNCTION IF EXISTS "native_weight_version"();
DROP FUNCTION IF EXISTS "native_queue_health"(uuid, text, uuid, integer, boolean);
ALTER TABLE "log_entries" DROP COLUMN IF EXISTS "revision";
ALTER TABLE "log_entries" DROP COLUMN IF EXISTS "eaten_at_inferred";
ALTER TABLE "weights" DROP COLUMN IF EXISTS "revision";
ALTER TABLE "weights" DROP COLUMN IF EXISTS "capture_source";
DROP TABLE IF EXISTS "healthkit_derived";
DROP TABLE IF EXISTS "healthkit_ledger";
DROP TABLE IF EXISTS "healthkit_ops";
DROP TABLE IF EXISTS "weight_tombstones";
DROP TABLE IF EXISTS "scale_quarantine";
DROP TABLE IF EXISTS "native_applied_ops";
DROP TABLE IF EXISTS "native_pairings";
DROP TABLE IF EXISTS "native_devices";
DROP TABLE IF EXISTS "native_accounts";
DROP SEQUENCE IF EXISTS "native_cursor_seq";
