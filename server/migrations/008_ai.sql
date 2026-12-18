-- Step 9: AI marking. Keys are stored encrypted; the server makes every call to the provider.
CREATE TABLE ai_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  active text NOT NULL DEFAULT 'claude',
  fallback text NOT NULL DEFAULT '',
  limit_tokens bigint NOT NULL DEFAULT 0,        -- tokens per month across providers, 0 = no limit
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_keys (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  key_encrypted text NOT NULL,
  last4 text NOT NULL,
  model text NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, provider)
);
CREATE TABLE ai_usage (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  month text NOT NULL,
  calls int NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, provider, month)
);
-- One job per answer to mark.
CREATE TABLE ai_jobs (
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'paused', 'skipped')),
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);
CREATE INDEX ai_jobs_queue_idx ON ai_jobs (status, created_at);
-- What the AI suggested. It becomes a mark only when the lecturer accepts it.
CREATE TABLE ai_suggestions (
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  mark numeric(5,1) NOT NULL,
  reason text NOT NULL DEFAULT '',
  provider text NOT NULL,
  flagged boolean NOT NULL DEFAULT false,
  flag_reason text NOT NULL DEFAULT '',
  answer_hash text NOT NULL,
  status text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'accepted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);
CREATE INDEX ai_suggestions_hash_idx ON ai_suggestions (question_id, answer_hash);
