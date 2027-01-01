// The voice assistant's conversation (routes/voice.js). One turn = what the person said -> the AI works out what
// they want, looks things up through the tools, and answers in their language. A change is never made in the turn
// it is asked for: it is held as `pending`, read back, and made only after a yes (spoken, or the Yes button). The
// answer after a change is built from what the server actually returned, never assumed.
const crypto = require('crypto');
const db = require('../../db');
const { todayInAppZone, APP_TIMEZONE } = require('../../utils/recurrence');
const { LANGS, normalizeLang, detectScript, yesNo, splitReply, listKind, mentionsThisTask, soundsTelugu, romanize, wantsAll, asksMore, asksAboutPlace, asksOwnNext, phrase } = require('../../utils/voiceLang');
const tools = require('./tools');
const { fresh: scopeFresh, meansOwnWork } = require('./scope');

const MAX_MESSAGES = 12;     // kept between turns (what was said, both ways)
const MAX_TURNS_CACHED = 12; // answers kept for turns sent twice
const PENDING_MINUTES = 10;  // a change waiting for a yes expires
const MAX_STEPS = 6;         // tool rounds per turn

// ---- storage ------------------------------------------------------------------------------------------------

async function loadSession(userId, sessionId) {
  if (sessionId && /^[0-9a-f-]{36}$/i.test(sessionId)) {
    const row = (await db.query('SELECT * FROM voice_sessions WHERE id = $1 AND user_id = $2', [sessionId, userId])).rows[0];
    if (row) return row;
  }
  const id = crypto.randomUUID();
  return (await db.query('INSERT INTO voice_sessions (id, user_id) VALUES ($1, $2) RETURNING *', [id, userId])).rows[0];
}

async function saveSession(s) {
  await db.query(
    `UPDATE voice_sessions SET lang = $2, messages = $3::jsonb, focus = $4::jsonb, pending = $5::jsonb, turns = $6::jsonb, updated_at = NOW() WHERE id = $1`,
    [s.id, s.lang || null, JSON.stringify(s.messages || []), JSON.stringify(s.focus || {}), s.pending ? JSON.stringify(s.pending) : null, JSON.stringify(s.turns || [])]
  );
}

async function loadProfile(userId) {
  return (await db.query('SELECT lang, speech_rate, consent_at FROM voice_profiles WHERE user_id = $1', [userId])).rows[0] || { lang: null, speech_rate: 1, consent_at: null };
}

async function saveProfile(userId, patch) {
  const cur = await loadProfile(userId);
  const next = { ...cur, ...patch };
  await db.query(
    `INSERT INTO voice_profiles (user_id, lang, speech_rate, consent_at, updated_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id) DO UPDATE SET lang = EXCLUDED.lang, speech_rate = EXCLUDED.speech_rate, consent_at = EXCLUDED.consent_at, updated_at = NOW()`,
    [userId, next.lang || null, Number(next.speech_rate) || 1, next.consent_at || null]
  );
  return next;
}

async function audit(entry) {
  await db.query(
    `INSERT INTO voice_audit_log (user_id, session_id, action_id, tool, todo_id, args, summary, heard, lang, status, result)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb)`,
    [entry.userId, entry.sessionId || null, entry.actionId || crypto.randomUUID(), entry.tool, entry.todoId || null,
      JSON.stringify(entry.args || {}), entry.summary || null, entry.heard || null, entry.lang || null, entry.status,
      entry.result ? JSON.stringify(entry.result) : null]
  );
}

/** Moves an audit row on, only from the state it is expected to be in. Returns true when it moved. */
async function auditMove(actionId, from, to, result) {
  const out = await db.query(
    `UPDATE voice_audit_log SET status = $3, result = COALESCE($4::jsonb, result), decided_at = NOW() WHERE action_id = $1 AND status = $2`,
    [actionId, from, to, result ? JSON.stringify(result) : null]
  );
  return out.rowCount === 1;
}

// One turn at a time per conversation (a second press waits for the first).
const locks = new Map();
async function withLock(key, work) {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const chain = prev.then(() => mine);
  locks.set(key, chain);
  await prev;
  try { return await work(); } finally { release(); if (locks.get(key) === chain) locks.delete(key); }
}

// ---- the prompt ---------------------------------------------------------------------------------------------

