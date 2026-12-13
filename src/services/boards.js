const db = require('../db');
const {
  SYSTEM_COLUMNS, DEFAULT_COLUMNS, DEFAULT_EXTRA_COLUMNS, DEFAULT_STATUS_LABELS, DEFAULT_VIEWS, withDefault,
} = require('../utils/columns');
const { boardAccess } = require('../utils/boardAccess');

/**
 * Board helpers that need the database (migration 055). `q` is any pg-style query object (db, a client, or
 * the direct pool used by migrations).
 */

/** Add a built-in column (and, for Status, its labels) to a board. Returns the column row. */
async function addSystemColumn(q, boardId, key, sortOrder, createdBy = null) {
  const def = SYSTEM_COLUMNS[key];
  const existing = await q.query(
    'SELECT * FROM board_columns WHERE board_id = $1 AND system_key = $2 AND archived_at IS NULL',
    [boardId, key]
  );
  if (existing.rows.length) return existing.rows[0];
  const col = (await q.query(
    `INSERT INTO board_columns (board_id, kind, title, system_key, width, sort_order, settings, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [boardId, def.kind, def.title, key, def.width || 160, sortOrder, def.settings || {}, createdBy]
  )).rows[0];
  if (def.kind === 'status') await addStatusLabels(q, col.id);
  return col;
}

async function addStatusLabels(q, columnId, labels = DEFAULT_STATUS_LABELS) {
  for (const [i, l] of labels.entries()) {
    await q.query(
      'INSERT INTO status_labels (column_id, label, color, maps_to, sort_order) VALUES ($1, $2, $3, $4, $5)',
      [columnId, l.label, l.color, l.maps_to || null, i + 1]
    );
  }
}

/** A board with no columns yet gets the default columns, status labels and views. Idempotent. */
async function ensureBoardDefaults(q, boardId, createdBy = null) {
  const has = await q.query('SELECT 1 FROM board_columns WHERE board_id = $1 LIMIT 1', [boardId]);
  if (!has.rows.length) {
    // A business board also says which department each task is in, right after the task; departments belong to a
    // business, so a personal board leaves that column out.
    const owner = await q.query('SELECT business_id FROM boards WHERE id = $1', [boardId]);
    for (const [i, key] of DEFAULT_COLUMNS.entries()) {
      if (key === 'department' && !owner.rows[0]?.business_id) continue;
      await addSystemColumn(q, boardId, key, i + 1, createdBy);
    }
    for (const [i, c] of DEFAULT_EXTRA_COLUMNS.entries()) {
      await q.query(
        'INSERT INTO board_columns (board_id, kind, title, width, sort_order, settings, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [boardId, c.kind, c.title, c.width, DEFAULT_COLUMNS.length + i + 1, {}, createdBy]
      );
    }
  }
  const views = await q.query('SELECT 1 FROM board_views WHERE board_id = $1 LIMIT 1', [boardId]);
  if (!views.rows.length) {
    for (const [i, v] of DEFAULT_VIEWS.entries()) {
      await q.query(
        'INSERT INTO board_views (board_id, owner_id, kind, name, settings, sort_order) VALUES ($1, NULL, $2, $3, $4, $5)',
        [boardId, v.kind, v.name, v.settings, i + 1]
      );
    }
  }
}

/** The business's default board (created if missing): where its tasks land when no board is named. */
async function defaultBoardFor(q, businessId) {
  const found = await q.query('SELECT id FROM boards WHERE business_id = $1 AND is_default', [businessId]);
  if (found.rows.length) return found.rows[0].id;
  const biz = (await q.query('SELECT id, name, color FROM businesses WHERE id = $1', [businessId])).rows[0];
  if (!biz) return null;
  const created = await q.query(
    `INSERT INTO boards (scope, business_id, name, kind, is_default, icon, color)
     VALUES ('business', $1, $2, 'business', TRUE, 'grid-outline', $3)
     ON CONFLICT (business_id) WHERE is_default DO NOTHING RETURNING id`,
    [biz.id, biz.name, biz.color]
  );
  const id = created.rows[0]?.id
    || (await q.query('SELECT id FROM boards WHERE business_id = $1 AND is_default', [businessId])).rows[0].id;
  await ensureBoardDefaults(q, id);
  return id;
}

/**
 * Runs with every migration pass: every business has its default board, every board has its defaults, and
 * business tasks and sections that have no board yet are placed on their business's default board. Touches
 * only the board columns (migration 055), never existing data.
 */
async function backfillBoards(q, { log = console.log } = {}) {
  const missing = await q.query(
    'SELECT id FROM businesses b WHERE NOT EXISTS (SELECT 1 FROM boards x WHERE x.business_id = b.id AND x.is_default)'
  );
  for (const b of missing.rows) {
    await defaultBoardFor(q, b.id);
    log(`  + default board for business ${b.id}`);
  }
  const bare = await q.query(
    'SELECT id FROM boards b WHERE NOT EXISTS (SELECT 1 FROM board_columns c WHERE c.board_id = b.id)'
  );
  for (const b of bare.rows) await ensureBoardDefaults(q, b.id);
  const unplaced = await q.query('SELECT 1 FROM todos WHERE board_id IS NULL AND business_id IS NOT NULL LIMIT 1');
  if (unplaced.rows.length) {
    // Placing a task on its board is not an edit: keep its updated_at (the trigger is paused meanwhile).
    await q.query('ALTER TABLE todos DISABLE TRIGGER update_todos_updated_at');
    try {
      await q.query(
        `UPDATE todos t SET board_id = bd.id FROM boards bd
         WHERE bd.business_id = t.business_id AND bd.is_default AND t.board_id IS NULL AND t.business_id IS NOT NULL`
      );
    } finally {
      await q.query('ALTER TABLE todos ENABLE TRIGGER update_todos_updated_at');
    }
  }
  await q.query(
    `UPDATE todo_sections s SET board_id = bd.id FROM boards bd
     WHERE bd.business_id = s.business_id AND bd.is_default AND s.board_id IS NULL AND s.business_id IS NOT NULL`
  );
}

/**
 * Check and save a column's default once the column (and, for a status, its labels) exists. A status default
 * may be given by name ({ label: 'Done' }). Returns the column with its final settings.
 */
async function settleDefault(q, col, known = {}) {
  const settings = { ...(col.settings || {}) };
  if (settings.default === undefined) return col;
  const ctx = { ...known };
  if (col.kind === 'status') {
    const labels = (await q.query('SELECT id, label FROM status_labels WHERE column_id = $1 AND archived_at IS NULL', [col.id])).rows;
    ctx.labelIds = labels.map((l) => l.id);
    const name = settings.default?.label;
    if (name !== undefined) {
      settings.default = labels.find((l) => l.label.toLowerCase() === String(name).trim().toLowerCase())?.id ?? null;
    }
  }
  const final = withDefault(col.kind, settings, ctx).settings;
  return (await q.query('UPDATE board_columns SET settings = $2 WHERE id = $1 RETURNING *', [col.id, final])).rows[0];
}

/** Give the tasks already on the board a new column's default. Tasks that arrive later: applyPropertyDefaults. */
async function backfillDefault(q, board, col) {
  if (col.system_key || col.settings?.default === undefined) return;
  const value = JSON.stringify(col.settings.default);
  if (board.kind === 'my_todos') {
    await q.query(
      `INSERT INTO item_values (todo_id, column_id, value)
       SELECT t.id, $1, $2::jsonb FROM todos t JOIN todo_members m ON m.todo_id = t.id AND m.user_id = $3
        WHERE t.business_id IS NULL AND ($4::int IS NULL OR m.list_id = $4)
       ON CONFLICT (todo_id, column_id) DO NOTHING`,
      [col.id, value, board.owner_id, col.group_id]
    );
    return;
  }
  await q.query(
    `INSERT INTO item_values (todo_id, column_id, value)
     SELECT t.id, $1, $2::jsonb FROM todos t LEFT JOIN todos p ON p.id = t.parent_id
      WHERE t.board_id = $3 AND ($4::int IS NULL OR COALESCE(p.business_section_id, t.business_section_id) = $4)
     ON CONFLICT (todo_id, column_id) DO NOTHING`,
    [col.id, value, board.id, col.group_id]
  );
}

/**
 * A task that has just arrived on a board (made, copied or moved there) starts with the board's default values.
 * A personal to-do also gets those of each member's own "My to-dos" board. A value it already has is kept.
 */
async function applyPropertyDefaults(q, todoIds) {
  const ids = [].concat(todoIds).filter(Boolean);
  if (!ids.length) return;
  await q.query(
    `INSERT INTO item_values (todo_id, column_id, value)
     SELECT x.todo_id, c.id, c.settings -> 'default'
       FROM (
         SELECT t.id AS todo_id, t.board_id, COALESCE(p.business_section_id, t.business_section_id) AS group_id
           FROM todos t LEFT JOIN todos p ON p.id = t.parent_id
          WHERE t.id = ANY($1::int[]) AND t.board_id IS NOT NULL
         UNION
         SELECT t.id, b.id, m.list_id
           FROM todos t
           JOIN todo_members m ON m.todo_id = t.id
           JOIN boards b ON b.owner_id = m.user_id AND b.kind = 'my_todos'
          WHERE t.id = ANY($1::int[]) AND t.business_id IS NULL
       ) x
       JOIN board_columns c ON c.board_id = x.board_id AND (c.group_id IS NULL OR c.group_id = x.group_id)
      WHERE c.archived_at IS NULL AND c.system_key IS NULL AND c.settings -> 'default' IS NOT NULL
        AND (c.kind <> 'status' OR EXISTS (
          SELECT 1 FROM status_labels l WHERE l.column_id = c.id AND l.archived_at IS NULL
             AND l.id::text = c.settings -> 'default' ->> 'label_id'))
     ON CONFLICT (todo_id, column_id) DO NOTHING`,
    [ids]
  );
}

async function loadBoard(boardId) {
  const id = parseInt(boardId, 10);
  if (!id) return null;
  return (await db.query('SELECT * FROM boards WHERE id = $1', [id])).rows[0] || null;
}

async function boardMembers(boardId) {
  return (await db.query(
    `SELECT bm.user_id, bm.role, u.name, u.username, u.profile_picture
     FROM board_members bm JOIN users u ON u.id = bm.user_id
     WHERE bm.board_id = $1 AND u.status != 'inactive' ORDER BY u.name`,
    [boardId]
  )).rows;
}

/** Board plus the actor's access to it, or null when they cannot see it. */
async function boardFor(boardId, actor) {
  // The board and its members are read together (two round trips became one).
  const id = parseInt(boardId, 10);
  if (!id) return null;
  const [board, members] = await Promise.all([loadBoard(id), boardMembers(id)]);
  if (!board) return null;
  const access = boardAccess(actor, board, members);
  if (!access.view) return null;
  return { board, members, access };
}

/** Everyone who should hear that a board changed shape. */
async function boardAudience(board) {
  if (board.scope === 'personal') {
    const r = await db.query('SELECT user_id FROM board_members WHERE board_id = $1', [board.id]);
    return [...new Set([board.owner_id, ...r.rows.map((x) => x.user_id)].filter(Boolean))];
  }
  const r = await db.query(
    `SELECT user_id FROM board_members WHERE board_id = $1
     UNION SELECT id FROM users WHERE status != 'inactive' AND (org_level IS NOT NULL OR role IN ('admin', 'super_admin'))
     UNION SELECT user_id FROM user_businesses WHERE business_id = $2 AND $3::boolean`,
    [board.id, board.business_id || 0, board.privacy !== 'private' && !!board.business_id]
  );
  return r.rows.map((x) => x.user_id);
}

/** The person's "My to-dos" board (created on first use). Returns its id. */
async function ensureMyTodosBoard(q, userId) {
  const found = await q.query(`SELECT id FROM boards WHERE kind = 'my_todos' AND owner_id = $1`, [userId]);
  if (found.rows.length) return found.rows[0].id;
  const created = await q.query(
    `INSERT INTO boards (scope, owner_id, name, kind, icon, color, privacy, item_word, created_by)
     VALUES ('personal', $1, 'My to-dos', 'my_todos', 'person-outline', 'blue', 'private', 'Task', $1)
     ON CONFLICT (owner_id) WHERE kind = 'my_todos' DO NOTHING RETURNING id`,
    [userId]
  );
  const id = created.rows[0]?.id
    || (await q.query(`SELECT id FROM boards WHERE kind = 'my_todos' AND owner_id = $1`, [userId])).rows[0].id;
  await ensureBoardDefaults(q, id, userId);
  return id;
}

/** Every board the actor may see, not archived, with their access (or, with { archived }, the archived ones they run). */
async function boardsFor(actor, { archived = false } = {}) {
  if (!archived) await ensureMyTodosBoard(db, actor.id);
  const rows = (await db.query(
    `SELECT b.*, s.name AS site_name, bz.name AS business_name,
            COALESCE((SELECT json_agg(json_build_object('user_id', bm.user_id, 'role', bm.role))
                      FROM board_members bm WHERE bm.board_id = b.id), '[]') AS member_rows
     FROM boards b
     LEFT JOIN sites s ON s.id = b.site_id
     LEFT JOIN businesses bz ON bz.id = b.business_id
     WHERE ${archived ? 'b.archived_at IS NOT NULL' : 'b.archived_at IS NULL'}
     ORDER BY b.scope, bz.sort_order NULLS FIRST, b.is_default DESC, b.sort_order, b.id`
  )).rows;
  const out = [];
  for (const r of rows) {
    const access = boardAccess(actor, r, r.member_rows);
    if (!access.view || (archived && !access.manage)) continue;
    const { member_rows: _omit, ...board } = r;
    out.push({ ...board, access });
  }
  return out;
}

module.exports = {
  settleDefault,
  backfillDefault,
  applyPropertyDefaults,
  ensureMyTodosBoard,
  addSystemColumn,
  addStatusLabels,
  ensureBoardDefaults,
  defaultBoardFor,
  backfillBoards,
  loadBoard,
  boardMembers,
  boardFor,
  boardAudience,
  boardsFor,
};
