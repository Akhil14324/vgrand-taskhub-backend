/**
 * Goal boards (migration 103): the stage a task shows under its goal, task and goal progress, and the rules that
 * suggest which goal an unfinished task serves. Pure, unit-tested; nothing here reads the database.
 * Nothing is placed on a hunch: with weak or mixed evidence the answer is "Unassigned" and a person decides.
 */
const { words } = require('./classify');

/** The five stages of a task on a goal board, in order. */
const STAGES = ['todo', 'progress', 'review', 'rework', 'completed'];
const STAGE_LABELS = { todo: 'To Do', progress: 'In Progress', review: 'Review / QA', rework: 'Rework', completed: 'Completed' };

/**
 * Which stage a task stands in. The stored statuses stay as they are (todo, in_progress, blocked, on_hold, in_review,
 * done); this only reads them. Rework = a reviewer sent it back for changes and it is not with a reviewer again.
 */
function stageOf(task) {
  if (task.is_done) return 'completed';
  if (task.status === 'in_review') return 'review';
  const last = task.last_review;
  const sentBack = !!last && ['changes_requested', 'rejected'].includes(last.status) && last.kind !== 'push';
  if (sentBack || task.rework_state === 'required') return 'rework';
  if (['in_progress', 'blocked', 'on_hold'].includes(task.status)) return 'progress';
  return 'todo';
}

/**
 * A task's progress from its steps: the lowest-level sub-tasks (`steps`, `steps_done`). A finished task is 100; a task
 * without sub-tasks is 0 until it is finished.
 */
function taskProgress({ is_done: isDone, steps = 0, steps_done: stepsDone = 0 }) {
  if (isDone) return 100;
  if (!steps) return 0;
  return Math.round((Math.min(stepsDone, steps) / steps) * 100);
}

/** A goal's numbers from its tasks: total, completed, pending, overdue and the percentage completed. */
function goalNumbers(tasks, today) {
  const total = tasks.length;
  const completed = tasks.filter((t) => t.is_done).length;
  const overdue = tasks.filter((t) => !t.is_done && t.due_date && String(t.due_date).slice(0, 10) < today).length;
  return { total, completed, pending: total - completed, overdue, progress: total ? Math.round((completed / total) * 100) : 0 };
}

// ---------------------------------------------------------------------------
// Which goal an unfinished task serves
// ---------------------------------------------------------------------------

/** Light stemming so "campaigns" meets "campaign" and "testing" meets "test". */
function stem(word) {
  let w = word;
  if (w.length > 5 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 6 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 5 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  return w;
}
// Two-letter words count too ("UI", "QA", "HR"), except the common little ones.
const SHORT_STOP = new Set('to of in on at by is it an as or be do if we us my me no so up'.split(' '));
const shortWords = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, ' ').split(' ')
  .filter((w) => w.length === 2 && !SHORT_STOP.has(w) && !/^\d+$/.test(w));
const terms = (text) => new Set([...words(text).map(stem), ...shortWords(text)]);

/** The words of a goal that count, by weight: its own keywords, its title, its description. */
function goalTerms(goal) {
  return {
    keywords: terms(String(goal.keywords || '').replace(/[,;]/g, ' ')),
    title: terms(goal.title),
    description: terms(goal.description),
  };
}

/**
 * How well a task fits a goal. task: { title, notes, project, key_result_goal_ids }.
 * Returns { score, reasons }. Keywords weigh most; a task already counted in one of the goal's key results is decisive.
 */
function scoreTask(task, goal, prepared = goalTerms(goal)) {
  const title = terms(task.title);
  const rest = terms([task.notes, task.project].filter(Boolean).join(' '));
  let score = 0;
  const reasons = [];
  if ((task.key_result_goal_ids || []).includes(goal.id)) { score += 10; reasons.push('already counted in this goal\'s key result'); }
  const hit = (set, inTitle, inRest, label) => {
    for (const w of set) {
      if (title.has(w)) { score += inTitle; reasons.push(`“${w}” ${label}`); } else if (rest.has(w)) { score += inRest; reasons.push(`“${w}” ${label}`); }
    }
  };
  hit(prepared.keywords, 3, 2, 'is one of its words');
  hit([...prepared.title].filter((w) => !prepared.keywords.has(w)), 2, 1, 'is in its name');
  hit([...prepared.description].filter((w) => !prepared.keywords.has(w) && !prepared.title.has(w)), 1, 0, 'is in its description');
  return { score, reasons };
}

/**
 * The goal an unfinished task most likely serves, among `goals` (already narrowed to the task's business, department
 * and branch). Returns { goal_id, confidence: 'high'|'medium', reason, alternatives } or { goal_id: null, reason }.
 * Being the only goal of the task's department is not enough: the task itself has to point at the goal.
 */
function suggestGoal(task, goals) {
  if (!goals.length) return { goal_id: null, confidence: null, reason: 'No active goal in this department yet', alternatives: [] };
  const scored = goals.map((g) => ({ goal: g, ...scoreTask(task, g) })).sort((a, b) => b.score - a.score || a.goal.id - b.goal.id);
  const [best, next] = scored;
  const margin = best.score - (next?.score || 0);
  const alternatives = scored.filter((s) => s.score > 0).slice(0, 3).map((s) => s.goal.id);
  if (best.score >= 3 && margin >= 2) {
    return {
      goal_id: best.goal.id,
      confidence: best.score >= 6 && margin >= 3 ? 'high' : 'medium',
      reason: best.reasons.slice(0, 3).join(', ').slice(0, 300),
      alternatives,
    };
  }
  if (best.score > 0 && margin < 2 && next?.score) {
    return { goal_id: null, confidence: null, reason: `Fits “${best.goal.title}” and “${next.goal.title}” about equally`, alternatives };
  }
  return { goal_id: null, confidence: null, reason: 'Nothing in the task points clearly to one goal', alternatives };
}

module.exports = { STAGES, STAGE_LABELS, stageOf, taskProgress, goalNumbers, stem, goalTerms, scoreTask, suggestGoal };
