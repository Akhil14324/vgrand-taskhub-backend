const express = require('express');
const { categorize } = require('../utils/workCategory');
const { canStoreChoices } = require('../services/departmentWork');
const multer = require('multer');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const { listTodos } = require('../services/todoQueries');
const { boardsFor } = require('../services/boards');
const { todayInAppZone } = require('../utils/recurrence');
const { chatTools, configured } = require('../utils/openai');
const { callApi } = require('../services/automation/internalApi');
const { LANGS, normalizeLang, looksEmpty, phrase, navCommand } = require('../utils/voiceLang');
const { explainTasks } = require('../services/voice/explain');
const { chatJSON } = require('../utils/openai');
const speech = require('../services/voice/speech');
const agent = require('../services/voice/agent');
const tools = require('../services/voice/tools');

/**
 * /api/voice: the Voice Assistant (full voice control). See README "Voice assistant".
 *   GET  /status            is it switched on, which voice services, the languages, my saved language
 *   PUT  /profile           { lang: 'te' | 'auto' ..., speech_rate, consent: true }
 *   POST /turn              multipart "audio" (what was said) or JSON { text }, plus session_id, turn_id, event
 *                           (open | confirm | cancel), speak (default true). Answers { reply: { text, lang },
 *                           audio?: { mime, base64 }, pending, result, heard, session_id }.
 *   POST /speak             { text, lang } -> audio/mpeg, or 204 when the device should speak it itself ("repeat")
 *   GET  /active?session_id the top 3 tasks to do now, worked out again (the screen asks when a task changes anywhere)
 *   GET  /history           my voice changes (the audit trail)
 * The assistant's tools reach the app through its own API as the person speaking, so it can see and change exactly
 * what they can in the app, and nothing else. Two small read helpers for those tools live here too (/internal/*).
 */
const router = express.Router();
const ZONE = String(require('../utils/recurrence').APP_TIMEZONE).replace(/'/g, "''");
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } }).single('audio');

const enabled = () => configured() && !!speech.sttProvider();
const uuidish = (v) => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

// Names the recogniser should spell right (people, companies, departments, vendors), cached for 5 minutes.
let hintCache = { at: 0, words: [] };
async function hints() {
  if (Date.now() - hintCache.at < 5 * 60000) return hintCache.words;
  const rows = (await db.query(
    `SELECT name FROM users WHERE status <> 'inactive'
     UNION SELECT name FROM businesses
     UNION SELECT name FROM departments WHERE archived_at IS NULL
     LIMIT 300`
  ).catch(() => ({ rows: [] }))).rows;
  hintCache = { at: Date.now(), words: rows.map((r) => r.name).filter(Boolean) };
  return hintCache.words;
}

router.get('/status', authenticate, async (req, res, next) => {
  try {
    const profile = await agent.loadProfile(req.user.id);
    res.json({
      enabled: enabled(),
      ai: configured(),
      ...speech.status(),
      languages: Object.entries(LANGS).map(([code, l]) => ({ code, bcp: l.bcp, label: l.label, name: l.name })),
      profile: { lang: profile.lang || null, speech_rate: Number(profile.speech_rate) || 1, consent: !!profile.consent_at },
    });
  } catch (err) {
    next(err);
  }
});

router.put('/profile', authenticate, async (req, res, next) => {
  try {
    const patch = {};
    if (req.body.lang !== undefined) {
      const code = req.body.lang === 'auto' || req.body.lang === null ? null : normalizeLang(req.body.lang);
      if (req.body.lang && req.body.lang !== 'auto' && !code) return res.status(400).json({ error: 'That language is not supported' });
      patch.lang = code;
    }
    if (req.body.speech_rate !== undefined) {
      const r = Number(req.body.speech_rate);
      if (!(r >= 0.6 && r <= 1.5)) return res.status(400).json({ error: 'Speed is between 0.6 and 1.5' });
      patch.speech_rate = r;
    }
    if (req.body.consent === true) patch.consent_at = new Date().toISOString();
    if (req.body.consent === false) patch.consent_at = null;
    const p = await agent.saveProfile(req.user.id, patch);
    res.json({ profile: { lang: p.lang || null, speech_rate: Number(p.speech_rate) || 1, consent: !!p.consent_at } });
  } catch (err) {
    next(err);
  }
});

