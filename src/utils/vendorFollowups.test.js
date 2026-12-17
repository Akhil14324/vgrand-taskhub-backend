const test = require('node:test');
const assert = require('node:assert');
const {
  cleanSettings, isVendorTask, assessFollowUp, alertOf, buildCentre, DEFAULT_SETTINGS,
} = require('./vendorFollowups');

const today = '2026-12-17';
const task = (over = {}) => ({
  id: 1, title: 'Fire safety: coordination with the civil contractor', priority: 2, status: 'todo', is_done: false,
  due_date: '2026-12-24', workflow: { vendor: 'SafeFire', contact_name: 'Ravi', contact_phone: '+91 98480 12345' },
  dependents: [], ...over,
});

test('a task is a vendor task when it names a vendor, contractor or contact', () => {
  assert.equal(isVendorTask(task()), true);
  assert.equal(isVendorTask({ workflow: { vendor_id: 3 } }), true);
  assert.equal(isVendorTask({ workflow: { next_action: 'x' } }), false);
  assert.equal(isVendorTask({ workflow: null }), false);
});

test('settings fall back to the defaults and keep the hours in order', () => {
  assert.deepStrictEqual(cleanSettings(null), DEFAULT_SETTINGS);
  const s = cleanSettings({ response_days: 5, from_hour: 14, to_hour: 10, kinds: { needs_contact: false } });
  assert.equal(s.response_days, 5);
  assert.equal(s.to_hour, 15);
  assert.equal(s.kinds.needs_contact, false);
  assert.equal(s.kinds.follow_up_due, true);
});

test('not contacted and due within a week: contact today, with whom and why', () => {
  const a = assessFollowUp(task(), { today });
  assert.equal(a.category, 'today');
  assert.equal(a.reasons[0].kind, 'needs_contact');
  assert.match(a.why, /SafeFire has not been contacted yet, and the task is due in 7 days/);
  assert.equal(a.whom.label, 'Ravi at SafeFire');
  assert.equal(a.whom.whatsapp, '+91 98480 12345');
});

test('a pending vendor task that civil works waits for is urgent, names the blocked work, and contact does not unlock it', () => {
  const t = task({
    workflow: { vendor: 'SafeFire', contact_status: 'contacted' },
    dependents: [{ id: 9, title: 'Civil: service openings for the other vendors', priority: 1, assignee_name: 'Suresh', other_open: 0 }],
  });
  const a = assessFollowUp(t, { today });
  assert.equal(a.category, 'contact_now');
  assert.equal(a.reasons[0].kind, 'vendor_blocking');
  assert.equal(a.affected[0].owner, 'Suresh');
  assert.match(a.after, /can start \("Civil: service openings for the other vendors" for Suresh\)/);
  assert.match(a.after, /Contacting the vendor alone does not start them/);
  const alert = alertOf(t, a);
  assert.match(alert.title, /^Contact now: SafeFire/);
  assert.match(alert.body, /Affects: Civil: service openings for the other vendors \(Suresh\)/);
});

test('a missed commitment comes first even when the vendor has confirmed', () => {
  const a = assessFollowUp(task({ workflow: { vendor: 'SafeFire', contact_status: 'confirmed', committed_date: '2026-12-15' } }), { today });
  assert.equal(a.category, 'contact_now');
  assert.equal(a.missed_by, 2);
  assert.equal(a.next_action, 'Ask SafeFire for a firm new date');
});

test('follow-ups: yesterday, awaiting an answer, chased after the silent days, scheduled', () => {
  const late = assessFollowUp(task({ workflow: { vendor: 'V', contact_status: 'contacted', follow_up: '2026-12-16', last_contact: '2026-12-10' } }), { today });
  assert.equal(late.category, 'yesterday');
  const waiting = assessFollowUp(task({ due_date: '2027-02-01', workflow: { vendor: 'V', contact_status: 'awaiting_response', last_contact: '2026-12-16' } }), { today });
  assert.equal(waiting.category, 'awaiting');
  const silent = assessFollowUp(task({ due_date: '2027-02-01', workflow: { vendor: 'V', contact_status: 'awaiting_response', last_contact: '2026-12-14' } }), { today });
  assert.equal(silent.category, 'today');
  assert.equal(silent.reasons[0].kind, 'response_pending');
  const later = assessFollowUp(task({ due_date: '2027-02-01', workflow: { vendor: 'V', contact_status: 'contacted', follow_up: '2026-12-20' } }), { today });
  assert.equal(later.category, 'scheduled');
});

