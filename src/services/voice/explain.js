// What the voice walk-through says about each task on the screen: only the action to take, with its deadline or time
// when the task has one ("Order 50 bags of sand for Block C.", "Prepare the site inspection report by tomorrow.").
// No order words, no reasons, no who gave it, department or status: the cards show those. In English the line is
// made here from the task itself; in another language the AI only translates that line (names, quantities and places
// kept). The task records are never changed: this only writes what is said.

const { chatJSON } = require('../../utils/openai');
const { LANGS } = require('../../utils/voiceLang');

const MAX_TASKS = 12;

// The title already says when ("by tomorrow", "before 3 PM", "today"): the due day is not added a second time.
const SAYS_WHEN = /\b(by|before|until|till|on or before)\s+\S|\b(today|tonight|tomorrow|eod|end of (the )?day)\b|\b\d{1,2}(:\d{2})?\s*(am|pm)\b|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/i;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const dayCount = (due, today) => {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(due || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))) return null;
  const d = Math.round((Date.parse(String(due).slice(0, 10)) - Date.parse(today)) / 86400000);
  return Number.isNaN(d) ? null : d;
};

/** "3 PM", "9:30 AM" from "15:00" / "09:30". */
function clock(time) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] === '00' ? '' : `:${m[2]}`;
  return `${h % 12 || 12}${min} ${h < 12 ? 'AM' : 'PM'}`;
}

/** When, as said after the action: "by tomorrow", "by 3 PM today", "by Friday", "by 24 December", "2 days overdue". */
function whenPhrase(t, today) {
  const d = dayCount(t.due, today);
  const at = clock(t.due_time);
  if (d === null) return at ? `by ${at}` : '';
  if (d < 0) return d === -1 ? 'It was due yesterday' : `It is ${-d} days overdue`;
  if (d === 0) return at ? `by ${at} today` : 'today';
  if (d === 1) return at ? `by ${at} tomorrow` : 'by tomorrow';
  const date = new Date(`${String(t.due).slice(0, 10)}T12:00:00Z`);
  const day = d < 7 ? WEEKDAYS[date.getUTCDay()] : `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  return `by ${day}${at ? ` at ${at}` : ''}`;
}

/** The one line said for a task, in English: its title as an instruction, then when (only if the task says when). */
function shortLine(t, today) {
  const title = String(t.title || '').replace(/\s+/g, ' ').trim().replace(/[.!\s]+$/, '');
  if (!title) return '';
  const head = title.charAt(0).toUpperCase() + title.slice(1);
  const when = SAYS_WHEN.test(title) ? '' : whenPhrase(t, today);
  if (!when) return `${head}.`;
  return /^[A-Z]/.test(when) ? `${head}. ${when}.` : `${head} ${when}.`;
}

function system(langName) {
  return [
    `You turn short English task lines into what a voice assistant says, in ${langName}, in its own script.`,
    'Each line is already the whole message: the action to take and, when there is one, its deadline or time. Translate it into plain, everyday spoken words, as one short instruction.',
    'Keep every quantity, number, name of a person, company or place, and every deadline or time exactly. Add nothing: no greeting, no "first" or "next", no reason, no status, no who gave it, no explanation.',
    'No markdown, no symbols, no ids.',
    'Answer with JSON only: {"segments":[{"id":<task id>,"text":"..."}]} with one segment per line, in the same order.',
  ].join('\n');
}

/**
 * @param tasks facts per task, in the order they are shown (see tools.walkFacts): title, due, due_time are used
 * @param lang  language code of the person (te, hi, en...)
 * @returns [{ id, text }] in the same order. When the AI cannot be reached the English lines are said
 *          (the array then has `fallback`, so they are not kept and asking again gets the translation).
 */
async function explainTasks({ tasks, lang, today, chat = chatJSON }) {
  const list = (tasks || []).slice(0, MAX_TASKS);
  if (!list.length) return [];
  const lines = list.map((t) => ({ id: t.id, text: shortLine(t, today) || String(t.title || '') }));
  if (!lang || lang === 'en' || !LANGS[lang]) return lines;
  let out;
  try {
    out = await chat({
      system: system(LANGS[lang].label),
      user: JSON.stringify({ language: LANGS[lang].label, lines }),
      temperature: 0.2,
      maxTokens: 200 + list.length * 90,
    });
  } catch (err) {
    console.warn('[voice] task lines could not be translated, saying them in English:', err.message);
    Object.defineProperty(lines, 'fallback', { value: true });
    return lines;
  }
  const byId = new Map((out && Array.isArray(out.segments) ? out.segments : [])
    .filter((x) => x && Number(x.id) && typeof x.text === 'string' && x.text.trim())
    .map((x) => [Number(x.id), x.text.replace(/[*#_`>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300)]));
  return lines.map((l) => ({ id: l.id, text: byId.get(Number(l.id)) || l.text }));
}

module.exports = { explainTasks, shortLine, whenPhrase, MAX_TASKS };