function nowParts() {
  const today = todayInAppZone();
  const d = new Date();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: APP_TIMEZONE });
  const weekday = new Date(`${today}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  // The coming days with their weekdays, so "Friday" or "next Monday" becomes the right date (no date maths by the AI).
  const days = [];
  for (let i = 1; i <= 8; i += 1) {
    const x = new Date(`${today}T12:00:00Z`);
    x.setUTCDate(x.getUTCDate() + i);
    days.push(`${x.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })} ${x.toISOString().slice(0, 10)}`);
  }
  return { today, time, weekday, days };
}

function systemPrompt({ actor, lang, focus, pending }) {
  const { today, time, weekday, days } = nowParts();
  const L = LANGS[lang] || LANGS.en;
  const list = (focus.list || []).map((t) => `${t.ref}. ${t.title} [id ${t.id}]`).join('; ');
  return [
    `You are the voice assistant of TaskHub, talking with ${actor.name}. Many people you help do not read English and are new to apps, so you are their way to run their whole work day by voice.`,
    `Now: ${weekday} ${today}, ${time} (${APP_TIMEZONE}). Coming days: ${days.join(', ')}. Take dates for weekdays from this list.`,
    `LANGUAGE: answer in ${L.label} (${L.name}), the language the person is speaking, in its own script (also when they type it in English letters). If they mix languages (Telugu or Hindi with English words), answer in their main language and keep common English work words (task, review, vendor) as they say them. Start every answer with the language tag [${lang}], then the words.`,
    'HOW TO SPEAK: your words are read aloud. Say only what the person needs: the action, or the answer, in one short sentence (two at most). No greeting, no introduction, no "sure" or "okay", no explanation, no next step and no offer of more help unless they ask. Do not mention who made a task, its department, status or background unless asked. Keep quantities, places and deadlines exactly. No lists with symbols, no markdown, no ids, no English jargon. Say dates and times as people say them. The tasks you look up are shown on the screen as cards, and after my_day or find_tasks the app reads each one aloud itself: then say nothing about them (reply with only the language tag), unless the person also asked something else, which you answer in one short sentence.',
    'WHICH TASK: when the person names a task in words, put their words, translated to the English the titles are written in, in `task` (e.g. "material stock register", "Block C"), and do not pass a task_id from an earlier list. Use task_id or a list number only for "it", "that work", "the first one" and the like. If a tool says several tasks match, read the choices and ask which one; never pick one yourself. If it says no task matches, look at the candidates it gives (their titles may be in English while the person spoke another language), and if one clearly means the same, call again with its task_id; otherwise ask.',
    'UNDERSTANDING: work out what the person wants from natural speech; there are no fixed commands. "That work", "it", "the first one", "the second task" refer to the tasks just talked about (below). Turn "tomorrow", "next Monday", "in 2 hours" into real dates and times. If something needed is missing (which task, which day, who), ask one short question. If several tasks or people match, read the choices and ask which.',
    'DATA: always use the tools for facts; never guess or invent a task, person, date or number. Show only the tasks that were asked for. Use my_day only for a general "what are my tasks", "what should I do", "what first and why", "whom to contact". When a kind of task is named, call find_tasks with that `which` instead: tasks for today -> today; pending / not done -> open; assigned to me / given to me -> assigned_to_me; tasks I assigned -> given_by_me; overdue / late -> overdue; urgent / important -> high_priority; tomorrow, this week, stuck, in review likewise. Use reviews for review feedback and rework requests. Use task_details before explaining a task.',
    'HOSPITAL WORK: questions about a hospital department, floor or trade (electrical, fire safety...), "when can we start ...", "what is blocked" or "what should we do next" for the hospital: call department_work and answer only from it.',
    'PLACES: when the person asks about the work of one department, company, board, goal or work category ("what is pending in Hospital?", "what should we do next in Construction?", "next plans in Architecture", "pending in Electrical", "Marketing work"), call my_day with `area` = that name as the app writes it (in English, also when they said it in Telugu or Hindi): it shows the top 3 there. For a part of their own work use `section` (my to-dos, assigned to me, vendor follow-ups). A follow-up without a name ("what should we do next?", "what is pending?") stays in the place talked about before: call my_day without `area`. "My tasks", "my work", "overall" means all of their own work again: section everything. Never ask which department or board when none was named. This is only for questions about what work there is: for a change (finishing, adding, editing or moving a task) do not look up a place\'s list first.',
    'TWO QUESTIONS IN ONE: when the person asks two things at once ("my pending tasks, and what comes after the cement work?"), look up and answer both, in the order asked, one short sentence each. "What comes after X" / "what is next after X" means the work that waits for X: call task_details for X and name only what is in its later_work_waiting_on_this (if it is empty, say nothing waits for it). "What does X wait for" / "what comes before X" is its waits_for_tasks. Never swap the two, and never name a task as coming after X just because it is next in a list.',
    'FINISHING WORK: when the person says they finished or completed a task ("this task", "that work", "the first one"), call complete_task for that task. TaskHub decides: their own task without review is marked done; work that needs review goes to the reviewer. Never call it "done" when it went for review: say it went to the reviewer, who will check it.',
    'NEW TASKS: "add / create / new task" (కొత్త పని, नया काम) is always create_task, also when it names a day ("tomorrow"); a reminder only when they say remind. A new task needs only three things: what it is, the due day, and how urgent. Ask only for the ones the person did not say, together in one short question (for example "How urgent is it?" when they gave the work and the day). Never ask for a time of day, a reminder, or who it is for (it is for the speaker unless they named someone), and never ask to confirm something they already said ("tomorrow" is the due day). Once you have those three (or they said there is no date or it does not matter), call create_task straight away: it reads the task back with the Yes/No buttons.',
    'DAILY REPORT: "submit / send my daily report" is submit_daily_report. Call it straight away, with `notes` only when they said what they did. If it asks why tasks were not finished, ask the person, then call it again with their `reasons`.',
    'CHANGES: calling a change tool does NOT make the change; it prepares it and the person must say yes. So when the person asks for a change and you have what it needs, CALL THE TOOL STRAIGHT AWAY. Never ask "shall I…?" in your own words before calling it: the Yes/No buttons only appear for a change the tool has prepared. After calling one, read back its summary in the person\'s language as one short question (for example "Mark Collect cement quotation as done?"). Never say a change is done unless a tool result says status done. If a result says failed or not allowed, say so simply and offer what they can do instead. One change at a time.',
    'DOCUMENTS: for questions about quotes, prices, vendors, floor plans, the BOQ, the bank report (DPR) or agreements, call search_documents first (open_document for a whole file, list_documents for what exists). Never invent a number: say amounts exactly as the file gives them, with or without GST as written. Say the file names you used in a few words (the app shows them with links on the screen). If two files disagree, say so. If nothing is found, say which words you searched. Document answers are read aloud, so keep them short.',
    'ROAD TO OPENING: for schedule, sequence, "why can\'t we start", approval, order or delay questions about the hospital, call road_status, whats_blocking, what_it_unblocks, why_step, department_links, due_this_week, cost_of_delay or delay_log first. Say dates exactly as given and say durations, lead times and costs are estimates. Never say something is done unless its status is done. Department tasks have no owner: do not name one. Keep it short, it is read aloud. For "why is X needed / first / important" call why_step and answer in three or four short sentences: what the plan shows (what it waits for, what waits for it, whether it moves the opening), then the technical reason from general hospital-building practice, saying once that this part is general practice. Never invent room sizes, counts or quantities.',
    'If a tool says the person may not do something, never look for another way around it.',
    list ? `Tasks just talked about (already on the screen): ${list}.` : '',
    focus.scope && focus.scope.label ? `Place talked about: ${focus.scope.label} (follow-ups without a place stay there).` : '',
    focus.last?.on_screen ? `ON THE SCREEN NOW, being explained: ${focus.last.title} [id ${focus.last.id}]. "This task", "this one", "it", "ఈ పని", "यह काम" mean this task.` : '',
    focus.last && !focus.last.on_screen ? `The task talked about last ("it", "that work"): ${focus.last.title} [id ${focus.last.id}].` : '',
    pending ? `WAITING FOR A YES: "${pending.summary}". If the person agrees, call answer_pending with yes; if they refuse or change their mind, call answer_pending with no (then do what they ask instead, if anything).` : '',
  ].filter(Boolean).join('\n');
}

// The AI asking "shall I create it?" itself, which shows no Yes/No buttons and leads to a second confirmation.
const OWN_CONFIRM = /\b(shall|should|can|may) i (go ahead|create|add|make|mark|move|send|change|update)\b|\bi('ll| will) (create|add|make|mark|move|send|change|update|stop|carry|note)\b|\banything else (you want|to add)\b|\bgo ahead\b.*\?|\bjust to confirm\b|\b(need|like|want) to confirm\b|^\s*is (it|that|this) (for|due|correct|right)\b[^?]*\?\s*$|\bis that (correct|right)\?|\b(do|would) you (want|like) (me )?to (create|add|make|mark|send|move|change|stop)\b|సృష్టించమంటారా|చేయమంటారా|బనా దూం|बना दूँ|बनाऊँ|कर दूँ|पुष्टि करें/i;

const ANSWER_PENDING = {
  type: 'function',
  function: {
    name: 'answer_pending',
    description: 'The person answered the question about the change waiting for a yes.',
    parameters: { type: 'object', properties: { decision: { type: 'string', enum: ['yes', 'no'] } }, required: ['decision'] },
  },
};

// ---- making a confirmed change --------------------------------------------------------------------------------

/** Makes the change waiting for a yes, once. Returns { ok, message, todo_id, already } for the AI to speak from. */
/**
 * Whether what was said can be the yes the AI says it is. A clear yes (any language) always is; another short answer
 * ("avunu cheyyi", "haan bhej do") may be; a longer sentence is a new request, never an approval of an older change.
 */
function answersYes(heard) {
  const said = String(heard || '').trim();
  if (!said) return false;
  const clear = yesNo(said);
  if (clear) return clear === 'yes';
  return said.split(/\s+/).length <= 5;
}

async function carryOut(ctx, session, pending, heard) {
  // Take it off the conversation first: a second yes (a double press, a repeated request) finds nothing to do.
  const taken = await db.query(
    `UPDATE voice_sessions SET pending = NULL, updated_at = NOW() WHERE id = $1 AND pending->>'id' = $2 RETURNING id`,
    [session.id, pending.id]
  );
  session.pending = null;
  if (!taken.rowCount || !(await auditMove(pending.id, 'proposed', 'running'))) {
    return { ok: false, already: true, message: 'This change was already handled; nothing more was done.' };
  }
  if (Date.now() - new Date(pending.created_at).getTime() > PENDING_MINUTES * 60000) {
    await auditMove(pending.id, 'running', 'expired');
    return { ok: false, message: 'This was asked too long ago and was not done. Ask the person to say it again.' };
  }
  try {
    const out = await tools.perform(ctx, pending.tool, pending.args);
    await auditMove(pending.id, 'running', 'done', { ...out, heard_yes: heard || null, attachment_ids: pending.args?.attachment_ids || undefined });
    if (out.todo_id) await tools.showChanged(ctx, out.todo_id, pending.tool === 'create_task' ? 'created' : 'changed');
    if (out.todo_id) {
      const known = (session.focus.list || []).find((t) => t.id === out.todo_id) || (session.focus.last?.id === out.todo_id ? session.focus.last : null);
      session.focus.last = { id: out.todo_id, title: known ? known.title : pending.args?.title || pending.summary };
    }
    // The top three was on the screen: work it out again now (a finished task leaves, the next one comes in), shown
    // without being read aloud. The task changed stays "it" for the next sentence.
    if (session.focus.active) {
      const last = session.focus.last;
      try { await tools.refreshActive(ctx); } catch (err) { console.warn('[voice] top three not refreshed:', err.message); }
      session.focus.last = last;
    }
    return { ok: true, status: 'done', message: out.message, todo_id: out.todo_id, outcome: outcomeOf(pending.tool, out) };
  } catch (err) {
    await auditMove(pending.id, 'running', 'failed', { error: err.message });
    return { ok: false, status: 'failed', message: err.expose || err.status ? err.message : 'TaskHub could not make this change just now.' };
  }
}

/** Which short confirmation fits a change that was made: completed, sent for review, added, or just done. */
function outcomeOf(tool, out) {
  if (tool === 'send_for_review') return 'sent_review';
  if (tool === 'complete_task') return /^sent/i.test(String(out?.message || '')) ? 'sent_review' : /^its status/i.test(String(out?.message || '')) ? 'updated' : 'completed';
  if (tool === 'create_task') return 'added';
  return 'updated';
}

async function cancelPending(session, reason = 'cancelled') {
  const p = session.pending;
  if (!p) return;
  session.pending = null;
  await auditMove(p.id, 'proposed', reason);
}

// ---- one turn -----------------------------------------------------------------------------------------------

/**
 * @param opts { actor, sessionId, turnId, text, heardLang, event: 'open' | 'confirm' | 'cancel' | null, call, chat }
 *  `call(method, path, body)` reaches the app's API as the person; `chat({ messages, tools })` is the AI.
 * @returns { session_id, reply: { text, lang }, pending, result, heard, lang }
 */
async function turn(opts) {
  const { actor } = opts;
  const session = await loadSession(actor.id, opts.sessionId);
  return withLock(session.id, async () => {
    const s = (await db.query('SELECT * FROM voice_sessions WHERE id = $1', [session.id])).rows[0];
    s.focus = s.focus || {};
    s.messages = s.messages || [];
    s.turns = s.turns || [];
    // The same turn sent again (a retry after a dropped connection) gets the same answer and does nothing twice.
    if (opts.turnId) {
      const seen = s.turns.find((t) => t.id === opts.turnId);
      if (seen) return { ...seen.response, repeated: true };
    }
    const profile = await loadProfile(actor.id);
    const heard = String(opts.text || '').trim();
    // The language actually spoken leads: Telugu asked, Telugu answered, also after a language was chosen. A chosen
    // language counts when the speech does not say (English, which may be a choice of words, short answers, the
    // greeting). The task records stay as they are; only the answer is in the person's language.
    const heardCode = normalizeLang(opts.heardLang);
    const script = heard ? detectScript(heard, { preferred: s.lang || profile.lang }) : null;
    // Telugu said the way it is typed in English letters may come back in English or Hindi letters, tagged Hindi:
    // its words decide (voiceLang.soundsTelugu), and the AI is told to read it as Telugu.
    const teluguInOtherLetters = !!heard && heardCode !== 'te' && soundsTelugu(heard);
    const native = teluguInOtherLetters ? 'te' : heardCode && heardCode !== 'en' ? heardCode : script && script !== 'en' ? script : null;
    const english = !native && heard && (heardCode === 'en' || (script === 'en' && heard.split(/\s+/).length > 2));
    const lang = native || (english ? 'en' : null) || (!heard ? profile.lang || heardCode : null) || s.lang || profile.lang || 'en';
    s.lang = lang;

    const ctx = {
      actor, focus: s.focus, call: opts.call, show: null, heard, sources: [],
      listKind: listKind(heard) || (teluguInOtherLetters ? listKind(romanize(heard)) : null),
      wantsAll: wantsAll(heard),
      setLanguage: async (value) => {
        const code = value === 'auto' ? null : normalizeLang(value);
        await saveProfile(actor.id, { lang: code });
        if (code) s.lang = code;
        return { saved: code ? LANGS[code].label : 'automatic', note: code ? `From now on answer in ${LANGS[code].label}.` : 'Follow the language the person speaks.' };
      },
    };
    const replyLang = () => s.lang || lang;

    // The card on the screen being explained (or shown alone) is what "this task" means, if the person may see it.
    if (s.focus.last?.on_screen) delete s.focus.last.on_screen;
    if (opts.activeTask) {
      try {
        const got = await opts.call('GET', `/todos/${opts.activeTask}`);
        const t = got.status < 400 && (got.data?.todo || got.data);
        if (t && t.id) {
          s.focus.last = { id: t.id, title: t.title, on_screen: true };
          ctx.seenIds = new Set([Number(t.id)]);
          // "This task ..." while a card is on the screen: that task, whatever the AI would pick from earlier.
          if (mentionsThisTask(heard)) {
            ctx.thisTask = Number(t.id);
            if (s.pending && s.pending.todo_id && Number(s.pending.todo_id) !== ctx.thisTask) await cancelPending(s, 'cancelled');
          }
        }
      } catch (_) { /* "this task" is asked about instead */ }
    }

    let result = null;
    let userLine = heard;
    let instruction = null;
    let fixedReply = null; // said as it is, without asking the AI

    // A pending change older than allowed is dropped before anything else.
    if (s.pending && Date.now() - new Date(s.pending.created_at).getTime() > PENDING_MINUTES * 60000) await cancelPending(s, 'expired');

    // Photos and PDFs the person uploaded on the screen for work going to a reviewer go with it (a spoken yes too).
    const fileIds = Array.isArray(opts.attachmentIds) ? opts.attachmentIds.map((v) => parseInt(v, 10)).filter((v) => v > 0).slice(0, 20) : [];
    if (fileIds.length && s.pending && s.pending.files) s.pending.args = { ...s.pending.args, attachment_ids: fileIds };

    // A waiting change is answered in the very next turn or dropped (below), so a later "yes" can never carry out
    // something older than what was last read back.
    const waitingAtStart = s.pending ? s.pending.id : null;

    // Buttons and clear short answers decide a waiting change without asking the AI what was meant.
    const decision = opts.event === 'confirm' ? 'yes' : opts.event === 'cancel' ? 'no' : (s.pending && heard ? yesNo(heard) : null);
    if (s.pending && decision === 'yes') {
      const p = s.pending;
      result = await carryOut(ctx, s, p, heard || '(Yes button)');
      if (result.ok && result.outcome) fixedReply = phrase(result.outcome, replyLang());
      instruction = `The person said yes to: "${p.summary}". Outcome from TaskHub: ${JSON.stringify(result)}. Tell them the outcome in one short sentence (only say it is done if ok is true).`;
      if (!heard) userLine = '(pressed Yes)';
    } else if (s.pending && decision === 'no') {
      const p = s.pending;
      await cancelPending(s, 'cancelled');
      result = { ok: true, status: 'cancelled', message: 'Nothing was changed.' };
      fixedReply = phrase('nothing_changed', replyLang());
      instruction = `The person said no to: "${p.summary}". Nothing was changed. Say so in a few words.`;
      if (!heard) userLine = '(pressed No)';
    } else if (opts.event === 'confirm' || opts.event === 'cancel') {
      userLine = null;
      instruction = 'The person pressed a Yes or No button, but no change was waiting (it was already handled or expired). Say that nothing is waiting and ask what they would like to do.';
    } else if (opts.event === 'open') {
      userLine = null;
      instruction = 'The person just opened the voice assistant. Greet them by first name in one sentence, then, from the my_day result below, say how many tasks they have and how many are late, and that you will now go through them one by one (the app explains each task right after your words, so do not explain them yourself). Keep it under 3 short sentences.';
    } else if (!heard) {
      instruction = 'Nothing clear was heard. Ask the person kindly to say it again, a little closer to the phone.';
    }

    // The greeting always starts from the real plan, looked up here, never from what the AI might assume.
    // A named kind of list ("today's tasks", "pending tasks"...) is looked up fresh too, so the screen always shows
    // exactly that list, never an answer from earlier in the conversation.
    let preloaded = null;
    let preloadCall = { name: 'my_day', args: {} };
    if (opts.event === 'open') {
      try { preloaded = await tools.runRead(ctx, 'my_day', {}); } catch (err) { preloaded = { problem: 'The day plan could not be loaded just now.' }; }
    } else if (heard && !result && !s.pending && !ctx.wantsAll && !mentionsThisTask(heard) && await tools.departmentQuestion(ctx, heard).catch(() => null)) {
      // Department, floor or trade work: answered from the live Road to opening before the AI speaks.
      preloadCall = { name: 'department_work', args: {} };
      try { preloaded = await tools.runRead(ctx, 'department_work', {}); } catch (err) { preloaded = { problem: 'The tasks could not be loaded just now.' }; }
    } else if (heard && ctx.listKind && !result) {
      preloadCall = { name: 'find_tasks', args: { which: ctx.listKind } };
      try { preloaded = await tools.runRead(ctx, 'find_tasks', preloadCall.args); } catch (err) { preloaded = { problem: 'The tasks could not be loaded just now.' }; }
    } else if (heard && !result && !s.pending && asksOwnNext(heard) && !(await tools.placeIn(ctx, heard).catch(() => null))?.ids) {
      // The person's own work ("my priority tasks", "what should I do next?"): their live top three, nothing made up.
      const mine = /\bboard\b|బోర్డ్/i.test(heard) ? { section: 'my_todos' } : { section: 'everything' };
      preloadCall = { name: 'my_day', args: mine };
      try { preloaded = await tools.runRead(ctx, 'my_day', mine); } catch (err) { preloaded = { problem: 'The tasks could not be loaded just now.' }; }
    } else if (heard && !result && !s.pending && asksAboutPlace(heard)) {
      // "What should we do next in Construction?", "Marketing work": a place named in a question about work shows
      // that place's top three at once, whatever the AI would pick.
      let named = null;
      try { named = await tools.placeIn(ctx, heard); } catch (_) { named = null; }
      // "What should we do next?" right after a place: that place again, at once (not when another place may be
      // named, "pending in the Dubai office": the AI looks that one up).
      const otherPlace = /\b(in|at|for|under|from)\s+(the\s+)?(?!this\b|that\b|here\b|it\b)\w/i.test(heard);
      const followUp = !named && !otherPlace && s.focus.scope && scopeFresh(s.focus.scope) && !meansOwnWork(heard);
      if (named || followUp) {
        preloadCall = { name: 'my_day', args: {} };
        try { preloaded = await tools.runRead(ctx, 'my_day', {}); } catch (err) { preloaded = { problem: 'The tasks could not be loaded just now.' }; }
      }
    }

    const history = s.messages.slice(-MAX_MESSAGES).map((m) => ({ role: m.role, content: m.content }));
    const messages = [{ role: 'system', content: systemPrompt({ actor, lang: replyLang(), focus: s.focus, pending: s.pending }) }, ...history];
    if (userLine) messages.push({ role: 'user', content: userLine });
    if (userLine && teluguInOtherLetters) {
      const spelt = romanize(heard);
      messages.push({ role: 'system', content: `The person spoke Telugu; the speech recogniser wrote it in ${detectScript(heard) === 'en' ? 'English' : 'Hindi'} letters${spelt !== heard ? ` (sounds like: "${spelt}")` : ''}. Read it as Telugu and answer in Telugu, in Telugu script.` });
    }
    if (instruction) messages.push({ role: 'system', content: instruction });
    if (preloaded) {
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `preload_${preloadCall.name}`, type: 'function', function: { name: preloadCall.name, arguments: JSON.stringify(preloadCall.args) } }] });
      messages.push({ role: 'tool', tool_call_id: `preload_${preloadCall.name}`, content: JSON.stringify(preloaded).slice(0, 12000) });
    }

    // Only reads after a decided change: nothing else is changed in the same breath.
    const decided = !!result;
    const toolList = decided ? tools.READ_TOOLS : [...tools.READ_TOOLS, ...tools.WRITE_TOOLS, ...(s.pending ? [ANSWER_PENDING] : [])];
    let raw = '';
    let proposedThisTurn = false;
    let nudged = false;
    for (let step = 0; step < MAX_STEPS && !fixedReply; step += 1) {
      const msg = await opts.chat({ messages, tools: toolList });
      if (!msg.tool_calls || !msg.tool_calls.length) {
        raw = String(msg.content || '').trim();
        if (!nudged && !decided && !proposedThisTurn && !s.pending && step + 1 < MAX_STEPS && OWN_CONFIRM.test(raw)) {
          nudged = true;
          if (process.env.VOICE_DEBUG) console.log('[voice] asked for a yes in its own words, nudged:', raw.slice(0, 200));
          messages.push({ role: 'assistant', content: raw });
          messages.push({ role: 'system', content: 'You asked for a yes in your own words. Do not: if the person asked for a change and you have what it needs, call the change tool now (it reads the change back and shows the Yes/No buttons). Otherwise ask only for what is missing.' });
          continue;
        }
        break;
      }
      messages.push({ role: 'assistant', content: msg.content || null, tool_calls: msg.tool_calls });
      for (const callItem of msg.tool_calls) {
        const name = callItem.function?.name;
        let args = {};
        try { args = JSON.parse(callItem.function?.arguments || '{}'); } catch { /* nothing usable */ }
        if (ctx.thisTask && name !== 'create_task' && (name === 'task_details' || tools.WRITE_NAMES.has(name))) {
          args = { ...args, task_id: ctx.thisTask };
          delete args.task;
        }
        let out;
        if (process.env.VOICE_DEBUG === '1') console.log(`[voice] call ${name} ${JSON.stringify(args)}`);
        try {
          if (name === 'answer_pending') {
            if (!s.pending) out = { error: 'Nothing is waiting for a yes.' };
            else if (args.decision === 'yes' && !answersYes(heard)) {
              out = { error: 'The person did not say yes to that: they said something else. Nothing was approved. Deal with what they asked now.' };
            } else if (args.decision === 'yes') { const p = s.pending; out = await carryOut(ctx, s, p, heard); result = out; }
            else { await cancelPending(s, 'cancelled'); out = { ok: true, status: 'cancelled', message: 'Nothing was changed.' }; result = out; }
          } else if (tools.WRITE_NAMES.has(name)) {
            if (decided || proposedThisTurn) {
              out = { error: 'One change at a time. Ask about the first one before preparing another.' };
            } else {
              ctx.strictIds = true; // ids only from this turn's own lookups (tools.resolveTask)
              let prep;
              try { prep = await tools.prepare(ctx, name, args); } finally { ctx.strictIds = false; }
              if (s.pending) await cancelPending(s, 'cancelled');
              const id = crypto.randomUUID();
              s.pending = { id, tool: name, args: prep.args, summary: prep.summary, todo_id: prep.todo_id || null, files: prep.files || null, created_at: new Date().toISOString() };
              if (prep.todo_id && !ctx.show) await tools.showChanged(ctx, prep.todo_id, 'about');
              await audit({ userId: actor.id, sessionId: s.id, actionId: id, tool: name, todoId: prep.todo_id, args: prep.args, summary: prep.summary, heard, lang: replyLang(), status: 'proposed' });
              proposedThisTurn = true;
              out = { status: 'waiting_for_yes', summary: prep.summary, say: 'Say this summary back in the person\'s language, as something you WILL do if they agree, and ask yes or no. It is NOT done or sent yet: never say it was done, sent or marked.' };
              if (prep.files) {
                out.photos = prep.files.suggested
                  ? 'This task asks for proof. Tell the person to tap "Add photos or PDFs" on the screen and add them first, then say yes.'
                  : 'Mention in a few words that they can add photos or PDFs with the button on the screen before saying yes, if they have any.';
              }
            }
          } else if (tools.READ_NAMES.has(name)) {
            out = await tools.runRead(ctx, name, args);
          } else {
            out = { error: 'Unknown tool' };
          }
        } catch (err) {
          if (!err.expose) console.error(`[voice] ${name} failed:`, err.message);
          out = { problem: err.expose ? err.message : 'TaskHub could not do that just now.', code: err.code || undefined, choices: err.choices || undefined };
          if (err.code === 'not_allowed' && tools.WRITE_NAMES.has(name)) {
            await audit({ userId: actor.id, sessionId: s.id, tool: name, args, summary: err.message, heard, lang: replyLang(), status: 'refused' }).catch(() => {});
          }
        }
        if (process.env.VOICE_DEBUG === '1') console.log(`[voice]   -> ${JSON.stringify(out ?? null).slice(0, 300)}`);
        messages.push({ role: 'tool', tool_call_id: callItem.id, content: JSON.stringify(out ?? null).slice(0, name === 'open_document' ? 56000 : 14000) });
      }
      if (step === MAX_STEPS - 1) messages.push({ role: 'system', content: 'Answer the person now with what you have.' });
    }
    // The person moved on without answering: drop the old waiting change (the AI proposes it again if still wanted).
    if (s.pending && waitingAtStart && s.pending.id === waitingAtStart) await cancelPending(s, 'cancelled');

    // A change made in this turn (also a yes the AI understood): the short confirmation, never a longer story.
    if (!fixedReply && result && result.ok && result.outcome) fixedReply = phrase(result.outcome, replyLang());
    if (fixedReply) raw = `[${replyLang()}] ${fixedReply}`;
    // The cards are read aloud one by one right after this answer: nothing is said before them, unless the person
    // also asked something else ("and what comes after X?", "why?"), which the AI answered.
    if (!fixedReply && ctx.walk && ctx.show && ['plan', 'tasks'].includes(ctx.show.kind) && !s.pending && !asksMore(heard)) raw = `[${replyLang()}]`;
    let reply = splitReply(raw, { fallback: replyLang(), preferred: s.lang });
    if (!reply.text) reply = { text: s.pending ? s.pending.summary : '', lang: reply.lang || replyLang() };
    // When the person set a language and did not speak another one, stay in it.
    if (!heard && profile.lang && reply.lang !== profile.lang && detectScript(reply.text) === 'en' && profile.lang !== 'en') reply.lang = profile.lang;
    s.lang = reply.lang || s.lang;

    // A question answered only by the cards (read aloud, nothing said) is not kept: left without an answer in the
    // history, the AI would answer it again in the next turn ("I finished X" -> the list again). What was shown stays
    // in focus (the list and the place talked about).
    const cardsOnly = !reply.text && ctx.walk && ctx.show && ['plan', 'tasks'].includes(ctx.show.kind);
    if (userLine && !cardsOnly) s.messages.push({ role: 'user', content: userLine });
    if (reply.text) s.messages.push({ role: 'assistant', content: `[${reply.lang}] ${reply.text}` });
    s.messages = s.messages.slice(-MAX_MESSAGES);

    const response = {
      session_id: s.id,
      reply,
      heard: heard || null,
      lang: s.lang,
      pending: s.pending ? { id: s.pending.id, summary: s.pending.summary, tool: s.pending.tool, files: s.pending.files || null } : null,
      show: ctx.show || null,
      sources: ctx.sources,
      result: result ? { ok: !!result.ok, status: result.status || (result.ok ? 'done' : 'failed'), todo_id: result.todo_id || null } : null,
      focus: (s.focus.list || []).slice(0, 8),
      active: !!s.focus.active,
      walk: null,
    };
    // The list to explain task by task on the screen (POST /voice/explain gives the words, in the person's language).
    if (ctx.walk && ctx.show && ['plan', 'tasks'].includes(ctx.show.kind) && !s.pending) {
      s.focus.walk = { id: crypto.randomUUID(), ...ctx.walk, segments: {} };
      response.walk = { id: s.focus.walk.id, count: ctx.walk.tasks.length, ids: ctx.walk.tasks.map((t) => t.id) };
    }
    if (opts.turnId) s.turns = [...s.turns, { id: opts.turnId, response }].slice(-MAX_TURNS_CACHED);
    await saveSession(s);
    return response;
  });
}

/** The person's recent voice changes (audit), newest first. */
async function history(userId, limit = 30) {
  return (await db.query(
    `SELECT a.id, a.tool, a.todo_id, t.title AS todo_title, a.summary, a.heard, a.lang, a.status, a.result, a.created_at, a.decided_at
       FROM voice_audit_log a LEFT JOIN todos t ON t.id = a.todo_id
      WHERE a.user_id = $1 ORDER BY a.id DESC LIMIT $2`,
    [userId, Math.min(100, Math.max(1, limit))]
  )).rows;
}

module.exports = { turn, history, loadProfile, saveProfile, loadSession, systemPrompt };
