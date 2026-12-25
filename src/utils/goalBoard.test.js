const test = require('node:test');
const assert = require('node:assert');
const { stageOf, taskProgress, goalNumbers, stem, scoreTask, suggestGoal } = require('./goalBoard');

test('stageOf reads the stored status without changing it', () => {
  assert.equal(stageOf({ is_done: true, status: 'done' }), 'completed');
  assert.equal(stageOf({ status: 'todo' }), 'todo');
  assert.equal(stageOf({ status: 'in_progress' }), 'progress');
  assert.equal(stageOf({ status: 'blocked' }), 'progress');
  assert.equal(stageOf({ status: 'on_hold' }), 'progress');
  assert.equal(stageOf({ status: 'in_review' }), 'review');
});

test('stageOf: sent back for changes is Rework until it is submitted again', () => {
  const back = { status: 'changes_requested', kind: 'rework' };
  assert.equal(stageOf({ status: 'todo', last_review: back }), 'rework');
  assert.equal(stageOf({ status: 'in_progress', last_review: back }), 'rework');
  assert.equal(stageOf({ status: 'in_review', last_review: back }), 'review');
  assert.equal(stageOf({ is_done: true, status: 'done', last_review: back }), 'completed');
  // Pushed to tomorrow is not rework: the work was fine, it just continues.
  assert.equal(stageOf({ status: 'todo', last_review: { status: 'changes_requested', kind: 'push' } }), 'todo');
  assert.equal(stageOf({ status: 'todo', last_review: { status: 'approved' } }), 'todo');
});

test('taskProgress counts finished steps', () => {
  assert.equal(taskProgress({ is_done: true, steps: 4, steps_done: 1 }), 100);
  assert.equal(taskProgress({ is_done: false, steps: 0, steps_done: 0 }), 0);
  assert.equal(taskProgress({ is_done: false, steps: 4, steps_done: 1 }), 25);
  assert.equal(taskProgress({ is_done: false, steps: 3, steps_done: 2 }), 67);
  assert.equal(taskProgress({ is_done: false, steps: 2, steps_done: 5 }), 100);
});

test('goalNumbers counts tasks', () => {
  const today = '2027-01-10';
  const n = goalNumbers([
    { is_done: true, due_date: '2027-01-01' },
    { is_done: false, due_date: '2027-01-05' },
    { is_done: false, due_date: '2027-01-20' },
    { is_done: false, due_date: null },
  ], today);
  assert.deepEqual(n, { total: 4, completed: 1, pending: 3, overdue: 1, progress: 25 });
  assert.deepEqual(goalNumbers([], today), { total: 0, completed: 0, pending: 0, overdue: 0, progress: 0 });
});

test('stem joins plurals and -ing forms', () => {
  assert.equal(stem('campaigns'), 'campaign');
  assert.equal(stem('testing'), 'test');
  assert.equal(stem('strategies'), 'strategy');
  assert.equal(stem('process'), 'process');
});

const marketing = { id: 1, department_id: 10, title: 'Generate 500 qualified demos', description: 'Pipeline for the sales team', keywords: 'social media, content, seo, leads, campaign' };
const sales = { id: 2, department_id: 11, title: 'Close 45 lakh in new annual recurring revenue', description: '', keywords: 'deal, proposal, follow-up, client outreach' };
const tech = { id: 3, department_id: 12, title: 'Release Task Hub v2.4', description: 'Features, bug fixes, performance', keywords: 'bug, feature, release, deploy' };

test('scoreTask weighs keywords over name words', () => {
  const s = scoreTask({ title: 'Plan the Instagram campaign for March' }, marketing);
  assert.equal(s.score, 3);
  assert.match(s.reasons[0], /campaign/);
  assert.equal(scoreTask({ title: 'Book the meeting room' }, marketing).score, 0);
  assert.ok(scoreTask({ title: 'x', key_result_goal_ids: [1] }, marketing).score >= 10);
});

test('suggestGoal picks a clear winner', () => {
  const s = suggestGoal({ title: 'Fix login bug before the release' }, [marketing, sales, tech]);
  assert.equal(s.goal_id, 3);
  assert.equal(s.confidence, 'high');
  const m = suggestGoal({ title: 'SEO audit of the website', notes: 'More leads' }, [marketing, sales, tech]);
  assert.equal(m.goal_id, 1);
});

test('suggestGoal leaves unclear tasks unassigned', () => {
  const none = suggestGoal({ title: 'Book the meeting room' }, [marketing, sales, tech]);
  assert.equal(none.goal_id, null);
  const tie = suggestGoal({ title: 'Campaign proposal' }, [marketing, sales]);
  assert.equal(tie.goal_id, null);
  assert.match(tie.reason, /about equally/);
  assert.equal(suggestGoal({ title: 'anything' }, []).goal_id, null);
});

test('suggestGoal: being the only goal of the department is not enough', () => {
  assert.equal(suggestGoal({ title: 'Renew the office internet contract' }, [tech]).goal_id, null);
});

test('two-letter keywords count, little words do not', () => {
  const uiGoal = { id: 9, title: 'Polish the app', description: '', keywords: 'ui, qa' };
  assert.equal(suggestGoal({ title: 'UI fixes for the task window' }, [uiGoal]).goal_id, 9);
  assert.equal(scoreTask({ title: 'Go to it as is' }, { id: 8, title: 'x', keywords: 'to, it, as' }).score, 0);
});
