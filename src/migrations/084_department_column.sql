-- Task boards get a built-in Department column, shown right after the task title. It only reads the task's department
-- (its classification, else its main task's); nothing is stored per task. Additive: one column row per live board.
INSERT INTO board_columns (board_id, kind, title, system_key, width, sort_order, settings)
SELECT b.id, 'department', 'Department', 'department', 170,
       COALESCE((SELECT MIN(sort_order) FROM board_columns c WHERE c.board_id = b.id AND c.archived_at IS NULL), 1) - 1, '{}'
FROM boards b
WHERE b.archived_at IS NULL
  AND EXISTS (SELECT 1 FROM board_columns c WHERE c.board_id = b.id AND c.system_key = 'status')
  AND NOT EXISTS (SELECT 1 FROM board_columns c WHERE c.board_id = b.id AND c.system_key = 'department' AND c.archived_at IS NULL);