function readAudio(req, res) {
  return new Promise((resolve, reject) => {
    if (!req.is('multipart/form-data')) return resolve(null);
    audioUpload(req, res, (err) => (err ? reject(Object.assign(err, { status: 400, expose: true })) : resolve(req.file || null)));
  });
}

async function withAudio(body, wantSpeech, rate) {
  if (!wantSpeech || !body.reply?.text) return body;
  const spoken = await speech.speak(body.reply.text, body.reply.lang, { rate });
  return spoken ? { ...body, audio: { mime: spoken.mime, base64: spoken.audio.toString('base64') } } : body;
}

// Attachment ids sent with a turn: a JSON array, a comma list (form fields are text) or repeated fields.
function fileIdsOf(v) {
  let list = v;
  if (typeof v === 'string') { try { list = JSON.parse(v); } catch { list = v.split(','); } }
  return [].concat(list || []).map((x) => parseInt(x, 10)).filter((x) => x > 0).slice(0, 20);
}

// POST /api/voice/turn
router.post('/turn', authenticate, async (req, res, next) => {
  let lang = 'en';
  try {
    const file = await readAudio(req, res);
    const b = req.body || {};
    const profile = await agent.loadProfile(req.user.id);
    lang = profile.lang || normalizeLang(b.lang_hint) || 'en';
    const wantSpeech = b.speak !== false && b.speak !== 'false';
    const rate = Number(profile.speech_rate) || 1;
    const event = ['open', 'confirm', 'cancel'].includes(b.event) ? b.event : null;
    if (!configured()) return res.status(503).json({ error: 'The voice assistant is not switched on yet. Ask the owner to add the AI key on the server.', code: 'off' });

    let text = typeof b.text === 'string' ? b.text.trim().slice(0, 2000) : '';
    let heardLang = null;
    if (file) {
      if (file.size < 1200) text = '';
      else {
        let heard;
        try {
          heard = await speech.hear(file.buffer, {
            // Always detect the language spoken: a chosen language must not make other speech be heard wrongly.
            mime: (file.mimetype || 'audio/webm').split(';')[0], filename: file.originalname || 'speech.webm', lang: null, hints: await hints(),
          });
        } catch (err) {
          if (err.status === 503) throw err; // no speech key at all
          // The speech service failed for this sentence: ask again kindly, in their language, and change nothing.
          console.warn('[voice] could not transcribe:', err.message);
          const sayLang = normalizeLang(b.lang_hint) || lang;
          return res.json(await withAudio({ reply: { text: phrase('try_again', sayLang), lang: sayLang }, heard: null, not_heard: true, retry: true, session_id: uuidish(b.session_id) }, wantSpeech, rate));
        }
        text = heard.text;
        heardLang = heard.lang;
      }
    }
    // Silence or noise: say so in their language at once, without asking the AI anything.
    if (!event && looksEmpty(text)) {
      const sayLang = profile.lang || heardLang || lang;
      return res.json(await withAudio({ reply: { text: phrase('not_heard', sayLang), lang: sayLang }, heard: null, not_heard: true, session_id: uuidish(b.session_id) }, wantSpeech, rate));
    }

    // While tasks are being explained one by one, "next", "back", "pause", "repeat", "stop" (any language) steer the
    // playback on the screen at once, without the AI. Anything longer is a real request.
    const nav = b.walk === '1' || b.walk === true ? navCommand(text) : null;
    if (nav && !event) return res.json({ nav, heard: text, lang: profile.lang || heardLang || lang, session_id: uuidish(b.session_id), reply: null });

    const actor = await loadActor(req.user.id);
    const out = await agent.turn({
      actor, sessionId: uuidish(b.session_id), turnId: uuidish(b.turn_id), text,
      // Opening (nothing said yet): greet in the language the screen is in.
      heardLang: heardLang || (!text && b.lang_hint ? normalizeLang(b.lang_hint) : null), event, attachmentIds: fileIdsOf(b.attachment_ids),
      activeTask: parseInt(b.active_task, 10) || null, // the card being explained or shown alone: "this task"
      call: (method, path, body) => callApi(req.user.id, method, path, body),
      chat: ({ messages, tools }) => chatTools({ messages, tools, temperature: 0.2, maxTokens: 700, purpose: 'voice' }),
    });
    res.json(await withAudio(out, wantSpeech, rate));
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message, reply: { text: phrase('not_heard', lang), lang } });
    if (err.status) return res.status(err.status).json({ error: err.message, reply: { text: phrase('busy', lang), lang } });
    next(err);
  }
});

