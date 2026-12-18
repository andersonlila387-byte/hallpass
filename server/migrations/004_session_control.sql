-- Step 5: session control. Every pause is logged, and the lecturer can add time for everyone.
ALTER TABLE exam_sessions ADD COLUMN extra_ms bigint NOT NULL DEFAULT 0;

CREATE TABLE session_pauses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  ms bigint NOT NULL,                       -- time given back to students
  reason text NOT NULL DEFAULT ''
);
CREATE INDEX session_pauses_exam_idx ON session_pauses (exam_id, started_at);
