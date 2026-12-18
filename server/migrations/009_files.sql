-- Step 10: pictures live in file storage, not in the database. These rows say who owns each file and where it is kept.
CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('question', 'answer')),
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE,          -- the lecturer, for question pictures
  attempt_id uuid REFERENCES attempts(id) ON DELETE CASCADE,     -- the student's attempt, for photo answers
  question_id uuid REFERENCES questions(id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  mime text NOT NULL,
  bytes int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_attempt_idx ON files (attempt_id, question_id, created_at);
CREATE INDEX files_owner_idx ON files (owner_id);
