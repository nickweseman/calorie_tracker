-- Queue of new-food candidates from voice notes (iOS Shortcut or skipped in-app)
-- awaiting user approval before creating the food and logging the entry.
CREATE TABLE IF NOT EXISTS voice_pending_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id uuid NOT NULL,
  transcript text NOT NULL,
  logged_on text NOT NULL,
  slot_id uuid NOT NULL REFERENCES meal_slots(id) ON DELETE CASCADE,
  spoken_query text NOT NULL,
  grams real NOT NULL,
  quantity real NOT NULL,
  unit text NOT NULL,
  qualifier text,
  external_source text NOT NULL,
  external_source_id text NOT NULL,
  candidate_name text NOT NULL,
  candidate_brand text,
  candidate_kcal_100g real,
  candidate_summary text,
  grams_unknown boolean NOT NULL DEFAULT false,
  origin origin NOT NULL DEFAULT 'api',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voice_pending_user_created_idx
  ON voice_pending_approvals (user_id, created_at DESC);
