const test = require('node:test');
const assert = require('node:assert');
const { evidenceProblem, cleanIds, mayAttach, attachEvidence } = require('./reviewEvidence');
const { buildThread } = require('./reviewComments');
const { reviewEvent } = require('../utils/reviewMessages');

const file = (o = {}) => ({ mimetype: 'image/png', originalname: 'shot.png', size: 2048, ...o });

test('rework evidence is photos and PDFs only, named as what they are, not empty and at most 10 MB', () => {
  for (const ok of [file(), file({ mimetype: 'image/jpeg', originalname: 'a.JPG' }), file({ mimetype: 'image/jpeg', originalname: 'a.jpeg' }),
    file({ mimetype: 'image/webp', originalname: 'a.webp' }), file({ mimetype: 'application/pdf', originalname: 'Report.pdf' }),
    file({ originalname: '' }), file({ originalname: 'blob' })]) {
    assert.strictEqual(evidenceProblem(ok), null, ok.originalname);
  }
  assert.match(evidenceProblem(file({ mimetype: 'image/gif', originalname: 'a.gif' })), /JPG, PNG, WebP/);
  assert.match(evidenceProblem(file({ mimetype: 'text/html', originalname: 'a.html' })), /JPG, PNG, WebP/);
  assert.match(evidenceProblem(file({ mimetype: 'image/svg+xml', originalname: 'a.svg' })), /JPG, PNG, WebP/);
  assert.match(evidenceProblem(file({ mimetype: 'application/pdf', originalname: 'evil.exe' })), /does not match/);
  assert.match(evidenceProblem(file({ mimetype: 'image/png', originalname: 'a.pdf' })), /does not match/);
  assert.strictEqual(evidenceProblem(file({ size: 0 })), 'That file is empty');
  assert.strictEqual(evidenceProblem(file({ size: 10 * 1024 * 1024 + 1 })), 'Files can be up to 10 MB');
  assert.strictEqual(evidenceProblem(null), 'Choose a file');
});

test('decision file ids: whole positive numbers, each once, anything else ignored', () => {
  assert.deepStrictEqual(cleanIds([3, '4', 3, 0, -1, 'x', null, 2.5]), [3, 4, 2]);
  assert.deepStrictEqual(cleanIds('3'), []);
  assert.deepStrictEqual(cleanIds(undefined), []);
});

test('only whoever may decide a waiting round attaches evidence to it', () => {
  const review = { status: 'pending', submitted_by: 2, reviewer_id: 5 };
  assert.ok(mayAttach(review, 5, false));
  assert.ok(mayAttach(review, 9, true));
  assert.ok(!mayAttach(review, 9, false));
  assert.ok(!mayAttach(review, 2, true), 'never on one\'s own work');
  assert.ok(!mayAttach({ ...review, status: 'changes_requested' }, 5, false));
  assert.ok(!mayAttach(null, 5, true));
});

test('each round keeps its own feedback and files in the conversation', () => {
  const base = { submitted_by: 2, submitter_name: 'Asha', reviewer_id: 5, reviewer_name: 'Ravi', status: 'changes_requested', decision_kind: 'rework' };
  const rounds = [
    { ...base, id: 1, round: 1, submitted_at: '2026-12-01T03:00:00Z', decided_at: '2026-12-01T05:00:00Z', decision_note: 'Logo is wrong', decision_files: [{ id: 10 }, { id: 11 }] },
    { ...base, id: 2, round: 2, submitted_at: '2026-12-02T03:00:00Z', decided_at: '2026-12-02T05:00:00Z', decision_note: 'Still blurry', decision_files: [{ id: 12 }] },
    { ...base, id: 3, round: 3, submitted_at: '2026-12-03T03:00:00Z', decided_at: '2026-12-03T05:00:00Z', decision_note: 'Missing page' },
  ];
  const decided = buildThread(rounds, []).filter((i) => i.role === 'reviewer');
  assert.deepStrictEqual(decided.map((i) => [i.round, i.body, i.files.map((f) => f.id)]), [
    [1, 'Logo is wrong', [10, 11]], [2, 'Still blurry', [12]], [3, 'Missing page', []],
  ]);
});

test('the rework notice says how many files came with it', () => {
  const info = { todoId: 4, reviewId: 7, task: 'Brochure', by: 'Ravi', role: 'Reviewer', comment: 'Fix the logo' };
  assert.strictEqual(reviewEvent('rework', info).body, 'Rework Required: Ravi asked for changes to Brochure. “Fix the logo”');
  assert.strictEqual(reviewEvent('rework', { ...info, files: 1 }).body, 'Rework Required: Ravi asked for changes to Brochure. “Fix the logo” 1 file attached.');
  assert.strictEqual(reviewEvent('push', { ...info, files: 3, day: '2026-12-16' }).body, 'Task Pushed to Tomorrow: Ravi moved Brochure to 16 Dec 2026. “Fix the logo” 3 files attached.');
  assert.strictEqual(reviewEvent('rework', { ...info, files: 2 }).data.review.files, 2);
});

test('work evidence and correction evidence stay apart, per round', () => {
  const rounds = [{ id: 1, attachment_ids: [21, 20] }, { id: 2, attachment_ids: [] }, { id: 3 }];
  const rows = [{ id: 20 }, { id: 21 }, { id: 30, review_id: 1 }, { id: 31, review_id: 2 }, { id: 32, review_id: 2 }];
  const out = attachEvidence(rounds, rows);
  assert.deepStrictEqual(out.map((r) => [r.submitted_files.map((f) => f.id), r.decision_files.map((f) => f.id)]), [
    [[21, 20], [30]], [[], [31, 32]], [[], []],
  ]);
  // A file sent with the work that is no longer there (or still a draft) is simply left out.
  assert.deepStrictEqual(attachEvidence([{ id: 4, attachment_ids: [99] }], []).map((r) => r.submitted_files), [[]]);
});

test('the submission shows its files in the conversation, with or without a note', () => {
  const base = { submitted_by: 2, submitter_name: 'Asha', reviewer_id: 5, reviewer_name: 'Ravi', status: 'pending' };
  const thread = buildThread([
    { ...base, id: 1, round: 1, submitted_at: '2026-12-01T03:00:00Z', submit_note: 'Done', submitted_files: [{ id: 20 }] },
    { ...base, id: 2, round: 2, submitted_at: '2026-12-02T03:00:00Z', submitted_files: [{ id: 22 }, { id: 23 }] },
    { ...base, id: 3, round: 3, submitted_at: '2026-12-03T03:00:00Z' },
  ], []);
  assert.deepStrictEqual(thread.map((i) => [i.kind, i.role, i.body, i.files.map((f) => f.id)]), [
    ['submitted', 'employee', 'Done', [20]], ['submitted', 'employee', '', [22, 23]],
  ]);
});
