-- The hospital's "HR & Doctors" department is now called "Doctors". Only the name changes: the same row keeps its
-- tasks, sub-tasks, goals, attachments, history and task-code letter. Safe to run again.
UPDATE departments d SET name = 'Doctors'
 WHERE LOWER(d.name) = 'hr & doctors'
   AND NOT EXISTS (SELECT 1 FROM departments x WHERE x.business_id = d.business_id AND LOWER(x.name) = 'doctors'
                     AND x.archived_at IS NULL AND x.id <> d.id);
