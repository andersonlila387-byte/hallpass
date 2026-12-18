-- Admin take-down of an exam, and problem reports sent in by the public.
ALTER TABLE exams ADD COLUMN taken_down_at timestamptz;
ALTER TABLE exams ADD COLUMN taken_down_reason text NOT NULL DEFAULT '';

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  contact text NOT NULL DEFAULT '',          -- an email or name the sender chose to give; never required
  about text NOT NULL DEFAULT '',            -- the exam code, page or person the report is about
  detail text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution text NOT NULL DEFAULT '',
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_status_idx ON reports (status, created_at DESC);
