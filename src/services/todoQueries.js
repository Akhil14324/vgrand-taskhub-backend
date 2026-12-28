const db = require('../db');
const { APP_TIMEZONE } = require('../utils/recurrence');
const { loadActor } = require('../utils/org');
const { decorateTodo, viewerParams, listOnlyParams } = require('./todoAccess');
const { needsReviewSql } = require('./reviewRule');

const TZ = String(APP_TIMEZONE).replace(/'/g, "''");

/**
 * One to-do as seen by one person. $1..$4 are always the viewer (see viewerParams): $1 decides whose
 * list placement, section and order come back; the rest feed VISIBLE. Extra query parameters start at $5.
 * Used by the to-do routes, the Team Monitor and approvals.
 */
const TODO_SELECT = `
  SELECT t.id, t.title, t.notes, t.due_date, to_char(t.due_time, 'HH24:MI') AS due_time,
         t.priority, t.recurrence, t.is_done, t.done_at, t.done_by, t.created_by, t.created_at, t.updated_at,
         t.parent_id, t.labels, t.deadline_date, to_char(t.deadline_time, 'HH24:MI') AS deadline_time, t.duration_minutes, t.reminder_offsets,
         t.remind_date, to_char(t.remind_time, 'HH24:MI') AS remind_time, t.remind_repeat, t.business_section_id,
         t.sprint_id, t.story_points, t.item_type, t.epic_id, t.release_id, t.board_id, t.start_date,
         t.site_id, t.team_id, t.project_id, hd.department_id,
         (SELECT st.name FROM sites st WHERE st.id = t.site_id) AS site_name,
         (SELECT dn.name FROM departments dn WHERE dn.id = hd.department_id) AS department_name,
         -- The goal it serves (its own, else its main task's; migration 103). A private goal's name is its owner's alone.
         tg.goal_id, (tg.goal_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM goal_tasks own WHERE own.todo_id = t.id)) AS goal_inherited,
         (SELECT gg.title FROM goals gg WHERE gg.id = tg.goal_id AND (gg.scope <> 'personal' OR gg.owner_id = $1)) AS goal_title,
         (SELECT tn.name FROM teams tn WHERE tn.id = t.team_id) AS team_name,
         (SELECT pn.name FROM projects pn WHERE pn.id = t.project_id) AS project_name,
         CASE WHEN t.business_id IS NOT NULL THEN hierarchy_level($1, t.site_id, hd.department_id, t.team_id) END AS _my_scope_level,
         CASE WHEN t.business_id IS NOT NULL THEN hierarchy_level(t.created_by, t.site_id, hd.department_id, t.team_id) END AS _creator_scope_level,
         CASE WHEN t.business_id IS NOT NULL THEN hierarchy_level(t.assignee_id, t.site_id, hd.department_id, t.team_id) END AS _assignee_scope_level,
         CASE WHEN t.business_id IS NOT NULL THEN hierarchy_level(t.submitted_by, t.site_id, hd.department_id, t.team_id) END AS _submitter_scope_level,
         (SELECT sp.name FROM sprints sp WHERE sp.id = t.sprint_id) AS sprint_name,
         (SELECT ep.name FROM epics ep WHERE ep.id = t.epic_id) AS epic_name,
         (SELECT re.name FROM releases re WHERE re.id = t.release_id) AS release_name,
         t.status, t.assignee_id, t.assigned_at, t.started_at, t.status_since, t.status_seconds,
         t.business_id, t.source_business_id, t.requires_approval, t.approved_by, t.approved_at,
         t.submitted_by, t.submitted_at, t.review_state, t.reviewed_by, t.reviewed_at, t.review_note, t.is_warned, t.step_state,
         (SELECT p.created_by FROM todos p WHERE p.id = t.parent_id) AS parent_created_by,
         ((t.due_date + COALESCE(t.due_time, TIME '23:59')) AT TIME ZONE '${TZ}') AS due_at,
         ((t.deadline_date + COALESCE(t.deadline_time, TIME '23:59')) AT TIME ZONE '${TZ}') AS deadline_at,
         (tm.user_id IS NOT NULL) AS is_member,
         tm.list_id, tm.section_id, tm.sort_order, tm.dumped_at, tm.watching, bo.position AS board_pos,
         cu.name AS created_by_name, cu.username AS created_by_username,
         du.name AS done_by_name,
         au.name AS assignee_name, au.username AS assignee_username, au.profile_picture AS assignee_picture,
         COALESCE(ab.user_id, t.created_by) AS assigned_by_id, COALESCE(abu.name, cu.name) AS assigned_by_name,
         t.declined_by, t.declined_giver, t.declined_at, t.declined_reason, t.declined_kind, dcu.name AS declined_by_name,
         su.name AS submitted_by_name,
         apu.name AS approved_by_name,
         rvu.name AS reviewed_by_name,
         b.name AS business_name, b.type AS business_type, b.color AS business_color,
         sb.name AS source_business_name,
         w.message AS warning_message, w.created_at AS warning_created_at,
         (SELECT apr.id FROM approvals apr
           WHERE apr.todo_id = t.id AND apr.kind IN ('todo_deletion', 'task_deletion') AND apr.status = 'pending'
           LIMIT 1) AS pending_delete_request_id,
         (SELECT tr.reviewer_id FROM task_reviews tr
           WHERE tr.todo_id = t.id AND tr.status = 'pending' AND t.status = 'in_review' AND tr.submitted_at >= t.submitted_at) AS review_reviewer_id,
         (SELECT pr.id FROM task_reviews pr WHERE pr.todo_id = t.id AND pr.status = 'pending' AND t.status = 'in_review') AS pending_review_id,
         ${needsReviewSql('t')} AS needs_review,
         (SELECT json_build_object('id', lr.id, 'status', lr.status, 'kind', lr.decision_kind, 'note', LEFT(lr.decision_note, 500),
                   'by', COALESCE(lr.decided_by_name, lr.reviewer_name), 'at', lr.decided_at, 'new_due_date', lr.new_due_date,
                   'reviewer_id', lr.reviewer_id,
                   -- The photos and PDFs the reviewer attached to this decision (rework evidence, migration 102).
                   'files', (SELECT json_agg(json_build_object('id', ra.id, 'url', ra.url, 'filename', ra.filename, 'mime', ra.mime,
                                                               'size', ra.size_bytes) ORDER BY ra.id)
                             FROM todo_attachments ra WHERE ra.review_id = lr.id AND ra.draft = FALSE))
          FROM task_reviews lr WHERE lr.todo_id = t.id AND lr.status <> 'withdrawn' AND (lr.status <> 'pending' OR t.status = 'in_review')
          ORDER BY lr.id DESC LIMIT 1) AS last_review,
         (SELECT COUNT(*)::int FROM todo_blockers bl WHERE bl.todo_id = t.id AND bl.resolved_at IS NULL) AS open_blocker_count,
         (SELECT json_agg(json_build_object('id', dp.id, 'title', dp.title, 'due_date', dp.due_date, 'is_done', dp.is_done,
                                            'status', dp.status, 'assignee_id', dp.assignee_id, 'assignee_name', dpu.name) ORDER BY dp.id)
          FROM todo_dependencies td JOIN todos dp ON dp.id = td.depends_on_id LEFT JOIN users dpu ON dpu.id = dp.assignee_id
          WHERE td.todo_id = t.id AND hierarchy_can_see($1, dp.business_id, dp.site_id, dp.project_id)) AS depends_on,
         -- Workflow (migration 104): blocked while anything it depends on is open (seen or not); ready once all of it is done
         -- and it has not been started. Computed, never stored, so it can never go stale.
         CASE WHEN t.is_done THEN NULL
              WHEN EXISTS (SELECT 1 FROM todo_dependencies d1 JOIN todos p1 ON p1.id = d1.depends_on_id WHERE d1.todo_id = t.id AND NOT p1.is_done) THEN 'blocked'
              WHEN t.status = 'todo' AND EXISTS (SELECT 1 FROM todo_dependencies d2 WHERE d2.todo_id = t.id) THEN 'ready' END AS dep_state,
         -- Carry-forward (migration 107): its last two carries, newest first (the one that brought it into today and
         -- today's own stop): the day it stopped, where, what is next and when it goes on.
         (SELECT json_agg(cx ORDER BY cx.day DESC) FROM (
            SELECT wc.day::text AS day, wc.to_day::text AS to_day, wc.reason, wc.note, wc.next_step, wc.streak, wc.stopped_by
              FROM work_carry wc WHERE wc.todo_id = t.id ORDER BY wc.day DESC LIMIT 2) cx) AS carry,
         -- How many open tasks wait for this one, directly or down the chain.
         (WITH RECURSIVE dn AS (
            SELECT d3.todo_id, 1 AS depth FROM todo_dependencies d3 WHERE d3.depends_on_id = t.id
            UNION
            SELECT d4.todo_id, dn.depth + 1 FROM todo_dependencies d4 JOIN dn ON d4.depends_on_id = dn.todo_id WHERE dn.depth < 25
          ) SELECT COUNT(DISTINCT dn.todo_id)::int FROM dn JOIN todos dx ON dx.id = dn.todo_id WHERE NOT dx.is_done) AS downstream_count,
         t.workflow,
         (SELECT json_agg(json_build_object('id', wb.id, 'name', COALESCE(wu.name, wb.blocked_by_name), 'user_id', wb.blocked_by_user_id, 'note', wb.note) ORDER BY wb.id)
          FROM todo_blockers wb LEFT JOIN users wu ON wu.id = wb.blocked_by_user_id
          WHERE wb.todo_id = t.id AND wb.resolved_at IS NULL AND wb.kind IN ('dependency', 'waiting_on') AND wb.blocked_by_todo_id IS NULL
            AND (wb.blocked_by_user_id IS NOT NULL OR wb.blocked_by_name IS NOT NULL)) AS waiting_on,
         (SELECT COUNT(*)::int FROM todos c WHERE c.parent_id = t.id) AS subtask_count,
         (SELECT COUNT(*)::int FROM todos c WHERE c.parent_id = t.id AND c.is_done) AS subtask_done_count,
         (SELECT COUNT(*)::int FROM todo_comments tc WHERE tc.todo_id = t.id) AS comment_count,
         (SELECT json_build_object('body', LEFT(lc.body, 300), 'author', lu.name, 'at', lc.created_at)
          FROM todo_comments lc LEFT JOIN users lu ON lu.id = lc.user_id
          WHERE lc.todo_id = t.id ORDER BY lc.created_at DESC, lc.id DESC LIMIT 1) AS latest_comment,
         -- A step of the road to opening: the latest day it can finish without holding the opening up (the due date is its work date).
         (SELECT pa.late_finish FROM programme_activities pa WHERE pa.todo_id = t.id ORDER BY pa.id LIMIT 1) AS can_slip_to,
         (SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'username', u.username,
                                            'profile_picture', u.profile_picture) ORDER BY m2.added_at)
          FROM todo_members m2 JOIN users u ON u.id = m2.user_id
          WHERE m2.todo_id = t.id AND m2.watching IS NOT TRUE) AS members,
         CASE WHEN t.business_id IS NULL THEN
           -- A personal to-do: everyone on it; one handed to someone else lists them (and whoever joined), not the giver.
           (SELECT json_agg(json_build_object('id', pu.id, 'name', pu.name, 'username', pu.username,
                                              'profile_picture', pu.profile_picture)
                            ORDER BY (pu.id IS NOT DISTINCT FROM t.assignee_id) DESC, pm.added_at, pu.id)
            FROM todo_members pm JOIN users pu ON pu.id = pm.user_id
            WHERE pm.todo_id = t.id AND pm.watching IS NOT TRUE
              AND NOT (t.assignee_id IS NOT NULL AND t.assignee_id <> t.created_by AND pm.user_id = t.created_by))
         ELSE
         (SELECT json_agg(json_build_object('id', ou.id, 'name', ou.name, 'username', ou.username,
                                            'profile_picture', ou.profile_picture) ORDER BY o.ord, o.at, ou.id)
          FROM (SELECT t.assignee_id AS uid, 0 AS ord, NULL::timestamptz AS at WHERE t.assignee_id IS NOT NULL
                UNION ALL
                SELECT m3.user_id, 1, m3.added_at FROM todo_members m3
                WHERE m3.todo_id = t.id AND m3.is_owner AND m3.user_id IS DISTINCT FROM t.assignee_id) o
          JOIN users ou ON ou.id = o.uid) 
         END AS owners,
         cu.role AS _creator_role, cu.org_level AS _creator_org_level, cub.designation AS _creator_designation,
         au.role AS _assignee_role, au.org_level AS _assignee_org_level, aub.designation AS _assignee_designation,
         su.role AS _submitter_role, su.org_level AS _submitter_org_level, sub.designation AS _submitter_designation
  FROM todos t
  LEFT JOIN LATERAL (SELECT hierarchy_task_department(t.id) AS department_id) hd ON true
  LEFT JOIN LATERAL (SELECT task_goal(t.id) AS goal_id) tg ON true
  LEFT JOIN todo_members tm ON tm.todo_id = t.id AND tm.user_id = $1
  LEFT JOIN todo_board_order bo ON bo.todo_id = t.id AND bo.user_id = $1
  JOIN users cu ON cu.id = t.created_by
  LEFT JOIN users du ON du.id = t.done_by
  LEFT JOIN users au ON au.id = t.assignee_id
  LEFT JOIN users su ON su.id = t.submitted_by
  LEFT JOIN users apu ON apu.id = t.approved_by
  LEFT JOIN users rvu ON rvu.id = t.reviewed_by
  LEFT JOIN businesses b ON b.id = t.business_id
  LEFT JOIN businesses sb ON sb.id = t.source_business_id
  LEFT JOIN user_businesses cub ON cub.user_id = t.created_by AND cub.business_id = t.business_id
  LEFT JOIN user_businesses aub ON aub.user_id = t.assignee_id AND aub.business_id = t.business_id
  LEFT JOIN user_businesses sub ON sub.user_id = t.submitted_by AND sub.business_id = t.business_id
  LEFT JOIN LATERAL (
    SELECT message, created_at FROM warnings WHERE todo_id = t.id ORDER BY created_at DESC LIMIT 1
  ) w ON true
  -- Who gave it to the person doing it: the last "assigned" entry, else whoever made it.
  LEFT JOIN LATERAL (
    SELECT e.user_id FROM todo_events e WHERE e.todo_id = t.id AND e.kind = 'assigned' AND e.user_id IS NOT NULL AND COALESCE(e.meta->>'declined_back', '') <> 'true' ORDER BY e.created_at DESC LIMIT 1
  ) ab ON true
  LEFT JOIN users abu ON abu.id = ab.user_id
  LEFT JOIN users dcu ON dcu.id = t.declined_by`;

/**
 * What the viewer ($1..$4) may see: what is on their own list, plus business to-dos of businesses
 * they belong to (leadership: every business). A task owned by a branch (migration 094) is for that branch (or one
 * sharing its project), the business's managers and leadership. Proposals that were rejected stay visible only to the
 * people who manage that business, and to whoever raised them (they are on the to-do).
 */
const VISIBLE = `(tm.user_id IS NOT NULL OR 0 = ANY($3::int[]) OR (t.business_id IS NOT NULL
    AND ($2::boolean OR t.business_id = ANY($3::int[]))
    AND (t.site_id IS NULL OR $2::boolean OR t.business_id = ANY($4::int[]) OR hierarchy_sees_task($1, t.site_id, t.project_id))
    AND (t.review_state <> 'rejected' OR $2::boolean OR t.business_id = ANY($4::int[])))
  -- A department editor (a negative business id in $3, see viewerParams): the department tasks of that business only.
  OR (t.business_id IS NOT NULL AND (0 - t.business_id) = ANY($3::int[]) AND hierarchy_task_department(t.id) IS NOT NULL))`;

/**
 * Department tasks stay off personal lists (Part G4 of the hospital brief): a task in a department of a business that has
 * department editors, or anything under one, never shows in My work, Top three, personal boards, today and inbox lists,
 * carry-forward or personal reminders. They show in Departments, the road to opening, search, the assistant and the
 * daily brief. Businesses without department editors are not affected.
 *
 * One exception (2026-12-27), while daily accountability is on with `dept_tasks_on_lead_list`: a department task with
 * an assignee (its lead) counts for that lead. `viewer` (a SQL expression) limits it to the lead's own lists; the
 * jobs pass none. Nothing here changes who can see a task.
 */
const LEAD_ON = `EXISTS (SELECT 1 FROM report_settings rs WHERE rs.id = 1 AND rs.settings->>'enabled' = 'true'
    AND COALESCE(rs.settings->>'dept_tasks_on_lead_list', 'true') = 'true')`;
const NOT_DEPT_TASK = (a = 't', viewer = null) => `NOT (${a}.business_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM department_editors de WHERE de.business_id = ${a}.business_id)
    AND hierarchy_task_department(${a}.id) IS NOT NULL
    AND NOT COALESCE(${a}.assignee_id IS NOT NULL${viewer ? ` AND ${a}.assignee_id = ${viewer}` : ''} AND ${LEAD_ON}, FALSE))`;

/**
 * Decorated rows for a viewer. `where` may use $5 and up; `tail` is appended (ORDER BY / LIMIT).
 * Pass `listOnly: true` to see only what is on the viewer's own list.
 * `dumped`: 'hide' (default) leaves out what the viewer sent to their Dump, 'only' returns just that, 'any' both.
 */
const DUMPED = { hide: 'tm.dumped_at IS NULL', only: 'tm.dumped_at IS NOT NULL', any: 'TRUE' };
// Following a to-do I handed to someone (migration 064): hidden from normal lists, returned on request.
const WATCHING = { hide: 'tm.watching IS NOT TRUE', only: 'tm.watching IS TRUE', any: 'TRUE' };
async function listTodos(userId, { where = 'TRUE', params = [], tail = '', actor = null, listOnly = false, seeAll = false, dumped = 'hide', watching = 'hide', personal = false } = {}) {
  const a = actor || await loadActor(userId);
  const viewer = listOnly ? listOnlyParams(userId) : await viewerParams(userId, a, seeAll);
  const result = await db.query(
    `${TODO_SELECT} WHERE ${VISIBLE} AND ${DUMPED[dumped] || DUMPED.hide} AND ${WATCHING[watching] || WATCHING.hide} AND (${where})${personal ? ` AND ${NOT_DEPT_TASK('t', '$1::int')}` : ''} ${tail}`,
    [...viewer, ...params]
  );
  return result.rows.map((row) => decorateTodo(row, a));
}

/** One to-do as seen (and permitted) for a person, or null when they cannot see it. */
async function getTodoFor(todoId, userId, actor = null) {
  const id = parseInt(todoId, 10);
  if (!id) return null;
  const rows = await listTodos(userId, { where: 't.id = $5', params: [id], actor, seeAll: true, dumped: 'any', watching: 'any' });
  return rows[0] || null;
}

/** People on the to-do itself (creator, assignee, @mentioned, shared with). */
async function memberIds(todoId) {
  const result = await db.query('SELECT user_id FROM todo_members WHERE todo_id = $1', [todoId]);
  return result.rows.map((r) => r.user_id);
}

/**
 * Everyone who should hear about a change: the people on it, and for business to-dos also everyone in
 * the business and leadership (they see it in their lists).
 */
async function audienceIds(todoId) {
  const result = await db.query(
    `SELECT user_id FROM todo_members WHERE todo_id = $1
     UNION
     SELECT ub.user_id FROM todos t JOIN user_businesses ub ON ub.business_id = t.business_id WHERE t.id = $1
     UNION
     SELECT u.id FROM users u
       WHERE u.status != 'inactive' AND (u.org_level IS NOT NULL OR u.role IN ('admin', 'super_admin'))
         AND EXISTS (SELECT 1 FROM todos t WHERE t.id = $1 AND t.business_id IS NOT NULL)`,
    [todoId]
  );
  return result.rows.map((r) => r.user_id);
}

/** Ids of everything below a to-do (sub-tasks, their sub-tasks, ...), not including itself. */
async function descendantIds(todoId) {
  const result = await db.query(
    `WITH RECURSIVE tree AS (
       SELECT id FROM todos WHERE parent_id = $1
       UNION ALL
       SELECT c.id FROM todos c JOIN tree ON c.parent_id = tree.id
     ) SELECT id FROM tree`,
    [todoId]
  );
  return result.rows.map((r) => r.id);
}

/** How many levels deep a to-do sits (a top-level to-do is depth 0). */
async function depthOf(todoId) {
  const result = await db.query(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, 0 AS depth FROM todos WHERE id = $1
       UNION ALL
       SELECT p.id, p.parent_id, up.depth + 1 FROM todos p JOIN up ON p.id = up.parent_id
     ) SELECT MAX(depth)::int AS depth FROM up`,
    [todoId]
  );
  return result.rows[0]?.depth ?? 0;
}

/** Height of the sub-tree below a to-do (a to-do without sub-tasks has height 0). */
async function heightOf(todoId) {
  const result = await db.query(
    `WITH RECURSIVE down AS (
       SELECT id, 0 AS depth FROM todos WHERE id = $1
       UNION ALL
       SELECT c.id, down.depth + 1 FROM todos c JOIN down ON c.parent_id = down.id
     ) SELECT MAX(depth)::int AS depth FROM down`,
    [todoId]
  );
  return result.rows[0]?.depth ?? 0;
}

module.exports = {
  NOT_DEPT_TASK,
  LEAD_ON,
  TODO_SELECT,
  VISIBLE,
  listTodos,
  getTodoFor,
  memberIds,
  audienceIds,
  descendantIds,
  depthOf,
  heightOf,
};
