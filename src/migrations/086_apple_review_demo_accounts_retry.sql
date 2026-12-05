-- Migration: 086_apple_review_demo_accounts_retry.sql
-- Second attempt at the App Store review demo logins (migration 085 may have been skipped by its own safety net).
-- Adds rows only. Each part runs on its own, so a problem with the sample data can never stop the two logins from
-- being created. If the accounts already exist they are kept; their password and active status are set again.
-- Warnings in the deploy log start with "[demo-accounts]".

-- 1. The two logins (the part that matters).
DO $step1$
BEGIN
  INSERT INTO users (name, username, password_hash, role, status)
  SELECT 'Demo Manager', 'apple_manager', '$2a$10$T3swpXdDW0Z..JPzBk/touScxCCQWOTpFk5IUszeVHepsrCO.2rEy', 'user', 'active'
  WHERE NOT EXISTS (SELECT 1 FROM users WHERE LOWER(username) = 'apple_manager');
  INSERT INTO users (name, username, password_hash, role, status)
  SELECT 'Demo Employee', 'apple_employee', '$2a$10$IGJ7KOFJk.OvyJcsLj8J1ucgpyfkTZ4uTH4c4VQnYOKUO5jPzBxQq', 'user', 'active'
  WHERE NOT EXISTS (SELECT 1 FROM users WHERE LOWER(username) = 'apple_employee');

  UPDATE users SET password_hash = '$2a$10$T3swpXdDW0Z..JPzBk/touScxCCQWOTpFk5IUszeVHepsrCO.2rEy', status = 'active', must_change_password = FALSE WHERE LOWER(username) = 'apple_manager';
  UPDATE users SET password_hash = '$2a$10$IGJ7KOFJk.OvyJcsLj8J1ucgpyfkTZ4uTH4c4VQnYOKUO5jPzBxQq', status = 'active', must_change_password = FALSE WHERE LOWER(username) = 'apple_employee';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[demo-accounts] logins were not created: %', SQLERRM;
END
$step1$;

-- 2. Their own business, and who belongs to it.
DO $step2$
DECLARE
  biz_id INTEGER;
BEGIN
  SELECT id INTO biz_id FROM businesses WHERE name = 'TaskHub Demo' ORDER BY id LIMIT 1;
  IF biz_id IS NULL THEN
    INSERT INTO businesses (name, type, description, color, sort_order)
    VALUES ('TaskHub Demo', 'other', 'Sample business used for App Store review.', 'orange', 99)
    RETURNING id INTO biz_id;
  END IF;
  INSERT INTO user_businesses (user_id, business_id, designation, title)
  SELECT id, biz_id, 'manager', 'Demo Manager' FROM users WHERE LOWER(username) = 'apple_manager'
  ON CONFLICT (user_id, business_id) DO UPDATE SET designation = EXCLUDED.designation, title = EXCLUDED.title;
  INSERT INTO user_businesses (user_id, business_id, designation, title)
  SELECT id, biz_id, 'member', 'Demo Employee' FROM users WHERE LOWER(username) = 'apple_employee'
  ON CONFLICT (user_id, business_id) DO UPDATE SET designation = EXCLUDED.designation, title = EXCLUDED.title;
  UPDATE users SET business_id = biz_id WHERE LOWER(username) IN ('apple_manager', 'apple_employee') AND business_id IS NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[demo-accounts] business was not set up: %', SQLERRM;
END
$step2$;

-- 3. Departments and sample tasks (only when the demo business has no tasks yet).
DO $step3$
DECLARE
  biz_id INTEGER;
  mgr_id INTEGER;
  emp_id INTEGER;
  dept_sales INTEGER;
  dept_ops INTEGER;
  dept_admin INTEGER;
  t_id INTEGER;
BEGIN
  SELECT id INTO biz_id FROM businesses WHERE name = 'TaskHub Demo' ORDER BY id LIMIT 1;
  SELECT id INTO mgr_id FROM users WHERE LOWER(username) = 'apple_manager';
  SELECT id INTO emp_id FROM users WHERE LOWER(username) = 'apple_employee';
  IF biz_id IS NULL OR mgr_id IS NULL OR emp_id IS NULL THEN
    RAISE WARNING '[demo-accounts] sample data skipped: business or logins missing';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM todos WHERE business_id = biz_id) THEN RETURN; END IF;

  SELECT id INTO dept_sales FROM departments WHERE business_id = biz_id AND name = 'Sales & Marketing' AND archived_at IS NULL;
  IF dept_sales IS NULL THEN
    INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz_id, 'Sales & Marketing', 1, mgr_id) RETURNING id INTO dept_sales;
  END IF;
  SELECT id INTO dept_ops FROM departments WHERE business_id = biz_id AND name = 'Operations' AND archived_at IS NULL;
  IF dept_ops IS NULL THEN
    INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz_id, 'Operations', 2, mgr_id) RETURNING id INTO dept_ops;
  END IF;
  SELECT id INTO dept_admin FROM departments WHERE business_id = biz_id AND name = 'Administration' AND archived_at IS NULL;
  IF dept_admin IS NULL THEN
    INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz_id, 'Administration', 3, mgr_id) RETURNING id INTO dept_admin;
  END IF;
  INSERT INTO department_members (department_id, user_id, is_manager) VALUES
    (dept_sales, mgr_id, TRUE), (dept_ops, mgr_id, TRUE), (dept_admin, mgr_id, TRUE),
    (dept_sales, emp_id, FALSE), (dept_ops, emp_id, FALSE), (dept_admin, emp_id, FALSE)
  ON CONFLICT DO NOTHING;

  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, title, notes, status, due_date)
  VALUES (biz_id, mgr_id, emp_id, NOW(), 'Prepare the weekly sales summary', 'Sample task for App Review.', 'todo', CURRENT_DATE + 2)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_sales, mgr_id, NOW());

  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, started_at, title, notes, status, due_date)
  VALUES (biz_id, mgr_id, emp_id, NOW(), NOW(), 'Update the daily stock checklist', 'Sample task for App Review.', 'in_progress', CURRENT_DATE + 1)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_ops, mgr_id, NOW());

  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, started_at, title, notes, status, due_date, submitted_by, submitted_at)
  VALUES (biz_id, mgr_id, emp_id, NOW() - INTERVAL '2 hours', NOW() - INTERVAL '2 hours', 'Compare the three vendor quotes',
          'Sample task for App Review.', 'in_review', CURRENT_DATE, emp_id, NOW() - INTERVAL '30 minutes')
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_admin, mgr_id, NOW());
  INSERT INTO task_reviews (todo_id, round, submitted_by, submitter_name, reviewer_id, reviewer_name, submit_note, submitted_at, status)
  VALUES (t_id, 1, emp_id, 'Demo Employee', mgr_id, 'Demo Manager', 'Quotes compared, ready for your review.', NOW() - INTERVAL '30 minutes', 'pending');

  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, title, notes, status, is_done, done_at, done_by, due_date)
  VALUES (biz_id, mgr_id, emp_id, NOW() - INTERVAL '2 days', 'Send the welcome email to new customers', 'Sample task for App Review.',
          'done', TRUE, NOW() - INTERVAL '1 day', emp_id, CURRENT_DATE - 1)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_sales, mgr_id, NOW());

  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, title, notes, status, due_date)
  VALUES (biz_id, mgr_id, mgr_id, NOW(), 'Approve the monthly team schedule', 'Sample task for App Review.', 'todo', CURRENT_DATE + 3)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_admin, mgr_id, NOW());
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[demo-accounts] sample data was not created: %', SQLERRM;
END
$step3$;
