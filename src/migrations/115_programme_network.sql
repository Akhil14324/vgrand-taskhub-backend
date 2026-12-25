-- Migration: 115_programme_network.sql
-- A programme is a network of activities that wait for each other (finish-to-start, start-to-start, finish-to-finish),
-- used first for the V Grand hospital's road to opening (data in 116). Generic names so infra projects can use it later.
-- Also in this migration (Part G of the brief): task codes (department letters and positions), status labels and custom
-- columns per department, department editors, and the backup used when owners are cleared from department tasks.
-- Additive and safe to run twice. Only the server reads these tables (see 087_lock_down_public_tables.sql).

CREATE TABLE IF NOT EXISTS programmes (
  id SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  opening_date DATE NOT NULL,
  data_date DATE NOT NULL,
  site_start_date DATE,
  site_start_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  gate_mode VARCHAR(8) NOT NULL DEFAULT 'warn' CHECK (gate_mode IN ('warn', 'block')),
  cost_per_day NUMERIC(14, 2),
  cost_per_day_note TEXT,
  work_days SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5,6}',
  lookahead_days INTEGER NOT NULL DEFAULT 30,
  rain_days INTEGER NOT NULL DEFAULT 0,
  early_opening DATE,
  opening_float INTEGER,
  recalculated_at TIMESTAMPTZ,
  source TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  UNIQUE (business_id, name)
);

CREATE TABLE IF NOT EXISTS programme_holidays (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  note VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (programme_id, day)
);

CREATE TABLE IF NOT EXISTS programme_stages (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  code VARCHAR(8) NOT NULL,
  name VARCHAR(160) NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (programme_id, code)
);

CREATE TABLE IF NOT EXISTS programme_floors (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  code VARCHAR(8) NOT NULL,
  name VARCHAR(80) NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (programme_id, code)
);

CREATE TABLE IF NOT EXISTS programme_blocks (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  key VARCHAR(20) NOT NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  name VARCHAR(200) NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (programme_id, key)
);

CREATE TABLE IF NOT EXISTS programme_block_links (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  from_block_id INTEGER NOT NULL REFERENCES programme_blocks(id) ON DELETE CASCADE,
  to_block_id INTEGER NOT NULL REFERENCES programme_blocks(id) ON DELETE CASCADE,
  link_count INTEGER NOT NULL DEFAULT 1,
  example_from TEXT,
  example_to TEXT,
  UNIQUE (from_block_id, to_block_id)
);

CREATE TABLE IF NOT EXISTS programme_conditions (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  key VARCHAR(60) NOT NULL,
  name VARCHAR(200) NOT NULL,
  is_on BOOLEAN NOT NULL DEFAULT FALSE,
  note TEXT,
  feeds_key VARCHAR(40),
  activity_keys TEXT[] NOT NULL DEFAULT '{}',
  UNIQUE (programme_id, key)
);

