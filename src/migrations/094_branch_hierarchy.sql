-- Migration: 094_branch_hierarchy.sql
-- Organisation -> business -> region -> branch -> department -> team -> project -> task -> sub-task.
-- Region, team and project are optional. A branch is a `sites` row (migration 053).
-- Additive: existing rows keep NULL in every new column, so who can see existing tasks does not change.

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS regions (
  id SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_regions_name ON regions (business_id, LOWER(name)) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS region_managers (
  region_id INTEGER NOT NULL REFERENCES regions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (region_id, user_id)
);

ALTER TABLE sites ADD COLUMN IF NOT EXISTS code VARCHAR(20);
ALTER TABLE sites ADD COLUMN IF NOT EXISTS region_id INTEGER REFERENCES regions(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sites_code ON sites (business_id, LOWER(code)) WHERE code IS NOT NULL;

-- A department belongs to the whole business (site_id NULL) or to one branch; the same name in two branches is two
-- departments. parent_id makes sub-departments. Heads are department_members.is_manager.
ALTER TABLE departments ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE departments ADD COLUMN IF NOT EXISTS parent_id INTEGER REFERENCES departments(id) ON DELETE SET NULL;
DROP INDEX IF EXISTS idx_departments_name;
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_scope_name
  ON departments (business_id, COALESCE(site_id, 0), LOWER(name)) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS teams (
  id SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  name VARCHAR(80) NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_teams_business ON teams (business_id);

CREATE TABLE IF NOT EXISTS team_members (
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_lead BOOLEAN NOT NULL DEFAULT FALSE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members (user_id);

CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_hold', 'completed')),
  start_date DATE,
  due_date DATE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_projects_business ON projects (business_id);

-- Branches taking part in a shared project, besides the owning one.
CREATE TABLE IF NOT EXISTS project_sites (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, site_id)
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS primary_site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reports_to_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- One owning branch per task (site_id). The department stays where it already was (task_classifications).
ALTER TABLE todos ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL;
ALTER TABLE todos ADD COLUMN IF NOT EXISTS team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL;
ALTER TABLE todos ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_todos_site ON todos (site_id) WHERE site_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_todos_project ON todos (project_id) WHERE project_id IS NOT NULL;

-- A sub-task always sits where its parent sits; a task that changes business leaves its old branch.
CREATE OR REPLACE FUNCTION hierarchy_inherit() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT p.site_id, p.team_id, p.project_id INTO NEW.site_id, NEW.team_id, NEW.project_id
    FROM todos p WHERE p.id = NEW.parent_id;
  ELSIF NEW.business_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id) THEN
    NEW.site_id := NULL;
    NEW.team_id := NULL;
    NEW.project_id := NULL;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION hierarchy_cascade() RETURNS TRIGGER AS $$
BEGIN
  UPDATE todos SET site_id = NEW.site_id, team_id = NEW.team_id, project_id = NEW.project_id
  WHERE parent_id = NEW.id
    AND (site_id IS DISTINCT FROM NEW.site_id OR team_id IS DISTINCT FROM NEW.team_id OR project_id IS DISTINCT FROM NEW.project_id);
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_hierarchy_inherit ON todos;
CREATE TRIGGER trg_hierarchy_inherit BEFORE INSERT OR UPDATE OF parent_id, business_id, site_id, team_id, project_id ON todos
  FOR EACH ROW EXECUTE FUNCTION hierarchy_inherit();
DROP TRIGGER IF EXISTS trg_hierarchy_cascade ON todos;
CREATE TRIGGER trg_hierarchy_cascade AFTER UPDATE OF parent_id, business_id, site_id, team_id, project_id ON todos
  FOR EACH ROW EXECUTE FUNCTION hierarchy_cascade();

-- The department of a task: its own, else the nearest parent's.
CREATE OR REPLACE FUNCTION hierarchy_task_department(p_todo INTEGER) RETURNS INTEGER LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT t.id, t.parent_id, 0 AS depth FROM todos t WHERE t.id = p_todo
    UNION ALL
    SELECT p.id, p.parent_id, up.depth + 1 FROM todos p JOIN up ON p.id = up.parent_id WHERE up.depth < 20
  )
  SELECT c.department_id FROM up JOIN task_classifications c ON c.todo_id = up.id
  WHERE c.department_id IS NOT NULL ORDER BY up.depth LIMIT 1
$$;

-- Seniority a person holds over one slice of a business through a scoped role (same scale as utils/org.js):
-- 5 regional or branch manager, 6 department head or team leader, NULL none.
CREATE OR REPLACE FUNCTION hierarchy_level(p_user INTEGER, p_site INTEGER, p_department INTEGER, p_team INTEGER)
RETURNS INTEGER LANGUAGE sql STABLE AS $$
  SELECT LEAST(
    (SELECT 5 FROM site_members WHERE site_id = p_site AND user_id = p_user AND designation IN ('head', 'manager')),
    (SELECT 5 FROM sites s JOIN region_managers r ON r.region_id = s.region_id WHERE s.id = p_site AND r.user_id = p_user LIMIT 1),
    (WITH RECURSIVE chain AS (
       SELECT id, parent_id, 0 AS depth FROM departments WHERE id = p_department
       UNION ALL
       SELECT d.id, d.parent_id, c.depth + 1 FROM departments d JOIN chain c ON d.id = c.parent_id WHERE c.depth < 20
     )
     SELECT 6 FROM chain JOIN department_members m ON m.department_id = chain.id WHERE m.user_id = p_user AND m.is_manager LIMIT 1),
    (SELECT 6 FROM team_members WHERE team_id = p_team AND user_id = p_user AND is_lead)
  )
$$;

CREATE OR REPLACE FUNCTION hierarchy_in_branch(p_user INTEGER, p_site INTEGER) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM site_members WHERE site_id = p_site AND user_id = p_user)
      OR EXISTS (SELECT 1 FROM sites s JOIN region_managers r ON r.region_id = s.region_id WHERE s.id = p_site AND r.user_id = p_user)
$$;

-- May a person who works in the business see a task of this branch? Business-wide tasks (no branch): yes. Branch tasks:
-- people of the owning branch, or of a branch sharing the task's project. (Leadership and business managers are
-- checked by the callers, or by hierarchy_can_see below.)
CREATE OR REPLACE FUNCTION hierarchy_sees_task(p_user INTEGER, p_site INTEGER, p_project INTEGER) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT p_site IS NULL
      OR hierarchy_in_branch(p_user, p_site)
      OR (p_project IS NOT NULL AND (
            EXISTS (SELECT 1 FROM project_sites ps WHERE ps.project_id = p_project AND hierarchy_in_branch(p_user, ps.site_id))
            OR EXISTS (SELECT 1 FROM projects pr WHERE pr.id = p_project AND pr.site_id IS NOT NULL AND hierarchy_in_branch(p_user, pr.site_id))))
$$;

-- The whole rule in one place, for queries that do not go through the shared to-do filter.
CREATE OR REPLACE FUNCTION hierarchy_can_see(p_user INTEGER, p_business INTEGER, p_site INTEGER, p_project INTEGER)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT p_site IS NULL
      OR EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND (u.org_level IS NOT NULL OR u.role IN ('admin', 'super_admin')))
      OR EXISTS (SELECT 1 FROM user_businesses ub WHERE ub.user_id = p_user AND ub.business_id = p_business AND ub.designation IN ('head', 'manager'))
      OR hierarchy_sees_task(p_user, p_site, p_project)
$$;

-- New tables join the archive of deleted rows (migration 054).
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['regions', 'region_managers', 'teams', 'team_members', 'projects', 'project_sites'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_archive_deleted ON %I', t);
    EXECUTE format('CREATE TRIGGER trg_archive_deleted BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION archive_deleted_row()', t);
  END LOOP;
END $$;

-- Same lock-down as the other tables (migration 087_lock_down_public_tables): the server owns them and is not affected.
ALTER TABLE regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE region_managers ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_sites ENABLE ROW LEVEL SECURITY;
