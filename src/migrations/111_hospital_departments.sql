-- Migration: 111_hospital_departments.sql
-- The hospital business (V Grand HealthCare, the business whose name matches '%health%care%') gets its own six
-- departments. Additive and safe to run twice: nothing is deleted, nothing of another business is touched (VGrand
-- Infra's sample "Hospital" department from migration 110 stays as it is), a business that is not there is skipped.
--
-- NOTE for services/departments.js ensureDefaults(): it only fills a business that has ZERO department rows, and
-- archived rows count as rows. The generic departments archived here therefore never come back.
DO $dept$
DECLARE
  biz INT;
  owner_user INT;
  d RECORD;
  uname TEXT;
  uid INT;
BEGIN
  SELECT id INTO biz FROM businesses WHERE name ILIKE '%health%care%' AND archived_at IS NULL ORDER BY id LIMIT 1;
  IF biz IS NULL THEN
    RAISE NOTICE 'No hospital business found: departments left as they are';
    RETURN;
  END IF;
  SELECT id INTO owner_user FROM users WHERE status = 'active' AND (LOWER(username) = 'owner' OR role = 'super_admin')
    ORDER BY (LOWER(username) = 'owner') DESC NULLS LAST, id LIMIT 1;

  -- Archive the generic departments nothing uses. Never delete.
  UPDATE departments x SET archived_at = NOW()
   WHERE x.business_id = biz AND x.archived_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM task_classifications c WHERE c.department_id = x.id OR c.suggested_department_id = x.id)
     AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.department_id = x.id)
     AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.department_id = x.id)
     AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.department_id = x.id)
     AND LOWER(x.name) NOT IN ('construction & mep', 'purchase & vendors', 'approvals & licences', 'finance & loan',
                               'hospital setup & handover', 'hr & doctors');

  FOR d IN SELECT * FROM (VALUES
      ('Construction & MEP', 1), ('Purchase & Vendors', 2), ('Approvals & Licences', 3),
      ('Finance & Loan', 4), ('Hospital Setup & Handover', 5), ('HR & Doctors', 6)) AS v(name, ord) LOOP
    IF NOT EXISTS (SELECT 1 FROM departments WHERE business_id = biz AND LOWER(name) = LOWER(d.name) AND archived_at IS NULL) THEN
      INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz, d.name, d.ord, owner_user);
    END IF;
  END LOOP;

  -- The people who own hospital items must be members of the business to see and own them. Designations stay.
  FOREACH uname IN ARRAY ARRAY['kaushal', 'akhil', 'vamsi_krishna', 'deepika_m', 'ashok', 'nagarjuna'] LOOP
    SELECT id INTO uid FROM users WHERE LOWER(username) = uname ORDER BY id LIMIT 1;
    IF uid IS NULL THEN
      RAISE NOTICE 'User % not found: not added to the hospital business', uname;
    ELSE
      INSERT INTO user_businesses (user_id, business_id, designation) VALUES (uid, biz, 'member')
      ON CONFLICT (user_id, business_id) DO NOTHING;
    END IF;
  END LOOP;
END
$dept$;
