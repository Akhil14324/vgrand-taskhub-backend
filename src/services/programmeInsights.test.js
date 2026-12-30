const test = require('node:test');
const assert = require('node:assert');
const { stateOf, impactOf, progressOf, downstreamCounts, suggestLinks } = require('./programmeInsights');

const today = '2027-03-10';
const step = (x = {}) => ({ status: 'open', feeds_opening: true, total_float: 20, late_start: '2027-05-01', late_finish: '2027-05-10', snet: null, ...x });

test('status: done, blocked, ready, in progress', () => {
  assert.equal(stateOf(step({ status: 'done', total_float: -3 }), { today, blocked: false }).state, 'done');
  assert.equal(stateOf(step(), { today, blocked: true }).state, 'blocked');
  assert.equal(stateOf(step(), { today, blocked: false }).state, 'ready');
  assert.equal(stateOf(step({ snet: '2027-04-01' }), { today, blocked: false }).state, 'blocked');
  assert.equal(stateOf(step({ status: 'in_progress' }), { today, blocked: false }).state, 'progress');
});

test('status: overdue or threatening the opening is red even when blocked', () => {
  assert.equal(stateOf(step({ late_start: '2027-03-09' }), { today, blocked: true }).state, 'risk');
  assert.equal(stateOf(step({ total_float: -1 }), { today, blocked: false }).state, 'risk');
  assert.equal(stateOf(step(), { today, blocked: false, plannedFinish: '2027-03-01' }).state, 'risk');
  assert.equal(stateOf(step({ status: 'in_progress', late_start: '2027-01-01' }), { today, blocked: false }).state, 'progress');
});

test('impact words', () => {
  assert.equal(impactOf(step({ total_float: -2 })), 'Puts the opening 2 working days late');
  assert.match(impactOf(step({ total_float: 0 })), /No slack/);
  assert.equal(impactOf(step({ total_float: 1, is_critical: true })), 'Critical path: 1 working day of slack before the opening moves');
  assert.equal(impactOf(step({ feeds_opening: false })), 'Does not affect the opening date');
});

test('progress: planned from the baseline, actual from done and reported work', () => {
  const rows = [
    { kind: 'work', duration_days: 10, status: 'done', planned_start: '2027-01-01', planned_finish: '2027-01-15' },
    { kind: 'work', duration_days: 10, status: 'in_progress', percent_complete: 50, planned_start: '2027-02-01', planned_finish: '2027-02-15' },
    { kind: 'work', duration_days: 20, status: 'open', planned_start: '2027-06-01', planned_finish: '2027-06-30' },
    { kind: 'milestone', duration_days: 0, status: 'open' },
  ];
  assert.deepEqual(progressOf(rows, today), { actual: 37.5, planned: 50 });
  assert.equal(progressOf([{ kind: 'work', duration_days: 1, status: 'open' }], today).planned, null);
});

test('downstream counts each later step once and leaves out done ones', () => {
  const rows = [1, 2, 3, 4].map((id) => ({ id, status: id === 4 ? 'done' : 'open' }));
  const c = downstreamCounts(rows, [{ pred: 1, succ: 2 }, { pred: 1, succ: 3 }, { pred: 2, succ: 3 }, { pred: 3, succ: 4 }]);
  assert.equal(c.get(1), 2);
  assert.equal(c.get(3), 0);
});

const node = (id, key, name, x = {}) => ({ id, key, name, area: 'Dialysis', floor: null, kind: 'work', status: 'open', ...x });

test('suggestions: a floor step need not wait for the whole building, and quotes never wait', () => {
  const rows = [
    node(1, 'READY.F3', '3rd floor: hand over', { floor: 'F3', kind: 'gate' }),
    node(2, 'MS.BUILDING', 'Building complete', { kind: 'milestone' }),
    node(3, 'H349', 'Dialysis: installation, testing and calibration', { floor: 'F3' }),
    node(4, 'H353', 'Dialysis chairs: installation quotes', { floor: 'F3' }),
    node(5, 'D1', 'Dialysis: drawing approval'),
    node(6, 'MS.POWER', 'HT power energised', { kind: 'milestone' }),
  ];
  const links = [{ pred: 1, succ: 2 }, { pred: 2, succ: 3 }, { pred: 5, succ: 3 }];
  const out = suggestLinks(rows, links);
  assert.deepEqual(out.map((s) => [s.rule, s.pred_id, s.succ_id, s.drop_pred_id]), [['floor_not_building', 1, 3, 2], ['power', 6, 3, null]]);
});

test('suggestions never make a loop', () => {
  const rows = [node(1, 'MS.POWER', 'HT power energised', { kind: 'milestone' }), node(2, 'X', 'Pump commissioning')];
  assert.deepEqual(suggestLinks(rows, [{ pred: 2, succ: 1 }]), []);
});
