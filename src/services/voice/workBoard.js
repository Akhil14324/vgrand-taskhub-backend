'use strict';
/**
 * Pure rules behind the voice assistant's department, floor and trade answers (no database, no AI). The data is the
 * Road to opening board (services/programme.js `board`), so what is spoken matches what Departments, the Timeline and
 * Floors show: blocked work is never offered as something to do now.
 * Questions may be in English, Telugu or a mix of the two.
 */

// Floors as people say them. Codes are the programme's: CEL, GF, F1..F4, ROOF.
const ORDINALS = [
  [1, 'first|1st|one|మొదటి|ఒకటో|ఒకటవ|modati|okato'],
  [2, 'second|2nd|two|రెండో|రెండవ|rendo|rendava'],
  [3, 'third|3rd|three|మూడో|మూడవ|moodo|mudo|moodava'],
  [4, 'fourth|4th|four|నాలుగో|నాలుగవ|naalugo|nalugo'],
];
const FLOOR_WORD = '(?:floor|ఫ్లోర్|ఫ్లోర|అంతస్తు|అంతస్తులో|antastu|anthasthu)';
const FLOORS = [
  ['CEL', /\b(cellar|basement)\b|సెల్లార్|బేస్‌?మెంట్/i],
  ['GF', /\bground\b|గ్రౌండ్|కింది అంతస్తు/i],
  ['ROOF', /\b(roof|terrace)\b|టెర్రస్|రూఫ్/i],
  ...ORDINALS.map(([n, words]) => [`F${n}`, new RegExp(`(?:${words})\\s*-?\\s*${FLOOR_WORD}|${n}\\s*(?:వ|వ\\s)?\\s*${FLOOR_WORD}|${FLOOR_WORD}\\s*${n}\\b`, 'i')]),
];

// Trades: what people call them, and the words that mark a step as that trade.
const TRADES = [
  { key: 'electrical', label: 'Electrical', said: /electric|current\b|wiring|power supply|ఎలక్ట్రి|కరెంట్|విద్యుత్/i, step: /electric|\bpower\b|cabl|wiring|earthing|\bDG\b|transformer|\bUPS\b|\bHT\b|\bLT\b|lighting|switch ?board|\bpanels?\b|conduit/i },
  { key: 'fire', label: 'Fire safety', said: /\bfire\b|ఫైర్|అగ్ని/i, step: /\bfire\b|sprinkler|hydrant|smoke|extinguisher/i },
  { key: 'plumbing', label: 'Plumbing', said: /plumb|drainage|sanitary|ప్లంబింగ్|ప్లంబర్/i, step: /plumb|drain|sanitary|sewage|\bSTP\b|\bETP\b|water (supply|line|tank|pipe|treatment|softener)|sump/i },
  { key: 'hvac', label: 'HVAC', said: /\bhvac\b|air ?condition|\ba\.?c\.? (work|plan|system)|ఏసీ|ఎయిర్ కండిషన్/i, step: /\bHVAC\b|\bAC\b|air ?condition|\bAHU\b|chiller|duct|ventilation|exhaust/ },
  { key: 'medical_gas', label: 'Medical gas', said: /medical gas|oxygen|మెడికల్ గ్యాస్|ఆక్సిజన్/i, step: /medical gas|oxygen|manifold|\bMGPS\b|gas (outlet|drop|pipe)/i },
  { key: 'lifts', label: 'Lifts', said: /\blifts?\b|elevator|లిఫ్ట్/i, step: /\blifts?\b|elevator/i },
  { key: 'equipment', label: 'Medical equipment', said: /medical equipment|equipment|ఎక్విప్‌?మెంట్|పరికరాలు/i, step: /equipment|\bCT\b|\bMRI\b|x-?ray|ventilator|monitor|c-arm|cath ?lab|autoclave|analy[sz]er/i },
  { key: 'civil', label: 'Civil structure', said: /\b(civil|structur|slab)|స్లాబ్|సివిల్/i, step: /slab|column|brick|block ?work|plaster|footing|raft|foundation|shutter|concrete/i },
];

// Department names said loosely: any distinctive word of the name, in either language.
const DEPT_ALIASES = [
  [/construction|\bmep\b/i, /construction|\bmep\b|కన్‌?స్ట్రక్షన్|నిర్మాణ/i],
  [/purchase|vendor/i, /purchas|procurement|\bvendors?\b|పర్చేజ్|కొనుగోలు|వెండర్/i],
  [/approval|licen/i, /approval|licen[cs]|అప్రూవల్|అనుమతు|లైసెన్స్/i],
  [/finance|loan/i, /financ|\bloan\b|ఫైనాన్స్|లోన్/i],
  [/setup|handover/i, /set ?up|hand ?over|సెటప్|హ్యాండోవర్/i],
  [/\bhr\b|doctor/i, /\bhr\b|human resource|doctors?\b|డాక్టర్|హెచ్‌?ఆర్/i],
];