// POST /api/voice/explain — { session_id, walk_id, lang }: what to say about each task of the list just shown, one
// explanation per task in the person's language, for the task-by-task walk-through. Kept per language with the
// session, so going back, repeating or asking again costs nothing. Nothing about the tasks is changed.
router.post('/explain', authenticate, async (req, res, next) => {
  try {
    const b = req.body || {};
    const sessionId = uuidish(b.session_id);
    if (!sessionId) return res.status(400).json({ error: 'No conversation' });
    const row = (await db.query('SELECT focus FROM voice_sessions WHERE id = $1 AND user_id = $2', [sessionId, req.user.id])).rows[0];
    const w = row && row.focus && row.focus.walk;
    if (!w || (b.walk_id && w.id !== b.walk_id)) return res.status(404).json({ error: 'That list is no longer current' });
    const profile = await agent.loadProfile(req.user.id);
    const lang = normalizeLang(b.lang) || profile.lang || 'en'; // the language of the answer just given
    let segments = w.segments && w.segments[lang];
    if (!segments) {
      if (!configured()) return res.status(503).json({ error: 'The voice assistant is not switched on yet.', code: 'off' });
      segments = await explainTasks({ tasks: w.tasks, lang, today: w.today, chat: (o) => chatJSON(o) });
      if (!segments.fallback) await db.query(
        `UPDATE voice_sessions SET focus = jsonb_set(focus, '{walk,segments}', COALESCE(focus->'walk'->'segments', '{}'::jsonb) || $3::jsonb), updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND focus->'walk'->>'id' = $4`,
        [sessionId, req.user.id, JSON.stringify({ [lang]: segments }), w.id]
      );
    }
    res.json({ walk_id: w.id, lang, segments });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /api/voice/speak — { text, lang, slow? }: an answer (or one task's explanation, slower) as audio.
router.post('/speak', authenticate, async (req, res, next) => {
  try {
    const text = String(req.body.text || '').trim().slice(0, 3000);
    const lang = normalizeLang(req.body.lang) || 'en';
    if (!text) return res.status(400).json({ error: 'Nothing to say' });
    const profile = await agent.loadProfile(req.user.id);
    // `slow`: a task explained on its own in the walk-through, read slower than an ordinary answer.
    const rate = (Number(profile.speech_rate) || 1) * (req.body.slow === true || req.body.slow === 'true' ? 0.8 : 1);
    const spoken = await speech.speak(text, lang, { rate });
    if (!spoken) return res.status(204).end();
    res.set('Content-Type', spoken.mime).set('Cache-Control', 'no-store').send(spoken.audio);
  } catch (err) {
    next(err);
  }
});

// GET /api/voice/active?session_id= — the top three tasks to do now, worked out again from My Work's plan, as the
// cards to show (nothing is read aloud). The voice screen asks for it when any task changes (todo:changed), so a task
// finished, added or changed anywhere (To-Do, My Work, Review, another device) is replaced at once. With the
// conversation's id, "the first one" then means the first of the new three.
router.get('/active', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const sessionId = uuidish(req.query.session_id);
    const row = sessionId ? (await db.query('SELECT focus FROM voice_sessions WHERE id = $1 AND user_id = $2', [sessionId, req.user.id])).rows[0] : null;
    const focus = { ...((row && row.focus) || {}) };
    const ctx = { actor, focus, show: null, call: (method, path, body) => callApi(req.user.id, method, path, body) };
    await tools.refreshActive(ctx);
    if (row) {
      await db.query(
        `UPDATE voice_sessions SET focus = COALESCE(focus, '{}'::jsonb) || $3::jsonb, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
        [sessionId, req.user.id, JSON.stringify({ list: focus.list || [], active: true, ...(focus.dept ? { dept: focus.dept } : {}) })]
      );
    }
    res.json({ show: ctx.show });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.get('/history', authenticate, async (req, res, next) => {
  try {
    res.json({ actions: await agent.history(req.user.id, parseInt(req.query.limit, 10) || 30) });
  } catch (err) {
    next(err);
  }
});

// ---- read helpers for the assistant's tools (also fine for the app: only what the person may see) ----------

// GET /api/voice/internal/task-info?ids=1,2 — for the cards: each visible task's department, the unfinished tasks it
// waits for, how many unfinished tasks wait for it, and the names of those the person can see (what comes after it,
// so "what comes after the cement work?" is answered from the records, never guessed).
router.get('/internal/task-info', authenticate, async (req, res, next) => {
  try {
    const ids = String(req.query.ids || '').split(',').map((v) => parseInt(v, 10)).filter((v) => v > 0).slice(0, 40);
    if (!ids.length) return res.json({ tasks: [] });
    const { rows } = await db.query(
      `SELECT t.id, d.name AS department,
              (SELECT array_agg(p.title ORDER BY p.id) FROM todo_dependencies dd JOIN todos p ON p.id = dd.depends_on_id
                WHERE dd.todo_id = t.id AND NOT p.is_done) AS waits_for,
              (SELECT COUNT(*)::int FROM todo_dependencies dd JOIN todos w ON w.id = dd.todo_id
                WHERE dd.depends_on_id = t.id AND NOT w.is_done) AS holds_up,
              (SELECT array_agg(x.title ORDER BY x.id) FROM (
                 SELECT w.id, w.title FROM todo_dependencies dd JOIN todos w ON w.id = dd.todo_id
                  WHERE dd.depends_on_id = t.id AND NOT w.is_done
                    AND hierarchy_can_see($2, w.business_id, w.site_id, w.project_id)
                    AND (w.business_id IS NOT NULL OR w.created_by = $2 OR w.assignee_id = $2
                         OR EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = w.id AND m.user_id = $2))
                  ORDER BY w.id LIMIT 3) x) AS comes_after
         FROM todos t LEFT JOIN departments d ON d.id = hierarchy_task_department(t.id)
        WHERE t.id = ANY($1::int[]) AND hierarchy_can_see($2, t.business_id, t.site_id, t.project_id)`,
      [ids, req.user.id]
    );
    // The work category of each (utils/workCategory.js): from the tasks above it.
    const stored = await canStoreChoices();
    const up = (await db.query(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id, title FROM todos WHERE id = ANY($1::int[])
         UNION SELECT p.id, p.parent_id, p.title FROM todos p JOIN up ON p.id = up.parent_id)
       SELECT up.id, up.parent_id, up.title, ${stored ? 'w.category' : 'NULL'} AS chosen,
              EXISTS (SELECT 1 FROM todos c WHERE c.parent_id = up.id) AS has_steps
         FROM up ${stored ? 'LEFT JOIN task_work_categories w ON w.todo_id = up.id' : ''}`, [rows.map((r) => r.id)])).rows;
    const stand = up.filter((t) => t.has_steps).map((t) => ({ id: -t.id, parent_id: t.id, title: '' }));
    const categories = categorize([...up, ...stand]);
    res.json({ tasks: rows.map((r) => ({ category: categories.get(r.id)?.category || null, id: r.id, department: r.department || null, waits_for: r.waits_for || [], holds_up: r.holds_up || 0, comes_after: r.comes_after || [] })) });
  } catch (err) {
    next(err);
  }
});

// GET /api/voice/internal/tasks?words=&which=&person=
router.get('/internal/tasks', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const today = todayInAppZone();
    const params = [];
    const p = (v) => { params.push(v); return `$${params.length + 4}`; };
    const where = [];
    const personId = parseInt(req.query.person, 10) || null;
    // Added only when a filter uses it: a parameter the query never mentions has no type and Postgres refuses it.
    let meRef = null;
    // A question about a place ("pending in Hospital") is about everyone's work there, not only the speaker's.
    const kind = String(req.query.kind || '');
    const placeIds = String(req.query.ids || '').split(',').map((v) => parseInt(v, 10)).filter((v) => v > 0);
    const place = AREA_OF[kind] && placeIds.length ? kind : null;
    if (place) where.push(AREA_OF[place](p(placeIds)));
    const mineSql = () => {
      if (place && !personId) return 'TRUE';
      if (!meRef) meRef = p(personId || actor.id);
      return `(t.assignee_id = ${meRef} OR (t.assignee_id IS NULL AND EXISTS (SELECT 1 FROM todo_members vm WHERE vm.todo_id = t.id AND vm.user_id = ${meRef})))`;
    };
    const which = String(req.query.which || 'open');
    const words = String(req.query.words || '').toLowerCase().split(/\s+/).map((w) => w.trim()).filter((w) => w.length > 1).slice(0, 8);
    if (words.length) {
      const like = p(words.map((w) => `%${w}%`));
      where.push(`(t.title ILIKE ANY(${like}::text[]) OR t.notes ILIKE ANY(${like}::text[]))`);
    }
    const due = 'COALESCE(t.due_date, t.deadline_date)';
    switch (which) {
      case 'mine_first': break; // every task, finished ones of any age too, so each can be found by its name
      case 'all': where.push(mineSql()); break;
      case 'done': where.push(`t.is_done AND ${mineSql()}`); break;
      case 'overdue': where.push(`NOT t.is_done AND ${due} < ${p(today)}::date AND ${mineSql()}`); break;
      case 'today': where.push(`NOT t.is_done AND ${due} = ${p(today)}::date AND ${mineSql()}`); break;
      case 'tomorrow': where.push(`NOT t.is_done AND ${due} = ${p(today)}::date + 1 AND ${mineSql()}`); break;
      case 'this_week': where.push(`NOT t.is_done AND ${due} BETWEEN ${p(today)}::date AND ${p(today)}::date + 7 AND ${mineSql()}`); break;
      case 'blocked': where.push(`NOT t.is_done AND (t.status = 'blocked' OR EXISTS (SELECT 1 FROM todo_blockers vb WHERE vb.todo_id = t.id AND vb.resolved_at IS NULL)) AND ${mineSql()}`); break;
      case 'in_review': where.push(`NOT t.is_done AND t.status = 'in_review' AND ${mineSql()}`); break;
      case 'done_yesterday': where.push(`t.is_done AND (t.done_at AT TIME ZONE '${ZONE}')::date = ${p(today)}::date - 1 AND (t.business_id IS NOT NULL OR ${mineSql()})`); break;
      case 'done_today': where.push(`t.is_done AND (t.done_at AT TIME ZONE '${ZONE}')::date = ${p(today)}::date AND ${mineSql()}`); break;
      case 'done_recently': where.push(`t.is_done AND t.done_at > NOW() - INTERVAL '7 days' AND ${mineSql()}`); break;
      case 'high_priority': where.push(`NOT t.is_done AND t.priority IS NOT NULL AND t.priority <= 2 AND ${mineSql()}`); break;
      case 'similar_open': where.push(`NOT t.is_done AND t.created_at > NOW() - INTERVAL '30 days'`); break;
      case 'assigned_to_me': where.push(`NOT t.is_done AND t.assignee_id = ${p(personId || actor.id)} AND t.created_by IS DISTINCT FROM t.assignee_id`); break;
      case 'given_by_me': where.push(`NOT t.is_done AND t.created_by = ${p(actor.id)} AND t.assignee_id IS NOT NULL AND t.assignee_id <> ${p(actor.id)}`); break;
      default: where.push(`NOT t.is_done AND ${mineSql()}`);
    }
    const rows = await listTodos(actor.id, {
      actor, where: where.join(' AND ') || 'TRUE', params, ...(place ? { watching: 'any', dumped: 'any' } : {}),
      // A kind of task list ("today's", "pending", "assigned"...) comes in priority order; then by deadline.
      tail: `ORDER BY ${which === 'done' ? 't.done_at DESC NULLS LAST' : which === 'mine_first' ? `${mineSql()} DESC, ${due} NULLS LAST, t.priority` : `t.priority NULLS LAST, ${due} NULLS LAST`}, t.id DESC`,
    });
    const myId = personId || actor.id;
    // What each open task still waits for: its unfinished prerequisite tasks and open blockers (real records, so
    // a spoken explanation never has to guess what comes first).
    const ids = rows.filter((t) => !t.is_done).map((t) => t.id);
    const waits = new Map();
    if (ids.length) {
      const dep = await db.query(
        `SELECT d.todo_id, p.title FROM todo_dependencies d JOIN todos p ON p.id = d.depends_on_id
          WHERE d.todo_id = ANY($1::int[]) AND NOT p.is_done ORDER BY d.todo_id, p.id`, [ids]);
      const blk = await db.query(
        `SELECT b.todo_id, COALESCE(b.note, bu.name, b.blocked_by_name, bt.title) AS what FROM todo_blockers b
           LEFT JOIN users bu ON bu.id = b.blocked_by_user_id LEFT JOIN todos bt ON bt.id = b.blocked_by_todo_id
          WHERE b.todo_id = ANY($1::int[]) AND b.resolved_at IS NULL ORDER BY b.id`, [ids]);
      for (const r of [...dep.rows.map((x) => [x.todo_id, x.title]), ...blk.rows.map((x) => [x.todo_id, x.what])]) {
        if (r[1]) waits.set(r[0], [...(waits.get(r[0]) || []), r[1]].slice(0, 3));
      }
    }
    res.json({
      total: rows.length,
      tasks: rows.map((t) => ({
        id: t.id, title: t.title, status: t.status, is_done: !!t.is_done, due_date: t.due_date, due_time: t.due_time,
        deadline_date: t.deadline_date, priority: t.priority, assignee_name: t.assignee_name || null,
        business_name: t.business_name || null, dep_state: t.dep_state || null, mine: t.assignee_id === myId,
        assignee_id: t.assignee_id || null, created_by: t.created_by || null, created_at: t.created_at || null,
        given_by: t.assigned_by_name || t.created_by_name || null, needs_review: !!t.needs_review,
        notes: t.notes ? String(t.notes).slice(0, 280) : null, waits_for: waits.get(t.id) || [],
      })),
    });
  } catch (err) {
    next(err);
  }
});

