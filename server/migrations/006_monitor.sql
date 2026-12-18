-- Step 7: when a lecturer allows a retake, the first attempt is kept here and never deleted by the retake.
CREATE TABLE attempt_archive (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  archived_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  submit_kind text,
  receipt text,
  score_got int,
  score_of int,
  left_count int NOT NULL DEFAULT 0,
  offline_count int NOT NULL DEFAULT 0,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb      -- {question id: value}
);
CREATE INDEX attempt_archive_attempt_idx ON attempt_archive (attempt_id, archived_at);