const WORK = /pending|next|left|remaining|to ?do\b|tasks?\b|works?\b|status|progress|priorit|block|stuck|start|ready|first|\bwhen\b|\bwho\b|delay|late|complete|finish|పెండింగ్|పని|పనులు|తర్వాత|ఏం చేయాలి|స్థితి|ఎప్పుడు|ఎవరు|ఆలస్యం|మొదలు|pani|panulu|em cheyali|eppudu|evaru/i;
const OWN = /\b(my|mine|i|me)\b|నా\s|నాకు|నేను|\bnaa\b|\bnaaku\b/i;
const WE = /\bwe\b|\bour\b|\bus\b|మనం|మన\s|మా\s|\bmanam\b|hospital|హాస్పిటల్|all departments|every department|road to opening|construction site|project/i;
const OTHER_THINGS = /follow[- ]?ups?|my to-?dos?|notification|review|meeting|reminder|document|drawing register/i;
const CHANGE = /\b(add|create|assign|move|postpone|reschedule|remind|mark)\b|జోడించు|మార్చు/i;
const WHEN = /\bwhen (can|will|do|should|is|are)\b|\bwhy\b.*\b(block|not start|waiting)|what (is|are) (needed|required)|before (we|i) (can )?start|ఎప్పుడు|eppudu|ఎందుకు ఆగింది/i;

const floorIn = (text) => (FLOORS.find(([, re]) => re.test(text)) || [null])[0];
const tradeIn = (text) => TRADES.find((t) => t.said.test(text)) || null;

/** The programme departments named in these words. `departments` = [{ id, name }]. */
function departmentsIn(departments, text) {
  return departments.filter((d) => DEPT_ALIASES.some(([name, said]) => name.test(d.name) && said.test(text)) || text.toLowerCase().includes(d.name.toLowerCase()));
}

/**
 * Is this a question about department work, and about which part of it? null = leave it to the rest of the assistant
 * (the person's own to-dos, a change, something else). `others` = names of other companies: a question naming one is
 * not about the hospital.
 */
function parseQuestion(text, { departments = [], others = [] } = {}) {
  const t = String(text || '').trim();
  if (!t || CHANGE.test(t) || OTHER_THINGS.test(t)) return null;
  const low = t.toLowerCase();
  if (others.some((n) => n && low.includes(String(n).toLowerCase()))) return null;
  const floor = floorIn(t);
  const trade = tradeIn(t);
  const named = departmentsIn(departments, t);
  if (!WORK.test(t)) return null;
  const specific = WHEN.test(t) && !OWN.test(t);
  if (!floor && !trade && !named.length && !specific && !(WE.test(t) && !OWN.test(t))) return null;
  return {
    departmentIds: named.map((d) => d.id), floor, trade: trade ? trade.key : null,
    task: specific ? t : null,
  };
}

const FAR = 100000;
const slackOf = (a) => (a.feeds_opening && a.total_float != null ? a.total_float : FAR);
const date = (d) => d || '9999-12-31';
/** The same order as the department pages: least slack before the opening, critical path, latest safe start, what it holds up. */
const byUrgency = (a, b) => slackOf(a) - slackOf(b) || Number(!!b.is_critical) - Number(!!a.is_critical)
  || date(a.late_start).localeCompare(date(b.late_start)) || (b.holds_up || 0) - (a.holds_up || 0) || a.id - b.id;

const stepText = (a) => `${a.name} ${a.area || ''} ${a.category || ''}`;

/** The steps a question is about. */
function inScope(activities, q = {}) {
  const trade = q.trade ? TRADES.find((t) => t.key === q.trade) : null;
  return activities.filter((a) => !a.switched_off && !(a.kind === 'milestone' && !a.todo_id)
    && (!q.departmentIds?.length || q.departmentIds.includes(a.department_id))
    && (!q.floor || a.floor === q.floor)
    && (!trade || trade.step.test(stepText(a))));
}