CREATE TABLE IF NOT EXISTS programme_activities (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  key VARCHAR(40) NOT NULL,
  no VARCHAR(8),
  name TEXT NOT NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  block_id INTEGER REFERENCES programme_blocks(id) ON DELETE SET NULL,
  area VARCHAR(120),
  floor_id INTEGER REFERENCES programme_floors(id) ON DELETE SET NULL,
  stage_id INTEGER REFERENCES programme_stages(id) ON DELETE SET NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'work'
    CHECK (kind IN ('work', 'decision', 'approval', 'order', 'delivery', 'gate', 'milestone')),
  duration_days INTEGER NOT NULL DEFAULT 1,
  remaining_days INTEGER,
  percent_complete SMALLINT CHECK (percent_complete BETWEEN 0 AND 100),
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
  actual_start DATE,
  actual_finish DATE,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  snet DATE,
  note TEXT,
  is_estimate BOOLEAN NOT NULL DEFAULT TRUE,
  condition_key VARCHAR(60),
  is_opening BOOLEAN NOT NULL DEFAULT FALSE,
  feeds_opening BOOLEAN NOT NULL DEFAULT TRUE,
  early_start DATE,
  early_finish DATE,
  late_start DATE,
  late_finish DATE,
  total_float INTEGER,
  is_critical BOOLEAN NOT NULL DEFAULT FALSE,
  ready_notified_at TIMESTAMPTZ,
  computed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (programme_id, key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_programme_activities_todo ON programme_activities (todo_id) WHERE todo_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_programme_activities_dept ON programme_activities (programme_id, department_id);
CREATE INDEX IF NOT EXISTS idx_programme_activities_floor ON programme_activities (programme_id, floor_id);
CREATE INDEX IF NOT EXISTS idx_programme_activities_block ON programme_activities (block_id);

CREATE TABLE IF NOT EXISTS programme_links (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  pred_id INTEGER NOT NULL REFERENCES programme_activities(id) ON DELETE CASCADE,
  succ_id INTEGER NOT NULL REFERENCES programme_activities(id) ON DELETE CASCADE,
  type VARCHAR(2) NOT NULL DEFAULT 'FS' CHECK (type IN ('FS', 'SS', 'FF')),
  lag_days INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (pred_id, succ_id, type)
);
CREATE INDEX IF NOT EXISTS idx_programme_links_succ ON programme_links (succ_id);
CREATE INDEX IF NOT EXISTS idx_programme_links_programme ON programme_links (programme_id);

CREATE TABLE IF NOT EXISTS programme_check_templates (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  code VARCHAR(12) NOT NULL,
  stage VARCHAR(8),
  kind VARCHAR(30),
  scope VARCHAR(40),
  title TEXT NOT NULL,
  before_text TEXT,
  if_missed TEXT,
  impact VARCHAR(12) CHECK (impact IN ('cannot_fix', 'rework', 'licence', 'delay', 'safety')),
  authority TEXT,
  lead_days INTEGER,
  UNIQUE (programme_id, code)
);

CREATE TABLE IF NOT EXISTS programme_checks (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  key VARCHAR(20) NOT NULL,
  template_id INTEGER REFERENCES programme_check_templates(id) ON DELETE SET NULL,
  floor_id INTEGER REFERENCES programme_floors(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  gate_activity_id INTEGER REFERENCES programme_activities(id) ON DELETE SET NULL,
  status VARCHAR(6) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'na')),
  done_at TIMESTAMPTZ,
  done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  na_reason TEXT,
  evidence_note TEXT,
  signoffs JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_on DATE,
  expected_on DATE,
  received_on DATE,
  ref_no VARCHAR(80),
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_on DATE,
  start_by DATE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (programme_id, key)
);
CREATE INDEX IF NOT EXISTS idx_programme_checks_gate ON programme_checks (gate_activity_id);

CREATE TABLE IF NOT EXISTS programme_long_lead (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  code VARCHAR(12) NOT NULL,
  item TEXT NOT NULL,
  need_on_activity_id INTEGER REFERENCES programme_activities(id) ON DELETE SET NULL,
  lead_weeks INTEGER,
  need_on DATE,
  order_by DATE,
  need_milestone VARCHAR(12),
  order_activity_id INTEGER REFERENCES programme_activities(id) ON DELETE SET NULL,
  category_todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'not_ordered' CHECK (status IN ('not_ordered', 'ordered', 'delivered', 'installed')),
  ordered_on DATE,
  expected_on DATE,
  delivered_on DATE,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE SET NULL,
  notes TEXT,
  UNIQUE (programme_id, code)
);
CREATE TABLE IF NOT EXISTS programme_long_lead_quotes (
  long_lead_id INTEGER NOT NULL REFERENCES programme_long_lead(id) ON DELETE CASCADE,
  quote_id INTEGER NOT NULL REFERENCES task_quotes(id) ON DELETE CASCADE,
  PRIMARY KEY (long_lead_id, quote_id)
);

CREATE TABLE IF NOT EXISTS programme_issues (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  code VARCHAR(12) NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  raised_with TEXT,
  raised_on DATE,
  answer TEXT,
  status VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'raised', 'answered', 'closed')),
  must_close_before_activity_id INTEGER REFERENCES programme_activities(id) ON DELETE SET NULL,
  close_by DATE,
  floor_id INTEGER REFERENCES programme_floors(id) ON DELETE SET NULL,
  UNIQUE (programme_id, code)
);

