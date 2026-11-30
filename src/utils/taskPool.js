// Pure logic of the task pool (see services/taskPool.js for the database side): how many tasks a person can
// still be given, the question put to GPT, the checks on its answer, and the rule-based fallback that is used
// when no OpenAI key is set or GPT fails.

const MAX_LARGE_PER_PERSON = 2; // at most this many 'large' tasks handed to one person in one run
const SIZES = ['small', 'medium', 'large'];

const words = (text) => new Set(
  String(text || '').toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 2 && !STOP.has(w))
);
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'new', 'add', 'fix', 'make', 'build', 'use', 'task']);

/** Open slots left for a person: target minus what they hold and what is already proposed to them. */
function slotsFor(person, openCount, proposedCount = 0) {
  return Math.max(0, (Number(person.target_open) || 7) - (Number(openCount) || 0) - (Number(proposedCount) || 0));
}

/** How well an item's skills/title match a person's skills and recent work: number of shared words. */
function skillScore(item, person) {
  const want = words(`${item.skills} ${item.title}`);
  if (!want.size) return 0;
  const have = words(`${person.skills} ${(person.recent_done || []).join(' ')} ${(person.open_titles || []).join(' ')}`);
  let n = 0;
  for (const w of want) if (have.has(w)) n += 1;
  return n;
}

/** Most urgent first: priority 1..4 (none last), then the nearest date, then the oldest. */
function byUrgency(a, b) {
  const p = (a.priority || 9) - (b.priority || 9);
  if (p) return p;
  const da = a.due_date ? String(a.due_date).slice(0, 10) : '9999';
  const db = b.due_date ? String(b.due_date).slice(0, 10) : '9999';
  if (da !== db) return da < db ? -1 : 1;
  return a.id - b.id;
}

/** Can this person be given this item? (business members only for business work, not one they were refused for) */
function isEligible(item, person, eligible) {
  if ((item.rejected_users || []).includes(person.id)) return false;
  if (item.business_id) return !!eligible.get(item.business_id)?.has(person.id);
  return true;
}

/**
 * Rule-based matching. people: [{ id, skills, open, slots, ... }], items: pool rows, eligible: Map<business_id, Set<user_id>>.
 * Hands the most urgent item to the best skill match, breaking ties by the lightest load. Returns
 * [{ item_id, user_id, reason }].
 */
function matchByRules({ people, items, eligible }) {
  const left = new Map(people.map((p) => [p.id, p.slots]));
  const load = new Map(people.map((p) => [p.id, p.open || 0]));
  const large = new Map();
  const out = [];
  for (const item of [...items].sort(byUrgency)) {
    let best = null;
    for (const p of people) {
      if (!left.get(p.id) || !isEligible(item, p, eligible)) continue;
      if (item.size === 'large' && (large.get(p.id) || 0) >= MAX_LARGE_PER_PERSON) continue;
      const score = skillScore(item, p);
      const rank = [score, -(load.get(p.id)), -p.id];
      if (!best || rank[0] > best.rank[0] || (rank[0] === best.rank[0] && (rank[1] > best.rank[1] || (rank[1] === best.rank[1] && rank[2] > best.rank[2])))) {
        best = { p, rank, score };
      }
    }
    if (!best) continue;
    left.set(best.p.id, left.get(best.p.id) - 1);
    load.set(best.p.id, load.get(best.p.id) + 1);
    if (item.size === 'large') large.set(best.p.id, (large.get(best.p.id) || 0) + 1);
    out.push({
      item_id: item.id,
      user_id: best.p.id,
      reason: best.score > 0
        ? `Matches ${best.p.name.split(' ')[0]}'s skills and has room for it (${load.get(best.p.id) - 1} open).`
        : `${best.p.name.split(' ')[0]} has the lightest load (${load.get(best.p.id) - 1} open).`,
    });
  }
  return out;
}

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

/** The question put to GPT. Returns { system, user }. */
function buildPrompt({ people, items, eligible, today }) {
  const system = 'You are the work allocator for a small software company. A founder keeps a backlog of tasks; interns must always have '
    + 'enough work. You choose which backlog tasks go to which intern. Rules: (1) use only the intern ids and task ids given; '
    + '(2) give each task to at most one intern and never give an intern more tasks than their "slots"; '
    + '(3) only assign a task to an id listed in its "can_go_to"; '
    + '(4) match the task to the intern\'s skills and to the kind of work they finished recently, so they can finish it; '
    + '(5) urgent tasks (priority 1 = critical, earlier dates) go first, and spread large tasks: never more than 2 large tasks per intern; '
    + '(6) it is fine to leave a task unassigned if nobody is a sensible fit or slots run out. '
    + 'Reply as JSON: {"assignments":[{"item_id":number,"user_id":number,"reason":"one plain sentence, under 140 characters, naming the match"}]}.';
  const user = JSON.stringify({
    today,
    interns: people.map((p) => ({
      id: p.id, name: p.name, skills: clip(p.skills, 300), notes: clip(p.notes, 300), open_tasks: p.open, slots: p.slots,
      working_on: (p.open_titles || []).slice(0, 8), finished_recently: (p.recent_done || []).slice(0, 8), finished_last_30_days: p.done_30 || 0,
    })),
    backlog: items.map((i) => ({
      id: i.id, title: clip(i.title, 200), details: clip(i.notes, 400), size: i.size, priority: i.priority, skills: clip(i.skills, 200),
      due: i.due_date ? String(i.due_date).slice(0, 10) : (i.due_in_days != null ? `${i.due_in_days} days after it is assigned` : null),
      can_go_to: people.filter((p) => isEligible(i, p, eligible)).map((p) => p.id),
    })),
  });
  return { system, user };
}

/**
 * Keep only what is safe from GPT's answer: known ids, eligible people, each item once, slots and the large-task cap
 * respected. Returns [{ item_id, user_id, reason }] in the order GPT gave them.
 */
function cleanAssignments(raw, { people, items, eligible }) {
  const list = Array.isArray(raw?.assignments) ? raw.assignments : [];
  const byPerson = new Map(people.map((p) => [p.id, p]));
  const byItem = new Map(items.map((i) => [i.id, i]));
  const left = new Map(people.map((p) => [p.id, p.slots]));
  const large = new Map();
  const used = new Set();
  const out = [];
  for (const a of list) {
    const item = byItem.get(Number(a?.item_id));
    const person = byPerson.get(Number(a?.user_id));
    if (!item || !person || used.has(item.id)) continue;
    if (!left.get(person.id) || !isEligible(item, person, eligible)) continue;
    if (item.size === 'large' && (large.get(person.id) || 0) >= MAX_LARGE_PER_PERSON) continue;
    used.add(item.id);
    left.set(person.id, left.get(person.id) - 1);
    if (item.size === 'large') large.set(person.id, (large.get(person.id) || 0) + 1);
    out.push({ item_id: item.id, user_id: person.id, reason: clip(a.reason, 200) || 'Chosen by the AI as the best fit.' });
  }
  return out;
}

/** Due date for a pool or scheduled task: a fixed date wins; else `days` after `today`; else none. */
function dueFor({ due_date: fixed, due_in_days: days }, today) {
  if (fixed) return String(fixed).slice(0, 10);
  if (days === null || days === undefined) return null;
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(days));
  return d.toISOString().slice(0, 10);
}

module.exports = { MAX_LARGE_PER_PERSON, SIZES, slotsFor, skillScore, byUrgency, isEligible, matchByRules, buildPrompt, cleanAssignments, dueFor };
