-- Exams, questions, answer keys, class lists and the lecturer's question bank.

CREATE TABLE exams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code text NOT NULL,                       -- short public code students type, e.g. K7M2QX
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  title text NOT NULL DEFAULT '',
  course_code text NOT NULL DEFAULT '',
  elective_count int NOT NULL DEFAULT 0,
  ai_marking boolean NOT NULL DEFAULT false,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,   -- everything else from the Create exam form
  departments jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE UNIQUE INDEX exams_code_key ON exams (code);
CREATE INDEX exams_owner_idx ON exams (owner_id, updated_at DESC);

CREATE TABLE questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  position int NOT NULL,
  type text NOT NULL CHECK (type IN ('objective', 'truefalse', 'theory')),
  text text NOT NULL DEFAULT '',
  image text NOT NULL DEFAULT '',
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  format text NOT NULL DEFAULT 'short',
  rubric text NOT NULL DEFAULT '',
  marks int NOT NULL DEFAULT 1,
  elective boolean NOT NULL DEFAULT false
);
CREATE INDEX questions_exam_idx ON questions (exam_id, position);

-- Answer keys live apart from the questions, so a query that sends questions to students can never include them.
CREATE TABLE question_keys (
  question_id uuid PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  correct int NOT NULL DEFAULT -1,
  model_answer text NOT NULL DEFAULT ''
);

CREATE TABLE class_list (
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  position int NOT NULL,
  matric text NOT NULL DEFAULT '',
  reg text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT '',
  PRIMARY KEY (exam_id, position)
);

-- The lecturer's own bank. Only the owner ever reads it, so the key sits in the same row.
CREATE TABLE bank_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course text NOT NULL,
  topic text NOT NULL DEFAULT '',
  difficulty text NOT NULL DEFAULT 'Medium' CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
  type text NOT NULL CHECK (type IN ('objective', 'truefalse', 'theory')),
  text text NOT NULL DEFAULT '',
  image text NOT NULL DEFAULT '',
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  correct int NOT NULL DEFAULT -1,
  model_answer text NOT NULL DEFAULT '',
  format text NOT NULL DEFAULT 'short',
  rubric text NOT NULL DEFAULT '',
  marks int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bank_owner_idx ON bank_questions (owner_id, course);
