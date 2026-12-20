const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { schedule, makeCalendar, toNum, toStr, wouldCycle, topoOrder } = require('./programmeSchedule');

const A = (id, duration, extra = {}) => ({ id, duration, kind: 'work', status: 'open', feeds_opening: true, ...extra });
const L = (pred, succ, type = 'FS', lag = 0) => ({ pred, succ, type, lag });
// Monday 4 Jan 2027
const base = (acts, links, extra = {}) => schedule({ activities: acts, links, dataDate: '2027-01-04', opening: '2027-02-27', ...extra });

test('calendar: Mon-Sat, holidays, adding and counting working days', () => {
  const cal = makeCalendar();
  const sat = toNum('2027-01-02');
  assert.equal(toStr(cal.add(sat, 1)), '2027-01-04'); // Sunday skipped
  assert.equal(cal.between(toNum('2027-01-04'), toNum('2027-01-09')), 5);
  const hol = makeCalendar([1, 2, 3, 4, 5, 6], ['2027-01-05']);
  assert.equal(toStr(hol.add(toNum('2027-01-04'), 1)), '2027-01-06');
});

test('forward pass: FS chain, duration counts working days', () => {
  const r = base([A('a', 3), A('b', 2, { is_opening: true })], [L('a', 'b')]);
  assert.equal(r.byId.get('a').early_start, '2027-01-04');
  assert.equal(r.byId.get('a').early_finish, '2027-01-06');
  assert.equal(r.byId.get('b').early_start, '2027-01-07');
  assert.equal(r.byId.get('b').early_finish, '2027-01-08');
});

test('FS lag, SS lag and FF lag', () => {
  const r = base([A('a', 5), A('fs', 1), A('ss', 2), A('ff', 4), A('end', 0, { kind: 'milestone', is_opening: true })],
    [L('a', 'fs', 'FS', 2), L('a', 'ss', 'SS', 2), L('a', 'ff', 'FF', 1), L('fs', 'end'), L('ss', 'end'), L('ff', 'end')]);
  assert.equal(r.byId.get('fs').early_start, '2027-01-12'); // a ends Fri 8, +1 day, +2 lag = Tue 12
  assert.equal(r.byId.get('ss').early_start, '2027-01-06'); // a starts Mon 4, +2
  assert.equal(r.byId.get('ff').early_finish, '2027-01-09'); // a ends Fri 8, +1 = Sat 9 (Saturday is a working day)
  assert.equal(r.byId.get('ff').early_start, '2027-01-06'); // 4 days ending Sat 9
});

test('a milestone is on the day its last predecessor finishes; what follows starts the next working day', () => {
  const r = base([A('a', 2), { ...A('m', 0), kind: 'milestone' }, A('b', 1), A('o', 0, { kind: 'milestone', is_opening: true })],
    [L('a', 'm'), L('m', 'b'), L('b', 'o')]);
  assert.equal(r.byId.get('m').early_start, '2027-01-05');
  assert.equal(r.byId.get('b').early_start, '2027-01-06');
});

test('snet holds an activity back', () => {
  const r = base([A('a', 1, { snet: '2027-01-11' }), A('o', 0, { kind: 'milestone', is_opening: true })], [L('a', 'o')]);
  assert.equal(r.byId.get('a').early_start, '2027-01-11');
});

test('done work is fixed; in-progress work has remaining days from the data date', () => {
  const r = base([A('d', 10, { status: 'done', actual_start: '2027-01-04', actual_finish: '2027-01-05' }),
    A('p', 6, { status: 'in_progress', actual_start: '2027-01-02', remaining_days: 2 }),
    A('x', 1), A('o', 0, { kind: 'milestone', is_opening: true })],
  [L('d', 'x'), L('p', 'x'), L('x', 'o')]);
  assert.equal(r.byId.get('d').early_finish, '2027-01-05');
  assert.equal(r.byId.get('p').early_finish, '2027-01-05'); // 2 days left from Mon 4
  assert.equal(r.byId.get('x').early_start, '2027-01-06');
});

test('backward pass: float and critical road from the opening date', () => {
  // long: 10 days, short: 2 days; both feed the opening
  const r = schedule({
    activities: [A('long', 10), A('short', 2), A('o', 0, { kind: 'milestone', is_opening: true })],
    links: [L('long', 'o'), L('short', 'o')], dataDate: '2027-01-04', opening: '2027-01-30',
  });
  assert.equal(r.opening.early, '2027-01-14');
  assert.equal(r.opening.float, 14);
  assert.equal(r.byId.get('long').total_float, 14);
  assert.equal(r.byId.get('short').total_float, 22);
  assert.equal(r.byId.get('long').is_critical, true);
  assert.equal(r.byId.get('short').is_critical, false);
});

