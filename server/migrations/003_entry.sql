-- Student entry: the exam's running session, and one attempt per student per exam.

-- One session per exam. Step 4 reads it; step 5 adds pause, resume, cancel and extra time.
CREATE TABLE exam_sessions (
  exam_id uuid PRIMARY KEY REFERENCES exams(id) ON DELETE CASCADE,
  opens_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  pin text NOT NULL,
  paused_at timestamptz,
  pause_reason text NOT NULL DEFAULT '',
  paused_ms bigint NOT NULL DEFAULT 0,      -- time already lost to earlier pauses, added to ends_at
  ended boolean NOT NULL DEFAULT false,
  cancelled boolean NOT NULL DEFAULT false,
  venue jsonb,                              -- {name, lat, lng, radius}
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A student has no account. Signing in gives them a secret token for this exam only; only its hash is stored.
CREATE TABLE attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_key text NOT NULL,                -- matric or registration number, tidied (CSC/21/001)
  matric text NOT NULL DEFAULT '',
  reg text NOT NULL DEFAULT '',
  name text NOT NULL,
  department text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT '',
  carryover boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('pending', 'in', 'rejected')),   -- pending = waiting for the lecturer
  reason text NOT NULL DEFAULT '',          -- why approval is needed
  flags jsonb NOT NULL DEFAULT '[]'::jsonb, -- things the lecturer may want to look at; nobody is blocked for these
  token_hash text NOT NULL,
  device_id text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  entered_at timestamptz,
  pin_tries int NOT NULL DEFAULT 0,
  pin_locked_until timestamptz,
  UNIQUE (exam_id, student_key)
);
CREATE UNIQUE INDEX attempts_token_key ON attempts (token_hash);
CREATE INDEX attempts_exam_idx ON attempts (exam_id, status);
