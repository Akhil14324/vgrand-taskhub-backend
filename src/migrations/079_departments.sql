-- Migration: 079_departments.sql
-- Departments inside each business, and which business / department a task belongs to.
-- Additive only: new tables. No existing task, assignment, comment, date or history is touched.

CREATE TABLE IF NOT EXISTS departments (
  id SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Removed departments are kept (archived) so history still reads correctly.
  archived_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_name ON departments (business_id, LOWER(name)) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_departments_business ON departments (business_id, sort_order);

CREATE TABLE IF NOT EXISTS department_members (
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_manager BOOLEAN NOT NULL DEFAULT FALSE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (department_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_department_members_user ON department_members (user_id);

-- One row per task that has been looked at. No foreign key to todos on purpose: a task restored from the recycle bin
-- gets its classification back.
CREATE TABLE IF NOT EXISTS task_classifications (
  todo_id INTEGER PRIMARY KEY,
  -- What a person confirmed. business_id is a label for personal tasks only: a business task's business stays
  -- todos.business_id, so who can see a task never changes. confirmed_at with no department = left Unclassified.
  business_id INTEGER REFERENCES businesses(id) ON DELETE SET NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at TIMESTAMPTZ,
  -- What the analysis suggests, waiting for a person. suggested_at with nothing suggested = looked at, unclear.
  suggested_business_id INTEGER REFERENCES businesses(id) ON DELETE SET NULL,
  suggested_department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  suggested_source VARCHAR(10),
  suggested_confidence VARCHAR(10),
  suggested_reason VARCHAR(300),
  suggested_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_task_classifications_department ON task_classifications (department_id);

-- Every existing business starts with the usual departments (administrators can change them).
INSERT INTO departments (business_id, name, sort_order)
SELECT b.id, d.name, d.ord
FROM businesses b
CROSS JOIN (VALUES
  ('Administration', 1), ('Human Resources (HR)', 2), ('Finance & Accounts', 3), ('Sales & Marketing', 4),
  ('IT & Software Development', 5), ('Operations', 6), ('Production', 7), ('Purchase & Procurement', 8),
  ('Customer Support', 9), ('Quality Control', 10), ('Logistics', 11), ('Other', 12)
) AS d(name, ord)
WHERE NOT EXISTS (SELECT 1 FROM departments x WHERE x.business_id = b.id);
