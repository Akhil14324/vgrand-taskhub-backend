const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { emitToUsers } = require('../utils/notify');
const { loadActor } = require('../utils/org');
const { getTodoFor, audienceIds } = require('../services/todoQueries');
const { deleteAttachment } = require('../services/todoWrites');
const fs = require('fs');
const { uploadOne, storeUpload, MAX_SIZE } = require('../utils/uploads');
const { evidenceProblem } = require('../services/reviewEvidence');

const router = express.Router();

// Reactions are drawn as icons by the app; these are the allowed kinds.
const REACTIONS = ['like', 'love', 'done', 'fire', 'idea', 'thanks'];

async function actorOf(req, res) {
  const actor = await loadActor(req.user.id);
  if (!actor) {
    res.status(401).json({ error: 'User no longer exists' });
    return null;
  }
  return actor;
}

async function visible(req, res, actor, todoId) {
  const todo = await getTodoFor(todoId, actor.id, actor);
  if (!todo) {
    res.status(404).json({ error: 'To-do not found' });
    return null;
  }
  return todo;
}

const announce = async (todoId) => emitToUsers(await audienceIds(todoId), 'todo:changed', { todoId: Number(todoId), action: 'commented' });

const REACTION_SUMMARY = (table, key) => `
  SELECT kind, COUNT(*)::int AS count, BOOL_OR(user_id = $2) AS mine
  FROM ${table} WHERE ${key} = $1 GROUP BY kind ORDER BY MIN(created_at)`;

const ATTACHMENT_COLUMNS = 'id, todo_id, comment_id, user_id, url, filename, mime, size_bytes AS size, quote_id, created_at';

// GET /api/collab/todos/:id — reactions on the to-do and the files attached to it directly (a reviewer's rework
// evidence is shown with its round of review, not here)
router.get('/todos/:id(\\d+)', authenticate, async (req, res, next) => {
  try {
    const actor = await actorOf(req, res);
    if (!actor) return;
    const todo = await visible(req, res, actor, req.params.id);
    if (!todo) return;
    const [reactions, files] = await Promise.all([
      db.query(REACTION_SUMMARY('todo_reactions', 'todo_id'), [todo.id, actor.id]),
      db.query(
        `SELECT ${ATTACHMENT_COLUMNS} FROM todo_attachments WHERE todo_id = $1 AND comment_id IS NULL AND review_id IS NULL AND draft = FALSE ORDER BY id`,
        [todo.id]
      ),
    ]);
    res.json({ reactions: reactions.rows, attachments: files.rows, kinds: REACTIONS });
  } catch (err) {
    next(err);
  }
});

