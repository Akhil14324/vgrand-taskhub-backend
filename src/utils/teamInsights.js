/** Team monitor insights. Pure: turns plain rows into what a manager should act on. */

/** Share of reported items that got done, 0..100, or null with nothing to judge. */
const keptRate = (done, total) => (total ? Math.round((done / total) * 100) : null);

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The few things worth a manager's time, most pressing first. Each: { kind, person_id, todo_id?, title, detail }.
 * A person appears once per kind.
 */
function needsYou({ people, missed = [], quiet = [], stuck = [], carried = [], notPicked = [] }, limit = 12) {
  const name = new Map(people.map((p) => [p.id, p.name]));
  const out = [];
  for (const m of missed) out.push({ rank: 1, kind: 'missed', person_id: m.person_id, title: name.get(m.person_id), detail: `Missed ${plural(m.count, 'report')} in the last 7 days` });
  for (const s of stuck) {
    out.push({ rank: s.days >= 2 ? 2 : 4, kind: 'stuck', person_id: s.person_id, todo_id: s.id, title: s.title,
      detail: `${name.get(s.person_id)} has been stuck for ${plural(s.days, 'day')}${s.waiting_on ? `, waiting on ${s.waiting_on}` : s.why ? `: ${s.why}` : ''}` });
  }
  for (const c of carried.filter((x) => x.days >= 2)) {
    out.push({ rank: 3, kind: 'carried', person_id: c.person_id, todo_id: c.todo_id, title: c.text,
      detail: `${name.get(c.person_id)}: carried ${plural(c.days, 'day')}${c.reason ? `. Last reason: ${c.reason}` : ''}` });
  }
  const perPerson = new Map();
  for (const q of quiet) perPerson.set(q.person_id, [...(perPerson.get(q.person_id) || []), q]);
  for (const [id, list] of perPerson) {
    out.push({ rank: 5, kind: 'quiet', person_id: id, todo_id: list.length === 1 ? list[0].id : undefined, title: name.get(id),
      detail: `No action on ${plural(list.length, 'task')}: ${list.slice(0, 2).map((t) => t.title).join(', ')}${list.length > 2 ? '…' : ''}` });
  }
  for (const n of notPicked) out.push({ rank: 6, kind: 'not_picked', person_id: n.person_id, title: name.get(n.person_id), detail: `${plural(n.count, 'task')} for today not picked up yet` });
  return out.filter((x) => x.title && name.has(x.person_id))
    .sort((a, b) => a.rank - b.rank).slice(0, limit).map(({ rank, ...x }) => x);
}

module.exports = { keptRate, needsYou };
