-- A lecturer's own list of students (their address book), kept apart from any one exam.
CREATE TABLE students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  matric text NOT NULL DEFAULT '',
  reg text NOT NULL DEFAULT '',
  name text NOT NULL,
  department text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (matric <> '' OR reg <> '')
);
CREATE UNIQUE INDEX students_matric_key ON students (owner_id, matric) WHERE matric <> '';
CREATE UNIQUE INDEX students_reg_key ON students (owner_id, reg) WHERE reg <> '';