// POST /api/collab/todos/:id/react — { kind } toggles the caller's reaction on the to-do
router.post('/todos/:id(\\d+)/react', authenticate, async (req, res, next) => {
  try {
    const actor = await actorOf(req, res);
    if (!actor) return;
    const todo = await visible(req, res, actor, req.params.id);
    if (!todo) return;
    const kind = String(req.body.kind || '');
    if (!REACTIONS.includes(kind)) return res.status(400).json({ error: 'Unknown reaction' });
    const removed = await db.query('DELETE FROM todo_reactions WHERE todo_id = $1 AND user_id = $2 AND kind = $3', [todo.id, actor.id, kind]);
    if (!removed.rowCount) await db.query('INSERT INTO todo_reactions (todo_id, user_id, kind) VALUES ($1, $2, $3)', [todo.id, actor.id, kind]);
    const reactions = await db.query(REACTION_SUMMARY('todo_reactions', 'todo_id'), [todo.id, actor.id]);
    await announce(todo.id);
    res.json({ reactions: reactions.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/collab/comments/:id/react — { kind } toggles the caller's reaction on a comment
router.post('/comments/:id(\\d+)/react', authenticate, async (req, res, next) => {
  try {
    const actor = await actorOf(req, res);
    if (!actor) return;
    const found = await db.query('SELECT id, todo_id FROM todo_comments WHERE id = $1', [req.params.id]);
    const comment = found.rows[0];
    const todo = comment ? await getTodoFor(comment.todo_id, actor.id, actor) : null;
    if (!comment || !todo) return res.status(404).json({ error: 'Comment not found' });
    const kind = String(req.body.kind || '');
    if (!REACTIONS.includes(kind)) return res.status(400).json({ error: 'Unknown reaction' });
    const removed = await db.query('DELETE FROM todo_comment_reactions WHERE comment_id = $1 AND user_id = $2 AND kind = $3', [comment.id, actor.id, kind]);
    if (!removed.rowCount) await db.query('INSERT INTO todo_comment_reactions (comment_id, user_id, kind) VALUES ($1, $2, $3)', [comment.id, actor.id, kind]);
    const reactions = await db.query(REACTION_SUMMARY('todo_comment_reactions', 'comment_id'), [comment.id, actor.id]);
    await announce(comment.todo_id);
    res.json({ reactions: reactions.rows });
  } catch (err) {
    next(err);
  }
});

/**
 * Quick add attaches files while the task is being made (`?cell=files`): each one also goes into the task's
 * Files cell on every board that shows it, so the board's Files column, the task window and its Files tab all
 * read the same todo_attachments row. A business task: its board. A personal to-do: the My to-dos board of
 * each person on it. A column that belongs to one group only is used when the task sits in that group.
 * Sub-tasks have no Files cell (their rows show Owner / Status / Date only).
 */
async function addToFilesCells(todo, attachmentId, actorId) {
  if (todo.parent_id) return 0;
  const cols = (await db.query(
    `SELECT DISTINCT ON (c.board_id) c.id
     FROM board_columns c
     JOIN boards b ON b.id = c.board_id AND b.archived_at IS NULL
     LEFT JOIN todo_members m ON m.todo_id = $1 AND m.user_id = b.owner_id
     WHERE c.kind = 'files' AND c.archived_at IS NULL
       AND (CASE WHEN $2::int IS NOT NULL THEN b.id = $3::int ELSE b.kind = 'my_todos' AND m.user_id IS NOT NULL END)
       AND (c.group_id IS NULL OR c.group_id = (CASE WHEN $2::int IS NOT NULL THEN $4::int ELSE m.list_id END))
     ORDER BY c.board_id, (c.group_id IS NULL) DESC, c.sort_order, c.id`,
    [todo.id, todo.business_id || null, todo.board_id || null, todo.business_section_id || null]
  )).rows;
  for (const col of cols) {
    // Appended once (a repeat changes nothing), at most 50 files in a cell, like a hand-set value.
    await db.query(
      `INSERT INTO item_values (todo_id, column_id, value, updated_by, updated_at) VALUES ($1, $2, $3::jsonb, $4, NOW())
       ON CONFLICT (todo_id, column_id) DO UPDATE SET
         value = CASE
           WHEN jsonb_typeof(item_values.value) <> 'array' THEN EXCLUDED.value
           WHEN item_values.value @> EXCLUDED.value OR jsonb_array_length(item_values.value) >= 50 THEN item_values.value
           ELSE item_values.value || EXCLUDED.value END,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [todo.id, col.id, JSON.stringify([attachmentId]), actorId]
    );
  }
  return cols.length;
}

// POST /api/collab/todos/:id/attachments?for=task|comment|review[&cell=files] — multipart "file"
// "comment" files stay drafts until the comment that carries them is posted. "review" files are work evidence for
// Submit for review: photos and PDFs only (services/reviewEvidence.js), drafts until POST /api/reviews sends them. `cell=files` (Quick add) also puts the
// file in the task's board Files cell; only someone who may change the task (or made it) can do that.
router.post('/todos/:id(\\d+)/attachments', authenticate, (req, res, next) => {
  uploadOne(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `Files can be up to ${Math.round(MAX_SIZE / 1048576)} MB` });
    return res.status(400).json({ error: err.message || 'Upload failed' });
  });
}, async (req, res, next) => {
  try {
    const actor = await actorOf(req, res);
    if (!actor) return;
    const todo = await visible(req, res, actor, req.params.id);
    if (!todo) return;
    if (!req.file) return res.status(400).json({ error: 'Choose a file' });
    const forReview = req.query.for === 'review';
    const refused = forReview ? evidenceProblem(req.file) : null;
    if (refused) {
      if (req.file.path) fs.promises.unlink(req.file.path).catch(() => {});
      return res.status(400).json({ error: refused });
    }
    const stored = await storeUpload(req, 'todos');
    const draft = req.query.for === 'comment' || forReview;
    const row = await db.query(
      `INSERT INTO todo_attachments (todo_id, user_id, url, filename, mime, size_bytes, draft)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${ATTACHMENT_COLUMNS}`,
      [todo.id, actor.id, stored.url, stored.filename, stored.mime, stored.size, draft]
    );
    // A quote's file (migration 112): tagged with its quote when the quote belongs to this task.
    const quoteId = parseInt(req.query.quote_id, 10);
    if (quoteId) {
      const tagged = await db.query('UPDATE todo_attachments SET quote_id = $1 WHERE id = $2 AND EXISTS (SELECT 1 FROM task_quotes WHERE id = $1 AND todo_id = $3) RETURNING quote_id', [quoteId, row.rows[0].id, todo.id]);
      if (tagged.rows[0]) row.rows[0].quote_id = quoteId;
    }
    const p = todo.permissions || {};
    if (!draft && req.query.cell === 'files' && (todo.created_by === actor.id || p.can_edit || p.can_change_status)) {
      // A board cell that cannot be written must not lose the file: it is on the task already.
      try { await addToFilesCells(todo, row.rows[0].id, actor.id); } catch (e) { console.error('[collab] files cell:', e.message); }
    }
    if (!draft) await announce(todo.id);
    res.status(201).json({ attachment: row.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/collab/attachments/:id — the uploader, the to-do's creator, or whoever may edit it
router.delete('/attachments/:id(\\d+)', authenticate, async (req, res, next) => {
  try {
    const actor = await actorOf(req, res);
    if (!actor) return;
    const out = await deleteAttachment(actor, req.params.id);
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.REACTIONS = REACTIONS;