const TRANSLIT = [['డయాలసిస్', 'dialysis'], ['వాటర్', 'water'], ['ప్లాంట్', 'plant'], ['లిఫ్ట్', 'lift'], ['ఇన్‌స్టాల', 'install'], ['ఇన్స్టాల', 'install'], ['స్లాబ్', 'slab'], ['ఫైర్', 'fire'], ['ఆక్సిజన్', 'oxygen'], ['జనరేటర్', 'generator']];
const SKIP = new Set('when can will should we the a an of to do is are start started starting begin what why for on in at and or it this that be our need needed required before work task floor first second third fourth ground cellar blocked waiting not who'.split(' '));

/** The one step a "when can we start ..." question means, or null when the words do not single one out. */
function findStep(activities, words) {
  let text = String(words || '');
  for (const [from, to] of TRANSLIT) if (text.includes(from)) text += ` ${to}`;
  const code = /\b([a-z]\d{1,2}\.\d{2,3})\b/i.exec(text);
  if (code) return activities.find((a) => String(a.code || '').toLowerCase() === code[1].toLowerCase()) || null;
  const want = [...new Set(text.toLowerCase().match(/[a-z]{2,}/g) || [])].filter((w) => !SKIP.has(w)).map((w) => w.replace(/(ation|ing|s)$/, ''));
  if (!want.length) return null;
  const physical = want.some((w) => /^(install|erect)/.test(w));
  const scored = activities.filter((a) => !a.switched_off).map((a) => {
    const name = stepText(a).toLowerCase();
    const hits = want.filter((w) => name.includes(w) && !/^(install|erect)/.test(w)).length;
    return { a, score: hits * 10 + (physical && /install|erect|commission|laying|fixing/i.test(a.name) ? 5 : 0) + (a.status !== 'done' ? 1 : 0), hits };
  }).filter((x) => x.hits >= Math.min(2, want.filter((w) => !/^(install|erect)/.test(w)).length || 1));
  scored.sort((x, y) => y.score - x.score || (y.a.waiting_on?.length || 0) - (x.a.waiting_on?.length || 0) || byUrgency(x.a, y.a));
  return scored[0]?.a || null;
}

/** Every open step that has to finish before `step`, the ones that can be done now marked. */
function chainBefore(step, byId) {
  const seen = new Set();
  const stack = [...(step.waiting_on || [])];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    stack.push(...(byId.get(id).waiting_on || []));
  }
  return [...seen].map((id) => byId.get(id)).sort((a, b) => date(a.early_finish).localeCompare(date(b.early_finish)) || a.id - b.id);
}

/** What to say about one scope: the three to do now, what is blocked and why, and how far along it is. */
function summarize(activities, q) {
  const byId = new Map(activities.map((a) => [a.id, a]));
  const rows = inScope(activities, q);
  const open = rows.filter((a) => a.status !== 'done');
  const actionable = open.filter((a) => a.can_work).sort(byUrgency);
  const blocked = open.filter((a) => !a.can_work && a.waiting_on?.length).sort(byUrgency);
  const work = rows.filter((a) => a.kind !== 'milestone');
  const total = work.reduce((n, a) => n + (a.duration_days || 0), 0);
  const done = work.reduce((n, a) => n + (a.status === 'done' ? a.duration_days || 0 : 0), 0);
  return {
    top: actionable.slice(0, 3), blocked: blocked.slice(0, 3), byId,
    counts: {
      total: rows.length, done: rows.filter((a) => a.status === 'done').length, in_progress: open.filter((a) => a.status === 'in_progress').length,
      can_start: actionable.filter((a) => a.status !== 'in_progress').length, blocked: blocked.length, late: open.filter((a) => a.state === 'risk').length,
      percent_done: total ? Math.round((done / total) * 1000) / 10 : 0,
    },
  };
}

/**
 * Two lists already in their own order (My Work's, and the department tasks assigned to the person) as one: the more
 * important head goes first (management's priority, then the nearer date). Neither list is re-ordered inside.
 */
function mergeByPriority(mine, dept, limit = 3) {
  const a = [...mine]; const b = [...dept]; const out = [];
  const key = (t) => `${t.priority || 5}|${String(t.due_date || t.deadline_date || '9999-12-31').slice(0, 10)}`;
  while (out.length < limit && (a.length || b.length)) {
    const next = !b.length || (a.length && key(a[0]) <= key(b[0])) ? a.shift() : b.shift();
    if (!out.some((t) => t.id === next.id)) out.push(next);
  }
  return out;
}

const tradeLabel = (key) => TRADES.find((t) => t.key === key)?.label || null;

module.exports = { mergeByPriority, parseQuestion, departmentsIn, tradeIn, floorIn, inScope, findStep, chainBefore, summarize, byUrgency, tradeLabel, TRADES };