// Every task and step (any depth) of a place.
const under = (start) => `t.id IN (WITH RECURSIVE w AS (${start} UNION SELECT c.id FROM todos c JOIN w ON c.parent_id = w.id) SELECT id FROM w)`;
const AREA_OF = {
  business: (p) => `t.business_id = ANY(${p}::int[])`,
  department: (p) => `t.business_id IS NOT NULL AND hierarchy_task_department(t.id) = ANY(${p}::int[])`,
  goal: (p) => under(`SELECT todo_id AS id FROM goal_tasks WHERE goal_id = ANY(${p}::int[])`),
  board: (p) => under(`SELECT id FROM todos WHERE board_id = ANY(${p}::int[])`),
  category: (p) => under(`SELECT id FROM todos WHERE id = ANY(${p}::int[])`),
};

// GET /api/voice/internal/places — the names a question can be about ("what is pending in Hospital?"): companies,
// departments, active goals, the boards the person can open and work categories (open top-level company tasks with
// steps, e.g. "HVAC"). Only names; the tasks themselves are always read through the app's own visibility rules.
router.get('/internal/places', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const [businesses, departments, goals, categories, boards] = await Promise.all([
      db.query('SELECT id, name FROM businesses ORDER BY name'),
      db.query(
        `SELECT d.id, d.name, d.business_id FROM departments d LEFT JOIN sites s ON s.id = d.site_id
          WHERE d.archived_at IS NULL AND s.archived_at IS NULL ORDER BY d.name`
      ),
      db.query(
        `SELECT id, title AS name, department_id, business_id FROM goals
          WHERE status = 'active' AND (scope <> 'personal' OR owner_id = $1) ORDER BY id`, [actor.id]
      ),
      db.query(
        `SELECT t.id, t.title AS name FROM todos t
          WHERE t.parent_id IS NULL AND NOT t.is_done AND t.business_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM todos c WHERE c.parent_id = t.id)
            AND hierarchy_can_see($1, t.business_id, t.site_id, t.project_id)
          ORDER BY t.updated_at DESC`, [actor.id]
      ),
      boardsFor(actor).catch(() => []),
    ]);
    res.json({
      businesses: businesses.rows,
      departments: departments.rows,
      goals: goals.rows,
      categories: categories.rows,
      boards: boards.map((b) => ({ id: b.id, name: b.name, kind: b.kind || null, business_id: b.business_id || null })),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/voice/internal/scope-roots?kind=department&ids=4 — the open top-level tasks of a place (with a goal or a
// work category, the tasks themselves): what the department plan (GET /departments/plan) ranks, steps included.
const ROOTS = {
  business: 't.business_id = ANY($1::int[]) AND t.parent_id IS NULL',
  department: `t.parent_id IS NULL AND t.business_id IN (SELECT business_id FROM departments WHERE id = ANY($1::int[]))
               AND hierarchy_task_department(t.id) = ANY($1::int[])`,
  goal: 't.id IN (SELECT todo_id FROM goal_tasks WHERE goal_id = ANY($1::int[]))',
  board: 't.board_id = ANY($1::int[]) AND t.parent_id IS NULL',
  category: 't.id = ANY($1::int[])',
};
router.get('/internal/scope-roots', authenticate, async (req, res, next) => {
  try {
    const where = ROOTS[String(req.query.kind || '')];
    const ids = String(req.query.ids || '').split(',').map((v) => parseInt(v, 10)).filter((v) => v > 0);
    if (!where || !ids.length) return res.json({ roots: [] });
    const { rows } = await db.query(
      `SELECT t.id FROM todos t WHERE ${where} AND NOT t.is_done
        ORDER BY t.priority NULLS LAST, COALESCE(t.due_date, t.deadline_date) NULLS LAST, t.id`, [ids]
    );
    res.json({ roots: rows.map((r) => r.id) });
  } catch (err) {
    next(err);
  }
});

// GET /api/voice/internal/task-rows?ids=1,2 — those tasks as the app lists them (only the ones the person may see),
// with the name of the task a step belongs to.
router.get('/internal/task-rows', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const ids = String(req.query.ids || '').split(',').map((v) => parseInt(v, 10)).filter((v) => v > 0);
    if (!ids.length) return res.json({ tasks: [] });
    const rows = await listTodos(actor.id, { actor, watching: 'any', where: 't.id = ANY($5::int[])', params: [ids] });
    const parentIds = [...new Set(rows.map((t) => t.parent_id).filter(Boolean))];
    const parents = parentIds.length ? new Map((await db.query('SELECT id, title FROM todos WHERE id = ANY($1::int[])', [parentIds])).rows.map((r) => [r.id, r.title])) : new Map();
    res.json({ tasks: rows.map((t) => ({ ...t, parent_title: t.parent_id ? parents.get(t.parent_id) || null : null })) });
  } catch (err) {
    next(err);
  }
});

// GET /api/voice/internal/companies  the companies the person is part of
router.get('/internal/companies', authenticate, async (req, res, next) => {
  try {
    const rows = (await db.query(
      `SELECT b.id, b.name FROM user_businesses ub JOIN businesses b ON b.id = ub.business_id WHERE ub.user_id = $1 ORDER BY b.name`, [req.user.id]
    )).rows;
    res.json({ companies: rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/voice/internal/people?q=  colleagues by name (the same people the app's directory lists)
router.get('/internal/people', authenticate, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (!q) return res.json({ people: [] });
    const first = q.split(/\s+/)[0];
    const rows = (await db.query(
      `SELECT u.id, u.name, u.username,
              (SELECT b.name FROM user_businesses ub JOIN businesses b ON b.id = ub.business_id WHERE ub.user_id = u.id ORDER BY ub.business_id LIMIT 1) AS company
         FROM users u
        WHERE u.status <> 'inactive' AND (u.name ILIKE $1 OR u.username ILIKE $1 OR u.name ILIKE $2)
        ORDER BY (LOWER(u.name) = LOWER($3) OR LOWER(u.username) = LOWER($3)) DESC, u.name LIMIT 8`,
      [`%${q}%`, `${first}%`, q]
    )).rows;
    res.json({ people: rows });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
