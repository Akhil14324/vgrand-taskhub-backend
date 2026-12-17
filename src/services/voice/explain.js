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
    'For each task write 2 or 3 short sentences (at most about 40 words) that say: what to actually do (explain the title in plain words, translated into the listener\'s language; keep names of people, companies, places and numbers as they are), when it has to be done (say today, tomorrow, a weekday, or how many days late, from the dates given and today\'s date), and why it matters (from "why", "holds_up" or the priority) when that is known.',
    'If a task is waiting for other work ("waits_for" or "blocked"), do NOT present it as work to do now: say clearly it can start only after that other work is done, naming exactly what is in "waits_for". Never guess or invent what a task waits for: when there is no "waits_for", do not say it waits for anything.',
    'Start each explanation with its place in the order ("First", "Second", "Next"...) in the listener\'s language. The first actionable task: say it is the one to do first.',
    'No markdown, no lists, no symbols, no ids, no English jargon (say "urgent", "today" in the listener\'s language). Write numbers and dates the way people say them.',
    'Answer with JSON only: {"segments":[{"id":<task id>,"text":"..."}]} with one segment per task, in the same order as given.',
  ].join('\n');
}

/**
 * @param tasks facts per task, in the order they are shown (see tools.walkFacts)
 * @param lang  language code of the person (te, hi, en...)
 * @returns [{ id, text }] in the same order; a task the AI left out gets a plain fallback line.
 */
async function explainTasks({ tasks, lang, today, chat = chatJSON }) {
  const list = (tasks || []).slice(0, MAX_TASKS);
  if (!list.length) return [];
  const langName = (LANGS[lang] && LANGS[lang].label) || 'English';
  const out = await chat({
    system: system(langName),
    user: JSON.stringify({ today, language: langName, tasks: list }),
    temperature: 0.3,
    maxTokens: 300 + list.length * 160,
  });
  const byId = new Map((out && Array.isArray(out.segments) ? out.segments : [])
    .filter((x) => x && Number(x.id) && typeof x.text === 'string' && x.text.trim())
    .map((x) => [Number(x.id), x.text.replace(/[*#_`>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 600)]));
  return list.map((t) => ({ id: t.id, text: byId.get(Number(t.id)) || t.title }));
}

module.exports = { explainTasks, MAX_TASKS };
