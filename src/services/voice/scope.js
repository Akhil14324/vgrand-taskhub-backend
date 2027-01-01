// Which part of TaskHub a spoken question is about ("what is pending in Hospital?", "what next in Electrical?",
// "my to-dos", "tasks assigned to me"), worked out from the real names the person can see: companies, departments,
// goals, boards and work categories (a top-level task with steps, e.g. "HVAC"). Nothing is hard-coded per place, so a
// department added tomorrow is understood tomorrow. Pure functions; services/voice/tools.js loads the names.

// Words that say nothing about a place: a name made only of these is never matched ("Work", "Plan", "Main board").
const GENERIC = new Set(('the a an and or of in on at for to my our your this that its with by from vgrand pvt ltd private limited company '
  + 'department dept team board boards main work works task tasks job jobs plan plans goal goals list section group category '
  + 'todo todos dos next first now today pending open new old other general order review done all every what which who when where why how '
  + 'is are was do does should we i me you it they there here please tell show give find').split(/\s+/));

// The order a tie is settled in: the wider place first ("Electrical" as a department and as a work category in it).
const KIND_ORDER = ['department', 'business', 'goal', 'category', 'board'];
const LIST_OF = { department: 'departments', business: 'businesses', goal: 'goals', category: 'categories', board: 'boards' };

const clean = (v) => String(v || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const significant = (name) => clean(name).split(' ').filter((w) => w.length >= 3 && !GENERIC.has(w));
const hasPhrase = (text, phrase) => !!phrase && ` ${text} `.includes(` ${phrase} `);
// "plans" / "plan", "electricals" / "electrical": a plural said for a singular name, and the other way round.
const hasWord = (words, w) => words.has(w) || (w.length >= 4 && (words.has(`${w}s`) || (w.endsWith('s') && words.has(w.slice(0, -1)))));

/**
 * The place named in `text`, or null. `places` = { businesses, departments, goals, boards, categories }, each a list
 * of { id, name }. The whole name said scores highest; otherwise every distinctive word of the name must be said
 * ("Hospital" for "VGrand Hospital"). Several places of the best kind with the same name are taken together (the
 * "Accounts" department of each company the person sees).
 * @returns { kind, ids, label } | null
 */
function matchPlace(places, text) {
  const said = clean(text);
  if (!said) return null;
  const words = new Set(said.split(' '));
  const hits = [];
  for (const kind of KIND_ORDER) {
    for (const p of (places && places[LIST_OF[kind]]) || []) {
      const name = clean(p.name);
      const sig = significant(p.name);
      if (!name || !sig.length) continue;
      let score = 0;
      if (hasPhrase(said, name)) score = 1000 + name.length;
      else if (sig.every((w) => hasWord(words, w))) score = 500 + sig.join(' ').length;
      if (score) hits.push({ kind, id: p.id, name: p.name, score });
    }
  }
  if (!hits.length) return null;
  const best = Math.max(...hits.map((h) => h.score));
  const top = hits.filter((h) => h.score === best);
  const kind = KIND_ORDER.find((k) => top.some((h) => h.kind === k));
  const chosen = top.filter((h) => h.kind === kind);
  return { kind, ids: [...new Set(chosen.map((h) => h.id))], label: chosen[0].name };
}

// A part of the person's own work named in words. "Assigned to me" is found by voiceLang.listKind already.
const SECTIONS = [
  ['vendor_followups', /\b(vendors?|contractors?|follow[- ]?ups?)\b|వెండర్|కాంట్రాక్టర్|फॉलो ?अप|वेंडर|ठेकेदार/i],
  ['my_todos', /\bmy (own )?(to-?dos?|to-?do list|personal (tasks?|to-?dos?|work))\b|\bpersonal (tasks?|to-?dos?|work)\b|నా (టు ?డు|వ్యక్తిగత)|मेरे (टू ?डू|निजी)|निजी काम/i],
];
function sectionOf(text) {
  const t = String(text || '');
  for (const [section, re] of SECTIONS) if (re.test(t)) return section;
  return null;
}

// The person's own work as a whole ("my tasks", "what is my next work", "everything"): leaves a place talked about
// before. A follow-up without these words ("what should we do next?") stays in that place.
const OWN_WORK = /\b(my|mine|i|me|nenu|naa|naaku|overall|everything|all of it|every ?thing)\b|నా |నాకు|నా$|मेरा|मेरे|मेरी|मुझे|என் |எனக்கு|ನನ್ನ|ನನಗೆ/i;
const meansOwnWork = (text) => OWN_WORK.test(String(text || ''));

// A place stays the subject of the conversation for this long after it was last used.
const SCOPE_MINUTES = 30;
const fresh = (scope, now = Date.now()) => !!scope && !!scope.at && now - new Date(scope.at).getTime() < SCOPE_MINUTES * 60000;

module.exports = { matchPlace, sectionOf, meansOwnWork, fresh, clean, KIND_ORDER, SCOPE_MINUTES };
