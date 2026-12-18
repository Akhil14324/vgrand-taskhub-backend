// Task-by-task spoken explanations for the voice walk-through: after "what are my tasks", the app explains each task
// on its own while highlighting its card. One short, plain explanation per task, in the person's language (also when
// the task was written in English). The task records are never changed: this only writes what is said.

const { chatJSON } = require('../../utils/openai');
const { LANGS } = require('../../utils/voiceLang');

const MAX_TASKS = 12;

function system(langName) {
  return [
    `You write what a voice assistant says aloud about each of a person's work tasks, one task at a time, in ${langName}.`,
    'The listener may not read English and may not be technical: use simple, everyday spoken words, like a helpful colleague.',
    'For each task write 2 or 3 short sentences (at most about 40 words) that say: what to actually do (explain the title in plain words, translated into the listener\'s language; keep names of people, companies, places and numbers as they are), when it has to be done (use "due_is" exactly as given: today, tomorrow, in N days, or N days late; never work it out again from the dates), and why it matters (from "why", "later_work_waiting_on_this" or the priority) when that is known.',
    'If a task is waiting for other work ("waits_for" or "blocked"), do NOT present it as work to do now: say clearly it can start only after that other work is done, naming exactly what is in "waits_for". Never guess or invent what a task waits for: when there is no "waits_for", do not say it waits for anything.',
    '"later_work_waiting_on_this" is the opposite direction: other tasks that can start only AFTER this one is finished. Say that finishing this task lets that work start; never say this task waits for them.',
    'Each task has "position" (its card on the screen: 1 is the top card) and "of" (how many cards). Start its explanation with exactly that place in the listener\'s language ("First" for 1, "Second" for 2, "Third" for 3..., "Finally" or "Last" when position equals of), never another order word: do not reorder the tasks by date or priority. Only a task with "first": true is called the one to do first.',
    'Say only the facts given: "company" is the business the task belongs to, not a person to ask; "given_by" is who gave the task. Never say someone is waiting unless "later_work_waiting_on_this" or "why" says so.',
    'No markdown, no lists, no symbols, no ids, no English jargon (say "urgent", "today" in the listener\'s language). Write numbers and dates the way people say them.',
    'Answer with JSON only: {"segments":[{"id":<task id>,"text":"..."}]} with one segment per task, in the same order as given.',
  ].join('\n');
}

/**
 * @param tasks facts per task, in the order they are shown (see tools.walkFacts)
 * @param lang  language code of the person (te, hi, en...)
 * @returns [{ id, text }] in the same order; a task the AI left out gets a plain fallback line.
 */
// What the AI gets per task: its place on the screen, and the work it holds up under a name that cannot be read
// backwards ("holds_up" was once said as if the task waited for that work).
function forSpeech(today) {
  return (t, i, list) => {
    const { holds_up: holdsUp, ...rest } = t;
    const when = dueWords(t.due, today);
    return { position: i + 1, of: list.length, ...rest, ...(when ? { due_is: when } : {}), ...(holdsUp && holdsUp.length ? { later_work_waiting_on_this: holdsUp } : {}) };
  };
}

// The due day counted in code ("tomorrow", "in 2 days", "3 days late"), so the AI does not do the date sums.
function dueWords(due, today) {
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(due || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(today || '')) ? Math.round((Date.parse(String(due).slice(0, 10)) - Date.parse(today)) / 86400000) : null;
  if (d === null || Number.isNaN(d)) return null;
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d === -1) return '1 day late (it was due yesterday)';
  return d > 1 ? `in ${d} days` : `${-d} days late`;
}

// Said when the AI has nothing for a task: its title, priority and due day as they are.
const plainLine = (t) => [t.title, t.priority ? `${t.priority} priority` : null, t.due ? `due ${t.due}` : null].filter(Boolean).join('. ');

async function explainTasks({ tasks, lang, today, chat = chatJSON }) {
  const list = (tasks || []).slice(0, MAX_TASKS);
  if (!list.length) return [];
  const langName = (LANGS[lang] && LANGS[lang].label) || 'English';
  let out;
  try {
    out = await chat({
      system: system(langName),
      user: JSON.stringify({ today, language: langName, tasks: list.map(forSpeech(today)) }),
      temperature: 0.3,
      maxTokens: 300 + list.length * 160,
    });
  } catch (err) {
    // The AI is busy or down: the walk-through still reads each card plainly, and the plain lines are not kept
    // (`fallback`), so asking again later gets the real explanations.
    console.warn('[voice] explanations could not be written, reading the cards plainly:', err.message);
    const plain = list.map((t) => ({ id: t.id, text: plainLine(t) }));
    Object.defineProperty(plain, 'fallback', { value: true });
    return plain;
  }
  const byId = new Map((out && Array.isArray(out.segments) ? out.segments : [])
    .filter((x) => x && Number(x.id) && typeof x.text === 'string' && x.text.trim())
    .map((x) => [Number(x.id), x.text.replace(/[*#_`>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 600)]));
  return list.map((t) => ({ id: t.id, text: byId.get(Number(t.id)) || plainLine(t) }));
}

module.exports = { explainTasks, dueWords, MAX_TASKS };
