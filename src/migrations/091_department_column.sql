-- Migration: 091_department_column.sql
-- The built-in "Department" column on every business board, right after the task. The value is the task's one
-- department (task_classifications, migration 079): nothing is copied into the board.
-- Additive: no existing column, task or value is changed. A board that already has a column called "Department"
-- (built in, or a person's own) is left as it is, and so is one where the built-in column was removed.

INSERT INTO board_columns (board_id, kind, title, system_key, width, sort_order, settings)
SELECT b.id, 'department', 'Department', 'department', 170,
       COALESCE((SELECT MIN(c.sort_order) FROM board_columns c WHERE c.board_id = b.id), 1) - 1,
       '{}'
FROM boards b
WHERE b.business_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM board_columns c WHERE c.board_id = b.id)
  AND NOT EXISTS (
    SELECT 1 FROM board_columns e WHERE e.board_id = b.id
      AND (e.system_key = 'department' OR (e.archived_at IS NULL AND LOWER(TRIM(e.title)) = 'department'))
  );

-- A task's department only counts while it exists and belongs to the task's own business, so a task that moves to
-- another business never carries the old business's department with it. Otherwise as in migration 087.
CREATE OR REPLACE FUNCTION hierarchy_task_department(p_todo INTEGER) RETURNS INTEGER LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT t.id, t.parent_id, 0 AS depth FROM todos t WHERE t.id = p_todo
    UNION ALL
    SELECT p.id, p.parent_id, up.depth + 1 FROM todos p JOIN up ON p.id = up.parent_id WHERE up.depth < 20
  )
  SELECT c.department_id FROM up
  JOIN task_classifications c ON c.todo_id = up.id
  JOIN departments d ON d.id = c.department_id AND d.archived_at IS NULL
  JOIN todos self ON self.id = p_todo
  WHERE d.business_id = COALESCE(self.business_id, c.business_id)
  ORDER BY up.depth LIMIT 1
$$;