CREATE TABLE IF NOT EXISTS programme_conflicts (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  code VARCHAR(12) NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  todo_ids INTEGER[] NOT NULL DEFAULT '{}',
  status VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  UNIQUE (programme_id, code)
);

CREATE TABLE IF NOT EXISTS programme_date_proposals (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  from_date DATE,
  to_date DATE NOT NULL,
  reason TEXT,
  status VARCHAR(10) NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'applied', 'dismissed')),
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_programme_date_proposals_todo ON programme_date_proposals (todo_id, status);

CREATE TABLE IF NOT EXISTS programme_task_keys (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  key VARCHAR(20) NOT NULL,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  UNIQUE (programme_id, key)
);

CREATE TABLE IF NOT EXISTS programme_events (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  kind VARCHAR(30) NOT NULL,
  ref INTEGER,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_programme_events_programme ON programme_events (programme_id, created_at DESC);

-- Part F -------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS programme_baselines (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  taken_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (programme_id, name)
);
CREATE TABLE IF NOT EXISTS programme_baseline_rows (
  baseline_id INTEGER NOT NULL REFERENCES programme_baselines(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES programme_activities(id) ON DELETE CASCADE,
  early_start DATE,
  early_finish DATE,
  PRIMARY KEY (baseline_id, activity_id)
);
CREATE TABLE IF NOT EXISTS programme_delays (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES programme_activities(id) ON DELETE CASCADE,
  days INTEGER NOT NULL,
  reason VARCHAR(20) NOT NULL CHECK (reason IN ('rain', 'labour', 'material_late', 'drawing_late', 'payment_late', 'approval_late', 'design_change', 'other')),
  note TEXT,
  logged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  logged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_programme_delays_programme ON programme_delays (programme_id, logged_at DESC);

CREATE TABLE IF NOT EXISTS programme_licences (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES programme_activities(id) ON DELETE CASCADE,
  ref_no VARCHAR(80),
  issued_on DATE,
  valid_until DATE,
  renew_every_months INTEGER,
  renew_lead_days INTEGER NOT NULL DEFAULT 60,
  attachment_id INTEGER,
  renewal_todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  renewal_notified_at TIMESTAMPTZ,
  notes TEXT,
  UNIQUE (activity_id)
);

CREATE TABLE IF NOT EXISTS programme_payment_milestones (
  id SERIAL PRIMARY KEY,
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE SET NULL,
  package VARCHAR(160) NOT NULL,
  activity_id INTEGER REFERENCES programme_activities(id) ON DELETE SET NULL,
  percent NUMERIC(5, 2),
  amount NUMERIC(14, 2),
  status VARCHAR(8) NOT NULL DEFAULT 'not_due' CHECK (status IN ('not_due', 'due', 'paid')),
  paid_on DATE,
  due_todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  notes TEXT
);

-- One row per thing the lookahead and licence jobs already told people about, so nothing is sent twice.
CREATE TABLE IF NOT EXISTS programme_alerts (
  programme_id INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  kind VARCHAR(30) NOT NULL,
  ref INTEGER NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (programme_id, kind, ref)
);

-- Part G -------------------------------------------------------------------------------------------------------------
-- G1. Task codes: <department letter><category number>.<step number>. Positions order the categories inside a
-- department and the steps inside a category; codes are worked out from them when read and are never stored on links.
ALTER TABLE departments ADD COLUMN IF NOT EXISTS code_letter VARCHAR(2);
CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_code_letter ON departments (business_id, UPPER(code_letter))
  WHERE code_letter IS NOT NULL AND archived_at IS NULL;

CREATE TABLE IF NOT EXISTS department_positions (
  todo_id INTEGER PRIMARY KEY REFERENCES todos(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- G4. The owners cleared from department tasks are kept here so the change can be undone.
CREATE TABLE IF NOT EXISTS department_owner_backup (
  todo_id INTEGER PRIMARY KEY REFERENCES todos(id) ON DELETE CASCADE,
  assignee_id INTEGER,
  members JSONB NOT NULL DEFAULT '[]'::jsonb,
  cleared_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- G5. Status columns per department, like the status labels of a board (055). They sit on top of the stored statuses.
CREATE TABLE IF NOT EXISTS department_status_labels (
  id SERIAL PRIMARY KEY,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  label VARCHAR(60) NOT NULL,
  color VARCHAR(20) NOT NULL DEFAULT 'grey',
  maps_to VARCHAR(20) NOT NULL CHECK (maps_to IN ('todo', 'in_progress', 'blocked', 'in_review', 'on_hold', 'done')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_department_status_labels ON department_status_labels (department_id, sort_order);

CREATE TABLE IF NOT EXISTS department_columns (
  id SERIAL PRIMARY KEY,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  title VARCHAR(80) NOT NULL,
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('text', 'number', 'date', 'person', 'dropdown', 'link')),
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS department_values (
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  column_id INTEGER NOT NULL REFERENCES department_columns(id) ON DELETE CASCADE,
  value JSONB NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (todo_id, column_id)
);

-- G6. People with full control of every department task in a business.
CREATE TABLE IF NOT EXISTS department_editors (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (business_id, user_id)
);

DO $$
DECLARE t TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    FOREACH t IN ARRAY ARRAY['programmes', 'programme_holidays', 'programme_stages', 'programme_floors', 'programme_blocks',
      'programme_block_links', 'programme_conditions', 'programme_activities', 'programme_links', 'programme_check_templates',
      'programme_checks', 'programme_long_lead', 'programme_long_lead_quotes', 'programme_issues', 'programme_conflicts',
      'programme_date_proposals', 'programme_task_keys', 'programme_events', 'programme_baselines', 'programme_baseline_rows',
      'programme_delays', 'programme_licences', 'programme_payment_milestones', 'programme_alerts', 'department_positions',
      'department_owner_backup', 'department_status_labels', 'department_columns', 'department_values', 'department_editors'] LOOP
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    END LOOP;
  END IF;
END $$;

-- Department letters: the first letter of the name, made unique inside the business. Editable in department settings.
DO $$
DECLARE d RECORD; letter TEXT; cand TEXT; i INT;
BEGIN
  FOR d IN SELECT id, business_id, name FROM departments WHERE code_letter IS NULL AND archived_at IS NULL ORDER BY business_id, sort_order, id LOOP
    letter := UPPER(LEFT(REGEXP_REPLACE(d.name, '[^A-Za-z]', '', 'g'), 1));
    IF letter = '' THEN letter := 'X'; END IF;
    cand := letter;
    i := 0;
    WHILE EXISTS (SELECT 1 FROM departments x WHERE x.business_id = d.business_id AND UPPER(x.code_letter) = cand AND x.archived_at IS NULL) AND i < 26 LOOP
      i := i + 1;
      cand := CHR(ASCII('A') + ((ASCII(letter) - ASCII('A') + i) % 26));
    END LOOP;
    UPDATE departments SET code_letter = cand WHERE id = d.id;
  END LOOP;
END $$;

-- Every department gets the six standard status columns once.
INSERT INTO department_status_labels (department_id, label, color, maps_to, sort_order)
SELECT d.id, s.label, s.color, s.maps_to, s.ord
FROM departments d
CROSS JOIN (VALUES (1, 'Not started', 'grey', 'todo'), (2, 'Working on it', 'amber', 'in_progress'),
  (3, 'Waiting on vendor', 'red', 'blocked'), (4, 'For approval', 'purple', 'in_review'),
  (5, 'On hold', 'slate', 'on_hold'), (6, 'Done', 'green', 'done')) AS s(ord, label, color, maps_to)
WHERE d.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM department_status_labels x WHERE x.department_id = d.id);
