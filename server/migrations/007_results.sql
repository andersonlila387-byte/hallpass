-- Step 8: marking. Theory marks, a lecturer's adjustment per student, and fixes to a question after the exam.
CREATE TABLE theory_marks (
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  mark numeric(5,1) NOT NULL CHECK (mark >= 0),
  marked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);
ALTER TABLE attempts ADD COLUMN adjustment numeric(5,1) NOT NULL DEFAULT 0;

CREATE TABLE question_fixes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('bonus', 'also')),
  also int,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX question_fixes_exam_idx ON question_fixes (exam_id);
