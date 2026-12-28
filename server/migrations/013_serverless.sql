-- Hosting without an always-on server (Vercel): what used to live in memory or on disk moves here.

-- Picture bytes, when there is no disk to keep them on. `files` still says who owns each one.
CREATE TABLE file_bytes (
  object_key text PRIMARY KEY,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per background job, so that of many running copies only one does the work.
CREATE TABLE background_jobs (
  name text PRIMARY KEY,
  due_at timestamptz NOT NULL
);

-- Counters for sign-in and similar limits, shared by all copies. Keys are hashed.
CREATE TABLE rate_counts (
  key text PRIMARY KEY,
  n int NOT NULL,
  resets_at timestamptz NOT NULL
);

-- A copy can stop in the middle of an AI job; the start time lets another pick it up again.
ALTER TABLE ai_jobs ADD COLUMN started_at timestamptz;
-- Models a lecturer chose, kept even before they add a key.
ALTER TABLE ai_accounts ADD COLUMN models jsonb NOT NULL DEFAULT '{}'::jsonb;
