-- Step 6: answers saved as students write, and the submitted record.
ALTER TABLE exam_sessions ADD COLUMN ended_at timestamptz;

ALTER TABLE attempts
  ADD COLUMN left_count int NOT NULL DEFAULT 0,       -- times the student left the exam screen
  ADD COLUMN offline_count int NOT NULL DEFAULT 0,    -- times the network dropped
  ADD COLUMN progress jsonb NOT NULL DEFAULT '{}'::jsonb,  -- {marked: [question ids], visited: [question ids]}
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN submit_kind text CHECK (submit_kind IN ('manual', 'auto')),
  ADD COLUMN receipt text,
  ADD COLUMN score_got int,                           -- objective marks only; theory is marked in step 8
  ADD COLUMN score_of int;

CREATE TABLE answers (
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  value text NOT NULL,                                -- an option number, written text, or a photo (inline until step 10)
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);
