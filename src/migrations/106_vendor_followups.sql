-- Migration: 106_vendor_followups.sql
-- Internal vendor coordination (utils/vendorFollowups.js, routes/vendors.js, jobs/workflowAlerts.js). Additive only.
--
-- Vendors and contractors are contacts, never users: they do not log in. Every vendor task keeps its internal owner
-- (todos.assignee_id), the person who talks to the vendor (workflow.coordinator_id) and the person who approves
-- (workflow.approver_id). todos.workflow gains: vendor_id, contractor_id, committed_date, last_response,
-- pending [{ text, kind: drawing|quotation|document|other, done }], meeting_date, meeting_time.
-- Contact statuses gain follow_up_required and resolved (validated in utils/workflowInfo.js).

-- One row per outside company or person we deal with, per business (NULL = personal / not tied to a company).
CREATE TABLE IF NOT EXISTS vendors (
  id SERIAL PRIMARY KEY,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  kind VARCHAR(12) NOT NULL DEFAULT 'vendor' CHECK (kind IN ('vendor', 'contractor', 'consultant')),
  trade VARCHAR(80),
  contact_name VARCHAR(120),
  phone VARCHAR(20),
  whatsapp VARCHAR(20),
  email VARCHAR(160),
  notes TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_vendors_name
  ON vendors (COALESCE(business_id, 0), LOWER(name)) WHERE archived_at IS NULL;

-- Every call, WhatsApp, email or meeting with a vendor about a task. Never edited after the fact; the task's
-- workflow keeps the current state (status, last contact, next follow-up) and this keeps the history.
CREATE TABLE IF NOT EXISTS vendor_communications (
  id SERIAL PRIMARY KEY,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE SET NULL,
  channel VARCHAR(12) NOT NULL CHECK (channel IN ('call', 'whatsapp', 'email', 'meeting', 'site_visit', 'other')),
  status_after VARCHAR(24),
  notes TEXT,
  response TEXT,
  committed_date DATE,
  follow_up DATE,
  attachment_ids INTEGER[] NOT NULL DEFAULT '{}',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vendor_comms_todo ON vendor_communications(todo_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vendor_comms_vendor ON vendor_communications(vendor_id, created_at DESC);

-- Reminder settings for the whole organisation (one row), changed by leadership in the Vendor Follow-up Centre.
CREATE TABLE IF NOT EXISTS vendor_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO vendor_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

-- Tasks that already name a vendor get a vendor profile (one per business and name) and point at it.
INSERT INTO vendors (business_id, name, contact_name, phone, email, created_by)
SELECT DISTINCT ON (COALESCE(t.business_id, 0), LOWER(TRIM(t.workflow->>'vendor')))
       t.business_id, TRIM(t.workflow->>'vendor'), NULLIF(t.workflow->>'contact_name', ''),
       NULLIF(t.workflow->>'contact_phone', ''), NULLIF(t.workflow->>'contact_email', ''), t.created_by
  FROM todos t
 WHERE t.workflow IS NOT NULL AND COALESCE(TRIM(t.workflow->>'vendor'), '') <> ''
 ORDER BY COALESCE(t.business_id, 0), LOWER(TRIM(t.workflow->>'vendor')), t.id
ON CONFLICT DO NOTHING;

UPDATE todos t
   SET workflow = t.workflow || jsonb_build_object('vendor_id', v.id)
  FROM vendors v
 WHERE t.workflow IS NOT NULL AND NOT (t.workflow ? 'vendor_id')
   AND COALESCE(TRIM(t.workflow->>'vendor'), '') <> ''
   AND COALESCE(v.business_id, 0) = COALESCE(t.business_id, 0)
   AND LOWER(v.name) = LOWER(TRIM(t.workflow->>'vendor'))
   AND v.archived_at IS NULL;

-- The Centre and the alerts look up a vendor's tasks.
CREATE INDEX IF NOT EXISTS idx_todos_workflow_vendor
  ON todos (((workflow->>'vendor_id')::int)) WHERE workflow ? 'vendor_id';
