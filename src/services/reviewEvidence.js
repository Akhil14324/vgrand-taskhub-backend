const path = require('path');
const db = require('../db');

// Evidence on a review decision: photos, screenshots and PDFs the reviewer attaches when asking for rework (or
// pushing a task to tomorrow). Each file is an ordinary todo_attachments row of the task (the same storage as every
// other task file) carrying `review_id`, the round it explains. It is a draft (seen by nobody) until the decision is
// sent; the decision lists it on the round (task_reviews.decision_attachment_ids) and makes it visible. Migration 102.

/** Rework evidence is photos and PDFs only, up to 10 MB each and 10 per decision. */
const EVIDENCE_TYPES = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/jpg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
};
const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
const EVIDENCE_MAX_FILES = 10;

/**
 * Why this uploaded file (multer's req.file) cannot be rework evidence, or null. Both the type the browser declared
 * and the file name must say photo or PDF; a pasted screenshot without a name is accepted on its type alone.
 */
function evidenceProblem(file) {
  if (!file) return 'Choose a file';
  const mime = String(file.mimetype || '').toLowerCase();
  const allowed = EVIDENCE_TYPES[mime];
  if (!allowed) return 'Attach photos (JPG, PNG, WebP) or PDF files';
  const ext = path.extname(String(file.originalname || '')).toLowerCase();
  if (ext && !allowed.includes(ext)) return 'The file name does not match its type. Attach photos (JPG, PNG, WebP) or PDF files';
  if (!file.size) return 'That file is empty';
  if (file.size > EVIDENCE_MAX_BYTES) return 'Files can be up to 10 MB';
  return null;
}

/** The attachment ids sent with a decision: whole positive numbers, each once, in order. */
function cleanIds(value) {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.map((v) => parseInt(v, 10)).filter((v) => Number.isInteger(v) && v > 0))];
}

/** Who may attach evidence to this round: whoever may decide it (the chosen reviewer or a manager), while it waits. */
function mayAttach(review, userId, isManager) {
  return !!review && review.status === 'pending' && review.submitted_by !== userId && (review.reviewer_id === userId || !!isManager);
}

const FILE_COLUMNS = 'id, todo_id, review_id, user_id, url, filename, mime, size_bytes AS size, created_at';

/**
 * The drafts named by a decision, checked: every id must be a draft of this round uploaded by this person.
 * Returns { ids } or { error }.
 */
async function claimableDrafts(reviewId, userId, ids) {
  if (!ids.length) return { ids };
  if (ids.length > EVIDENCE_MAX_FILES) return { error: `Attach up to ${EVIDENCE_MAX_FILES} files` };
  const found = (await db.query(
    'SELECT id FROM todo_attachments WHERE id = ANY($1::int[]) AND review_id = $2 AND user_id = $3 AND draft = TRUE',
    [ids, reviewId, userId]
  )).rows.length;
  if (found !== ids.length) return { error: 'Some attached files were not found. Remove them and attach them again.' };
  return { ids };
}

/** The decision was sent: its files become visible (draft TRUE -> FALSE), or go back to drafts when it was undone. */
const publish = (ids, visible = true) => (ids.length
  ? db.query('UPDATE todo_attachments SET draft = $2 WHERE id = ANY($1::int[])', [ids, !visible])
  : Promise.resolve());

const idsOf = (value) => (Array.isArray(value) ? value : []).map(Number).filter((v) => v > 0);

/**
 * Every round with its two kinds of files: `submitted_files`, the work evidence the employee sent with it
 * (task_reviews.attachment_ids, in the order chosen), and `decision_files`, the correction evidence the reviewer
 * attached to the decision (todo_attachments.review_id), in the order attached.
 */
async function withEvidence(rounds) {
  const ids = rounds.map((r) => r.id);
  if (!ids.length) return rounds;
  const sent = [...new Set(rounds.flatMap((r) => idsOf(r.attachment_ids)))];
  const rows = (await db.query(
    `SELECT ${FILE_COLUMNS} FROM todo_attachments
     WHERE (review_id = ANY($1::int[]) OR id = ANY($2::int[])) AND draft = FALSE ORDER BY id`, [ids, sent]
  )).rows;
  return attachEvidence(rounds, rows);
}

/** The pure half of withEvidence: share the file rows out to their rounds. */
function attachEvidence(rounds, rows) {
  const byId = new Map(rows.map((f) => [f.id, f]));
  return rounds.map((r) => ({
    ...r,
    submitted_files: idsOf(r.attachment_ids).map((id) => byId.get(id)).filter(Boolean),
    decision_files: rows.filter((f) => f.review_id === r.id),
  }));
}

module.exports = {
  EVIDENCE_TYPES, EVIDENCE_MAX_BYTES, EVIDENCE_MAX_FILES, FILE_COLUMNS,
  evidenceProblem, cleanIds, mayAttach, claimableDrafts, publish, withEvidence, attachEvidence,
};