test('an activity that does not feed the opening is not constrained by it and is never critical', () => {
  const r = schedule({
    activities: [A('a', 3), A('side', 3, { feeds_opening: false }), A('o', 0, { kind: 'milestone', is_opening: true })],
    links: [L('a', 'o')], dataDate: '2027-01-04', opening: '2027-01-30',
  });
  assert.equal(r.byId.get('side').late_finish, '2027-01-30');
  assert.equal(r.byId.get('side').is_critical, false);
});

test('a condition that is off leaves its activities out of the chain', () => {
  const acts = [A('a', 2), A('c', 40, { condition_on: false }), A('o', 0, { kind: 'milestone', is_opening: true })];
  const links = [L('a', 'o'), L('c', 'o')];
  const off = schedule({ activities: acts, links, dataDate: '2027-01-04', opening: '2027-03-31' });
  assert.equal(off.opening.early, '2027-01-05');
  assert.equal(off.byId.has('c'), false);
  const on = schedule({ activities: acts.map((x) => (x.id === 'c' ? { ...x, condition_on: true } : x)), links, dataDate: '2027-01-04', opening: '2027-03-31' });
  assert.equal(on.opening.early, '2027-02-18');
});

test('cycles are refused', () => {
  assert.equal(schedule({ activities: [A('a', 1), A('b', 1)], links: [L('a', 'b'), L('b', 'a')], dataDate: '2027-01-04', opening: '2027-02-01' }).cycle, true);
  assert.equal(wouldCycle([L('a', 'b'), L('b', 'c')], 'c', 'a'), true);
  assert.equal(wouldCycle([L('a', 'b'), L('b', 'c')], 'a', 'c'), false);
  assert.equal(topoOrder(['a', 'b'], [L('a', 'b'), L('b', 'a')]), null);
});

test('rain allowance and holidays move the opening', () => {
  const acts = [A('a', 6), A('o', 0, { kind: 'milestone', is_opening: true })];
  const links = [L('a', 'o')];
  const plain = schedule({ activities: acts, links, dataDate: '2027-01-04', opening: '2027-02-27' });
  const rain = schedule({ activities: acts, links, dataDate: '2027-01-04', opening: '2027-02-27', rainDays: 10 });
  assert.equal(plain.opening.early, rain.opening.early);
  assert.equal(rain.opening.float, plain.opening.float - 10);
  assert.equal(plain.opening.projected, plain.opening.early);
  const hol = schedule({ activities: acts, links, dataDate: '2027-01-04', opening: '2027-02-27', holidays: ['2027-01-05'] });
  assert.equal(hol.opening.early, '2027-01-11');
});

// ---- the real network ----
const net = (() => { try { return require(path.join(__dirname, '../../data/hospital/hospital_network.json')); } catch { return null; } })();
const fromNet = (mod = {}) => {
  const acts = net.activities.map((a) => ({
    id: a.key, kind: a.kind, duration: mod.duration?.[a.key] ?? a.duration, status: a.status,
    remaining_days: a.status === 'in_progress' ? a.duration : null,
    actual_start: a.status === 'in_progress' ? '2026-12-21' : null, snet: a.snet, feeds_opening: a.feeds_opening,
    condition_on: a.conditional ? !!mod.on : true, is_opening: a.key === 'MS.OPEN',
  }));
  const links = net.activities.flatMap((a) => a.preds.map((p) => ({ pred: p.pred, succ: a.key, type: p.type, lag: p.lag })));
  if (mod.on) links.push({ pred: 'H463', succ: 'MS.LIC', type: 'FS', lag: 0 });
  const feeds = mod.on ? acts.map((a) => (a.id === 'H463' ? { ...a, feeds_opening: true } : a)) : acts;
  return schedule({ activities: feeds, links, dataDate: '2026-12-21', opening: '2027-10-09' });
};

test('the full network reproduces the planner dates: opening 2027-09-23, float 14, 65 critical', { skip: !net }, () => {
  const r = fromNet();
  assert.equal(r.opening.early, '2027-09-23');
  assert.equal(r.opening.float, 14);
  assert.equal([...r.byId.values()].filter((x) => x.is_critical).length, 65);
  let off = 0;
  for (const a of net.activities) {
    const x = r.byId.get(a.key);
    if (!x) continue; // a switched-off condition
    if (x.early_start !== a.early_start || x.early_finish !== a.early_finish || x.total_float !== a.float) off++;
  }
  assert.equal(off, 0);
});

test('blood storage on day 1 moves the opening to 2027-10-11 (1 working day late)', { skip: !net }, () => {
  const r = fromNet({ on: true });
  assert.equal(r.opening.early, '2027-10-11');
  assert.equal(r.opening.float, -1);
});

test('6 working days more on each slab reinforcement from the 1st floor up opens on 2027-10-21', { skip: !net }, () => {
  const d = {};
  for (const k of ['C.L2.RBR', 'C.L3.RBR', 'C.L4.RBR', 'C.L5.RBR', 'C.L6.RBR']) d[k] = net.activities.find((a) => a.key === k).duration + 6;
  const r = fromNet({ duration: d });
  assert.equal(r.opening.early, '2027-10-21');
});
