-- Migration: 085_apple_review_demo_accounts.sql
-- Demo logins for App Store review: one manager and one employee in their own "TaskHub Demo" business, with a few
-- sample tasks (one waiting for review). Adds rows only: no existing user, business, task or setting is changed.
-- The passwords are not stored here, only their bcrypt hashes. People and tasks are only created when the usernames
-- are not taken yet, and the whole block is skipped (with a warning) rather than stopping the server from starting.

DO $demo$
DECLARE
  biz_id INTEGER;
  mgr_id INTEGER;
  emp_id INTEGER;
  dept_sales INTEGER;
  dept_ops INTEGER;
  dept_admin INTEGER;
  t_id INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE LOWER(username) IN ('apple_manager', 'apple_employee')) THEN
    RAISE NOTICE 'Demo accounts already exist, nothing to do';
    RETURN;
  END IF;

  INSERT INTO businesses (name, type, description, color, sort_order)
  VALUES ('TaskHub Demo', 'other', 'Sample business used for App Store review.', 'orange', 99)
  RETURNING id INTO biz_id;

  INSERT INTO users (name, username, password_hash, role, status, business_id, must_change_password)
  VALUES ('Demo Manager', 'apple_manager', '$2a$10$T3swpXdDW0Z..JPzBk/touScxCCQWOTpFk5IUszeVHepsrCO.2rEy', 'user', 'active', biz_id, FALSE)
  RETURNING id INTO mgr_id;

  INSERT INTO users (name, username, password_hash, role, status, business_id, must_change_password)
  VALUES ('Demo Employee', 'apple_employee', '$2a$10$IGJ7KOFJk.OvyJcsLj8J1ucgpyfkTZ4uTH4c4VQnYOKUO5jPzBxQq', 'user', 'active', biz_id, FALSE)
  RETURNING id INTO emp_id;

  INSERT INTO user_businesses (user_id, business_id, designation, title) VALUES
    (mgr_id, biz_id, 'manager', 'Demo Manager'),
    (emp_id, biz_id, 'member', 'Demo Employee')
  ON CONFLICT (user_id, business_id) DO NOTHING;

  -- Departments (migration 079 only filled businesses that existed then).
  INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz_id, 'Sales & Marketing', 1, mgr_id) RETURNING id INTO dept_sales;
  INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz_id, 'Operations', 2, mgr_id) RETURNING id INTO dept_ops;
  INSERT INTO departments (business_id, name, sort_order, created_by) VALUES (biz_id, 'Administration', 3, mgr_id) RETURNING id INTO dept_admin;
  INSERT INTO department_members (department_id, user_id, is_manager) VALUES
    (dept_sales, mgr_id, TRUE), (dept_ops, mgr_id, TRUE), (dept_admin, mgr_id, TRUE),
    (dept_sales, emp_id, FALSE), (dept_ops, emp_id, FALSE), (dept_admin, emp_id, FALSE);

  -- 1. To do, sales
  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, title, notes, status, due_date)
  VALUES (biz_id, mgr_id, emp_id, NOW(), 'Prepare the weekly sales summary', 'Sample task for App Review.', 'todo', CURRENT_DATE + 2)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_sales, mgr_id, NOW());

  -- 2. In progress, operations
  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, started_at, title, notes, status, due_date)
  VALUES (biz_id, mgr_id, emp_id, NOW(), NOW(), 'Update the daily stock checklist', 'Sample task for App Review.', 'in_progress', CURRENT_DATE + 1)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_ops, mgr_id, NOW());

  -- 3. Waiting for the manager's review, administration
  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, started_at, title, notes, status, due_date,
                     submitted_by, submitted_at)
  VALUES (biz_id, mgr_id, emp_id, NOW() - INTERVAL '2 hours', NOW() - INTERVAL '2 hours', 'Compare the three vendor quotes',
          'Sample task for App Review.', 'in_review', CURRENT_DATE, emp_id, NOW() - INTERVAL '30 minutes')
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_admin, mgr_id, NOW());
  INSERT INTO task_reviews (todo_id, round, submitted_by, submitter_name, reviewer_id, reviewer_name, submit_note, submitted_at, status)
  VALUES (t_id, 1, emp_id, 'Demo Employee', mgr_id, 'Demo Manager', 'Quotes compared, ready for your review.', NOW() - INTERVAL '30 minutes', 'pending');

  -- 4. Done, sales
  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, title, notes, status, is_done, done_at, done_by, due_date)
  VALUES (biz_id, mgr_id, emp_id, NOW() - INTERVAL '2 days', 'Send the welcome email to new customers', 'Sample task for App Review.',
          'done', TRUE, NOW() - INTERVAL '1 day', emp_id, CURRENT_DATE - 1)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id), (t_id, emp_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_sales, mgr_id, NOW());

  -- 5. The manager's own task, administration
  INSERT INTO todos (business_id, created_by, assignee_id, assigned_at, title, notes, status, due_date)
  VALUES (biz_id, mgr_id, mgr_id, NOW(), 'Approve the monthly team schedule', 'Sample task for App Review.', 'todo', CURRENT_DATE + 3)
  RETURNING id INTO t_id;
  INSERT INTO todo_members (todo_id, user_id, added_by) VALUES (t_id, mgr_id, mgr_id);
  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES (t_id, dept_admin, mgr_id, NOW());
EXCEPTION WHEN OTHERS THEN
  -- The block above is undone as a whole; the app still starts, and the accounts can be added from the Organisation screen.
  RAISE WARNING 'Demo accounts were not created: %', SQLERRM;
END
$demo$;
