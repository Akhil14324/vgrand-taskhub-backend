/**
 * Meetings (table meetings, migration 083): each is an event with a Google Meet link on the company account's
 * calendar. Google sends the invitations; TaskHub keeps the record and shows it on the task or project.
 */
const crypto = require('crypto');
const db = require('../db');
const { loadActor } = require('../utils/org');
const { notify } = require('../utils/notify');
const { sanitizeText } = require('../middleware/sanitize');
const { APP_TIMEZONE } = require('../utils/recurrence');
const { GoogleError } = require('../utils/google');
const rules = require('../utils/meetings');
const googleAccount = require('./googleAccount');
const { getTodoFor, listTodos } = require('./todoQueries');
const { boardFor } = require('./boards');
const { logEvent } = require('./todoTimeline');
const { announce } = require('./realtime');

const NOTHING = { view: false, schedule: false, manage: false };
const LINK_WAITS = 5;

const real = {
  db, notify, logEvent, announce, getTodoFor, listTodos, boardFor, loadActor,
  google: googleAccount, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

class MeetingError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The signed-in person as meetings see them. */
async function viewerOf(userId, d = real) {
  const actor = await d.loadActor(userId);
  if (!actor) throw new MeetingError(401, 'User no longer exists');
  const row = (await d.db.query('SELECT email FROM users WHERE id = $1', [userId])).rows[0];
  return { actor, userId: actor.id, email: row?.email || null, isAdmin: actor.can('manage_meetings') };
}

/** What this person may do with the task and project a meeting belongs to. */
async function contextOf(meeting, viewer, d = real, cache = new Map()) {
  const found = { ...NOTHING, task: null, board: null };
  const add = (o) => { for (const k of Object.keys(NOTHING)) found[k] = found[k] || o[k]; };
  if (meeting.task_id) {
    const key = `t${meeting.task_id}`;
    if (!cache.has(key)) cache.set(key, await d.getTodoFor(meeting.task_id, viewer.userId, viewer.actor));
    found.task = cache.get(key);
    add(rules.onTask(found.task));
  }
  if (meeting.project_id) {
    const key = `b${meeting.project_id}`;
    if (!cache.has(key)) cache.set(key, await d.boardFor(meeting.project_id, viewer.actor));
    found.board = cache.get(key);
    // A task's meeting follows the task; the project's own rights count when the meeting is the project's.
    if (!meeting.task_id) add(rules.onBoard(found.board?.access));
  }
  return found;
}

/** A meeting as the app gets it. `users` maps participant ids to names. */
function shown(row, viewer, on, users) {
  const access = rules.meetingAccess(row, viewer, on);
  const known = new Set((row.participant_ids || []).map((id) => users.get(id)?.email).filter(Boolean));
  const ended = new Date(row.scheduled_end) < new Date();
  return {
    meeting_id: row.meeting_id,
    task_id: row.task_id,
    project_id: row.project_id,
    task_title: on.task?.title || null,
    project_name: on.board?.board?.name || null,
    organizer_email: row.organizer_email,
    meeting_title: row.meeting_title,
    meeting_description: row.meeting_description,
    participants: (row.participant_ids || []).map((id) => ({ user_id: id, name: users.get(id)?.name || 'Someone' })),
    // Outside addresses and the full list only for those invited, the creator and administrators.
    participant_emails: access.seeEmails ? row.participant_emails : [],
    external_emails: access.seeEmails ? (row.participant_emails || []).filter((e) => !known.has(e)) : [],
    meeting_url: row.meeting_status === 'scheduled' ? row.meeting_url : null,
    scheduled_start: row.scheduled_start,
    scheduled_end: row.scheduled_end,
    meeting_status: row.meeting_status,
    ended,
    created_by: row.created_by,
    created_by_name: users.get(row.created_by)?.name || null,
    created_at: row.created_at,
    can_manage: access.manage && row.meeting_status === 'scheduled' && !ended,
  };
}

async function peopleOf(rows, d) {
  const ids = [...new Set(rows.flatMap((r) => [r.created_by, ...(r.participant_ids || [])]).filter(Boolean))];
  if (!ids.length) return new Map();
  const found = (await d.db.query('SELECT id, name, lower(email) AS email FROM users WHERE id = ANY($1::int[])', [ids])).rows;
  return new Map(found.map((u) => [u.id, u]));
}

const present = async (row, viewer, d = real) => shown(row, viewer, await contextOf(row, viewer, d), await peopleOf([row], d));

/**
 * The meetings this person may see. { task_id } or { project_id } for one task or project; otherwise all of theirs,
 * `when` = 'upcoming' (default) or 'past'. Cancelled ones are included so people can see what was called off.
 */
async function list(viewer, query = {}, d = real) {
  const where = [`m.meeting_status IN ('scheduled', 'cancelled')`];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
  const taskId = parseInt(query.task_id, 10);
  const projectId = parseInt(query.project_id, 10);
  if (taskId) add('m.task_id = ?', taskId);
  if (projectId) add('m.project_id = ?', projectId);
  const past = query.when === 'past';
  if (!taskId && !projectId) where.push(past ? 'm.scheduled_end < NOW()' : 'm.scheduled_end >= NOW()');
  const rows = (await d.db.query(
    `SELECT m.* FROM meetings m WHERE ${where.join(' AND ')} ORDER BY m.scheduled_start ${past || taskId || projectId ? 'DESC' : 'ASC'} LIMIT 300`, params
  )).rows;
  const users = await peopleOf(rows, d);
  const cache = new Map();
  const out = [];
  for (const row of rows) {
    const on = await contextOf(row, viewer, d, cache);
    if (rules.meetingAccess(row, viewer, on).view) out.push(shown(row, viewer, on, users));
  }
  return out;
}

/** The task or project a new meeting is for, and that this person may schedule on it. */
async function placeFor(viewer, body, d) {
  const taskId = parseInt(body.task_id, 10) || null;
  const projectId = parseInt(body.project_id, 10) || null;
  if (taskId) {
    const todo = await d.getTodoFor(taskId, viewer.userId, viewer.actor);
    if (!todo) throw new MeetingError(404, 'Task not found');
    if (!viewer.isAdmin && !rules.onTask(todo).schedule) throw new MeetingError(403, 'Only people who work on this task can schedule a meeting for it');
    return { taskId, projectId: todo.board_id || null, about: todo.title };
  }
  if (projectId) {
    const found = await d.boardFor(projectId, viewer.actor);
    if (!found) throw new MeetingError(404, 'Project not found');
    if (!viewer.isAdmin && !rules.onBoard(found.access).schedule) throw new MeetingError(403, 'Only people who work on this project can schedule a meeting for it');
    return { taskId: null, projectId, about: found.board.name };
  }
  throw new MeetingError(400, 'Choose the task or project the meeting is for');
}

/** The chosen TaskHub people who are active: { id, email }. */
async function invited(ids, d) {
  if (!ids.length) return [];
  return (await d.db.query(`SELECT id, name, lower(email) AS email FROM users WHERE id = ANY($1::int[]) AND status <> 'inactive'`, [ids])).rows;
}

/** Google makes the conference a moment after the event: wait for the address. */
async function linkOf(event, d) {
  let current = event;
  for (let i = 0; i < LINK_WAITS; i += 1) {
    const url = rules.meetUrlOf(current);
    if (url) return url;
    if (current?.conferenceData?.createRequest?.status?.statusCode === 'failure') break;
    await d.sleep(800);
    current = (await d.google.calendar('GET', `/calendars/primary/events/${encodeURIComponent(event.id)}`)).data;
  }
  return null;
}

const eventPath = (id) => `/calendars/primary/events/${encodeURIComponent(id)}`;

async function tell(meeting, viewer, people, type, title, d) {
  const ids = people.filter((id) => id !== viewer.userId);
  if (!ids.length) return;
  await d.notify(ids, {
    type,
    title: `${viewer.actor.name} ${title}`,
    body: meeting.meeting_title,
    data: { meetingId: meeting.meeting_id, todoId: meeting.task_id || undefined, screen: meeting.task_id ? undefined : 'Meetings' },
  });
}

async function follow(meeting, viewer, note, d) {
  if (!meeting.task_id) return;
  try {
    await d.logEvent({ todoId: meeting.task_id, userId: viewer.userId, subjectId: viewer.userId, kind: 'meeting', to: meeting.meeting_title, note });
    await d.announce(meeting.task_id);
  } catch (err) {
    console.warn('[meetings] task timeline not updated:', err.message);
  }
}

/** Schedules a meeting: the record first, then the Google event; no record is left saying "scheduled" without a link. */
async function create(viewer, body, d = real) {
  const key = String(body.request_key || '').slice(0, 80) || null;
  if (key) {
    const again = (await d.db.query('SELECT * FROM meetings WHERE created_by = $1 AND request_key = $2', [viewer.userId, key])).rows[0];
    if (again?.meeting_status === 'scheduled') return { meeting: await present(again, viewer, d), repeated: true };
    if (again?.meeting_status === 'creating') throw new MeetingError(409, 'This meeting is already being created');
  }
  const place = await placeFor(viewer, body, d);
  const read = rules.readInput(body, { fallbackTitle: `Meeting: ${place.about}`, clean: (s) => sanitizeText(s, 4000) || '' });
  if (read.error) throw new MeetingError(400, read.error);
  const v = read.value;
  const { email: organizer } = await d.google.accessToken();

  const people = await invited(v.ids, d);
  const attendees = rules.inviteList(organizer, v.emails || [], people.map((p) => p.email), viewer.email);
  const eventId = `th${crypto.randomBytes(16).toString('hex')}`;
  let row;
  try {
    row = (await d.db.query(
      `INSERT INTO meetings (task_id, project_id, organizer_email, meeting_title, meeting_description, participant_emails, participant_ids,
                             google_event_id, scheduled_start, scheduled_end, created_by, request_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (created_by, request_key) DO UPDATE SET google_event_id = EXCLUDED.google_event_id, meeting_status = 'creating',
         meeting_title = EXCLUDED.meeting_title, meeting_description = EXCLUDED.meeting_description, participant_emails = EXCLUDED.participant_emails,
         participant_ids = EXCLUDED.participant_ids, scheduled_start = EXCLUDED.scheduled_start, scheduled_end = EXCLUDED.scheduled_end, updated_at = NOW()
       WHERE meetings.meeting_status = 'failed'
       RETURNING *`,
      [place.taskId, place.projectId, organizer, v.title, v.description, attendees, people.map((p) => p.id), eventId, v.start, v.end, viewer.userId, key]
    )).rows[0];
  } catch (err) {
    if (err.code === '23505') throw new MeetingError(409, 'This meeting is already being created');
    throw err;
  }
  if (!row) throw new MeetingError(409, 'This meeting is already being created');

  let url;
  try {
    const sent = await d.google.calendar('POST', '/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all', rules.eventBody({
      eventId, ...v, attendees, scheduledBy: viewer.actor.name, about: place.about, timeZone: APP_TIMEZONE,
    }, { create: true }));
    // 409: a repeat of a request that did arrive.
    const event = sent.status === 409 ? (await d.google.calendar('GET', eventPath(eventId))).data : sent.data;
    if (sent.status >= 400 && sent.status !== 409) throw new GoogleError('Google could not create the meeting.');
    url = await linkOf(event, d);
    if (!url) throw new GoogleError('Google did not make a Meet link. Check that Google Meet is switched on for the company account.', { code: 'google_no_meet' });
  } catch (err) {
    // Nothing half-made stays: the event is removed (which also withdraws invitations) and the record marked failed.
    await d.google.calendar('DELETE', `${eventPath(eventId)}?sendUpdates=all`).catch((e) => console.warn('[meetings] could not remove the unfinished event:', e.message));
    await d.db.query(`UPDATE meetings SET meeting_status = 'failed', updated_at = NOW() WHERE meeting_id = $1`, [row.meeting_id]);
    throw err;
  }
  row = (await d.db.query(
    `UPDATE meetings SET meeting_url = $2, meeting_status = 'scheduled', updated_at = NOW() WHERE meeting_id = $1 RETURNING *`, [row.meeting_id, url]
  )).rows[0];
  await follow(row, viewer, 'Meeting scheduled', d);
  await tell(row, viewer, row.participant_ids, 'meeting_invite', 'invited you to a meeting', d);
  return { meeting: await present(row, viewer, d), without_email: people.filter((p) => !p.email).map((p) => p.name) };
}

/** The record and the person's rights on it, or 404 when they may not see it. */
async function find(viewer, id, d) {
  const row = (await d.db.query(`SELECT * FROM meetings WHERE meeting_id = $1 AND meeting_status IN ('scheduled', 'cancelled')`, [parseInt(id, 10) || 0])).rows[0];
  const on = row ? await contextOf(row, viewer, d) : null;
  const access = row ? rules.meetingAccess(row, viewer, on) : null;
  if (!row || !access.view) throw new MeetingError(404, 'Meeting not found');
  return { row, on, access };
}

/** Only the account that made an event can change it. */
async function sameOrganizer(row, d) {
  const { email } = await d.google.accessToken();
  if (email !== row.organizer_email) {
    throw new MeetingError(409, `This meeting was made with ${row.organizer_email}. Change it in that Google account.`, 'google_other_account');
  }
  return email;
}

async function markCancelled(row, d) {
  return (await d.db.query(`UPDATE meetings SET meeting_status = 'cancelled', updated_at = NOW() WHERE meeting_id = $1 RETURNING *`, [row.meeting_id])).rows[0];
}

/**
 * One meeting. With `refresh`, Google is asked first: a meeting moved, renamed or deleted in Google Calendar is brought
 * up to date here, and the creator and administrators also get who has answered.
 */
async function get(viewer, id, { refresh = false } = {}, d = real) {
  let { row, access } = await find(viewer, id, d);
  let responses = null;
  if (refresh && row.meeting_status === 'scheduled') {
    await sameOrganizer(row, d);
    const res = await d.google.calendar('GET', eventPath(row.google_event_id));
    if (res.status === 404 || res.status === 410 || res.data.status === 'cancelled') row = await markCancelled(row, d);
    else if (res.data.start?.dateTime) {
      row = (await d.db.query(
        `UPDATE meetings SET meeting_title = $2, scheduled_start = $3, scheduled_end = $4, meeting_url = $5, updated_at = NOW() WHERE meeting_id = $1 RETURNING *`,
        [row.meeting_id, String(res.data.summary || row.meeting_title).slice(0, 200), res.data.start.dateTime, res.data.end.dateTime, rules.meetUrlOf(res.data) || row.meeting_url]
      )).rows[0];
      if (access.manage) responses = (res.data.attendees || []).map((a) => ({ email: a.email, response: a.responseStatus }));
    }
  }
  return { meeting: await present(row, viewer, d), responses };
}

/** Changes title, description, time or people; Google tells the guests. */
async function update(viewer, id, body, d = real) {
  const { row, access } = await find(viewer, id, d);
  if (!access.manage) throw new MeetingError(403, 'Only the person who scheduled it, someone who manages the task or an administrator can change it');
  if (row.meeting_status !== 'scheduled') throw new MeetingError(409, 'This meeting was cancelled');
  const read = rules.readInput(body, { before: row, clean: (s) => sanitizeText(s, 4000) || '' });
  if (read.error) throw new MeetingError(400, read.error);
  const v = read.value;
  const organizer = await sameOrganizer(row, d);

  const before = await invited(row.participant_ids || [], d);
  const known = new Set(before.map((p) => p.email).filter(Boolean));
  const creator = (await invited([row.created_by].filter(Boolean), d))[0]?.email;
  const outside = v.emails || (row.participant_emails || []).filter((e) => !known.has(e) && e !== creator);
  const people = await invited(v.ids, d);
  const attendees = rules.inviteList(organizer, outside, people.map((p) => p.email), creator);
  const about = row.task_id
    ? (await d.db.query('SELECT title FROM todos WHERE id = $1', [row.task_id])).rows[0]?.title
    : (await d.db.query('SELECT name FROM boards WHERE id = $1', [row.project_id])).rows[0]?.name;
  const scheduledBy = (await d.db.query('SELECT name FROM users WHERE id = $1', [row.created_by])).rows[0]?.name || viewer.actor.name;

  const res = await d.google.calendar('PATCH', `${eventPath(row.google_event_id)}?sendUpdates=all`, rules.eventBody({
    ...v, attendees, scheduledBy, about, timeZone: APP_TIMEZONE,
  }));
  if (res.status === 404 || res.status === 410) {
    await markCancelled(row, d);
    throw new MeetingError(409, 'This meeting was deleted in Google Calendar, so it is now marked cancelled');
  }
  if (res.status >= 400) throw new GoogleError('Google could not change the meeting.');
  const saved = (await d.db.query(
    `UPDATE meetings SET meeting_title = $2, meeting_description = $3, participant_emails = $4, participant_ids = $5,
            scheduled_start = $6, scheduled_end = $7, updated_at = NOW() WHERE meeting_id = $1 RETURNING *`,
    [row.meeting_id, v.title, v.description, attendees, people.map((p) => p.id), v.start, v.end]
  )).rows[0];
  await follow(saved, viewer, 'Meeting changed', d);
  const added = saved.participant_ids.filter((x) => !(row.participant_ids || []).includes(x));
  await tell(saved, viewer, added, 'meeting_invite', 'invited you to a meeting', d);
  await tell(saved, viewer, saved.participant_ids.filter((x) => !added.includes(x)), 'meeting_changed', 'changed a meeting', d);
  return { meeting: await present(saved, viewer, d) };
}

/** Cancels: the event is deleted on the company calendar (Google tells the guests) and the record kept. */
async function cancel(viewer, id, d = real) {
  const { row, access } = await find(viewer, id, d);
  if (!access.manage) throw new MeetingError(403, 'Only the person who scheduled it, someone who manages the task or an administrator can cancel it');
  if (row.meeting_status === 'cancelled') return { meeting: await present(row, viewer, d) };
  await sameOrganizer(row, d);
  const res = await d.google.calendar('DELETE', `${eventPath(row.google_event_id)}?sendUpdates=all`);
  if (res.status >= 400 && res.status !== 404 && res.status !== 410) throw new GoogleError('Google could not cancel the meeting.');
  const saved = await markCancelled(row, d);
  await follow(saved, viewer, 'Meeting cancelled', d);
  await tell(saved, viewer, saved.participant_ids, 'meeting_cancelled', 'cancelled a meeting', d);
  return { meeting: await present(saved, viewer, d) };
}

module.exports = { MeetingError, viewerOf, list, get, create, update, cancel, real };