test('pending drawings and unfinished coordination are flagged before the due date; a switched-off kind is not', () => {
  const t = task({ due_date: '2026-12-19', workflow: { vendor: 'V', contact_status: 'contacted', pending: [{ text: 'Sprinkler layout', kind: 'drawing', done: false }], partners: [{ name: 'ABC Builders', done: false }] } });
  const a = assessFollowUp(t, { today });
  assert.deepStrictEqual(a.reasons.map((r) => r.kind), ['document_pending', 'coordination_incomplete']);
  const off = assessFollowUp(t, { today, settings: { kinds: { document_pending: false, coordination_incomplete: false } } });
  assert.equal(off.reasons.length, 0);
});

test('the Centre ranks, groups and picks the next action; finished and settled work is quiet', () => {
  const c = buildCentre([
    task({ id: 1, due_date: '2027-03-01', priority: 4, workflow: { vendor: 'Quiet', contact_status: 'resolved' } }),
    task({ id: 2 }),
    task({ id: 3, workflow: { vendor: 'Late', contact_status: 'contacted', committed_date: '2026-12-10', meeting_date: '2026-12-18', meeting_time: '10:00' } }),
    task({ id: 4, is_done: true }),
    task({ id: 5, status: 'in_review', due_date: '2027-03-01', workflow: { vendor: 'Done', contact_status: 'confirmed' } }),
  ], { today });
  assert.deepStrictEqual(c.order.slice(0, 2), [3, 2]);
  assert.deepStrictEqual(c.sections.contact_now, [3]);
  assert.deepStrictEqual(c.panels.missed, [3]);
  assert.deepStrictEqual(c.panels.meetings, [3]);
  assert.deepStrictEqual(c.panels.approvals, [5]);
  assert.equal(c.next.id, 3);
  assert.equal(c.counts.settled, 2);
  assert.ok(!c.order.includes(4));
});

test('vendor profiles: a name, a known kind, real phone and email; PATCH changes only what is sent', () => {
  const { cleanVendor, whatsappDigits } = require('./vendorFollowups');
  assert.equal(cleanVendor({ name: '  ' }).error, 'Give the vendor a name');
  assert.equal(cleanVendor({ name: 'X', kind: 'friend' }).error, 'Pick vendor, contractor or consultant');
  assert.match(cleanVendor({ name: 'X', phone: 'call me' }).error, /phone number/);
  assert.match(cleanVendor({ name: 'X', email: 'nope' }).error, /email/);
  const ok = cleanVendor({ name: ' SafeFire  Pvt Ltd ', kind: 'vendor', phone: '+91 98480 12345', email: 'ravi@safefire.in' }).value;
  assert.equal(ok.name, 'SafeFire Pvt Ltd');
  assert.equal(ok.whatsapp, null);
  assert.deepStrictEqual(cleanVendor({ whatsapp: '98480 12345' }, { partial: true }).value, { whatsapp: '98480 12345' });
  assert.equal(whatsappDigits('98480 12345'), '919848012345');
  assert.equal(whatsappDigits('+44 20 7946 0958'), '442079460958');
});

test('a vendor contacted today with a follow-up booked is not "contact now" for blocking work', () => {

  const today = '2026-12-17';
  const base = {
    id: 1, title: 'Fire safety execution', priority: 4, due_date: '2026-12-30',
    workflow: { vendor: 'SafeFire', contact_status: 'awaiting_response' },
    dependents: [{ id: 2, title: 'Civil: service openings', priority: 1, due_date: '2027-02-26', is_done: false, other_open: 0 }],
  };
  const before = assessFollowUp({ ...base, workflow: { ...base.workflow, last_contact: '2026-12-10' } }, { today });
  assert.equal(before.category, 'contact_now');
  const after = assessFollowUp({ ...base, workflow: { ...base.workflow, last_contact: today, follow_up: '2026-12-19' } }, { today });
  assert.notEqual(after.category, 'contact_now');
  assert.equal(after.affected.length, 1); // the work it holds up is still shown
});
