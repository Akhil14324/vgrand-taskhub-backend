/** The rules of meetings: what a request may hold, what goes to Google, and who may do what. Pure; unit-tested. */

const MINUTE = 60 * 1000;
const MAX_PEOPLE = 50;
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;

const cleanEmail = (v) => {
  const s = String(v || '').trim().toLowerCase();
  return s.length <= 254 && EMAIL.test(s) ? s : null;
};

const bad = (error) => ({ error });

/**
 * The fields of a new or changed meeting. `body`: { title?, description?, starts_at?, minutes?, participant_ids?,
 * participant_emails? }; `before` the meeting being changed. Returns { error } or { value }.
 */
function readInput(body, { now = new Date(), before = null, fallbackTitle = 'Meeting', clean = (s) => String(s ?? '').trim() } = {}) {
  const has = (k) => body[k] !== undefined && body[k] !== null;

  const title = has('title') ? clean(body.title).slice(0, 200) : before?.meeting_title || '';
  if (before && !title) return bad('Give the meeting a title');

  const description = has('description') ? clean(body.description).slice(0, 4000) : before?.meeting_description || '';

  let start = before ? new Date(before.scheduled_start) : new Date(now);
  if (has('starts_at') && body.starts_at !== '') start = new Date(body.starts_at);
  if (Number.isNaN(start.getTime())) return bad('That date or time is not valid');
  const moved = !before || start.getTime() !== new Date(before.scheduled_start).getTime();
  if (moved && start.getTime() < now.getTime() - 15 * MINUTE) return bad('That time has already passed');
  if (start.getTime() > now.getTime() + 366 * 24 * 60 * MINUTE) return bad('Choose a date within the next year');

  const length = before ? Math.round((new Date(before.scheduled_end) - new Date(before.scheduled_start)) / MINUTE) : 30;
  const minutes = has('minutes') ? Number(body.minutes) : length;
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) return bad('A meeting lasts between 5 minutes and 24 hours');

  let ids = before ? before.participant_ids || [] : [];
  if (has('participant_ids')) {
    if (!Array.isArray(body.participant_ids)) return bad('Participants are not valid');
    ids = [...new Set(body.participant_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  }
  let emails = null; // null: keep the outside addresses as they are
  if (has('participant_emails')) {
    if (!Array.isArray(body.participant_emails)) return bad('Participants are not valid');
    const wrong = body.participant_emails.find((e) => !cleanEmail(e));
    if (wrong !== undefined) return bad(`“${String(wrong).slice(0, 80)}” is not an e-mail address`);
    emails = [...new Set(body.participant_emails.map(cleanEmail))];
  }
  if (ids.length + (emails?.length || 0) > MAX_PEOPLE) return bad(`Invite up to ${MAX_PEOPLE} people`);

  return {
    value: {
      title: title || fallbackTitle.slice(0, 200), description, start, end: new Date(start.getTime() + minutes * MINUTE), ids, emails,
    },
  };
}

/** Everyone to invite: the outside addresses and the TaskHub people's addresses, once each, never the organiser. */
function inviteList(organizer, ...groups) {
  const all = groups.flat().map(cleanEmail).filter(Boolean);
  return [...new Set(all)].filter((e) => e !== String(organizer).toLowerCase());
}

/** The Calendar event. `eventId` is ours, so creating it twice cannot make two events. */
function eventBody({ eventId, title, description, start, end, attendees, scheduledBy, about, timeZone }, { create = false } = {}) {
  const notes = [description, [about ? `About: ${about}` : '', `Scheduled in TaskHub by ${scheduledBy}.`].filter(Boolean).join('\n')]
    .filter(Boolean).join('\n\n');
  return {
    summary: title,
    description: notes,
    start: { dateTime: start.toISOString(), timeZone },
    end: { dateTime: end.toISOString(), timeZone },
    attendees: attendees.map((email) => ({ email })),
    guestsCanModify: false,
    ...(create ? { id: eventId, conferenceData: { createRequest: { requestId: eventId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
  };
}

/** The Meet address of a Calendar event, or null. Only Google's own address is accepted. */
function meetUrlOf(event) {
  const url = event?.hangoutLink || event?.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri;
  return typeof url === 'string' && url.startsWith('https://meet.google.com/') ? url : null;
}

/**
 * Who may do what with a meeting. `on`: what the person may do with the task or project it belongs to
 * ({ view, schedule, manage }), all false when they cannot see it.
 */
function meetingAccess(meeting, { userId, email, isAdmin }, on) {
  const mine = meeting.created_by === userId;
  const invited = (meeting.participant_ids || []).includes(userId) || (!!email && (meeting.participant_emails || []).includes(String(email).toLowerCase()));
  return {
    view: isAdmin || mine || invited || !!on.view,
    manage: isAdmin || mine || !!on.manage,
    seeEmails: isAdmin || mine || invited,
  };
}

/** What a task or project allows, from the app's own permissions. */
const onTask = (todo) => ({
  view: !!todo,
  schedule: !!todo && !!(todo.permissions?.can_edit || todo.permissions?.can_change_status),
  manage: !!todo?.permissions?.can_edit,
});
const onBoard = (access) => ({ view: !!access?.view, schedule: !!access?.add, manage: !!access?.manage });

module.exports = { MAX_PEOPLE, cleanEmail, readInput, inviteList, eventBody, meetUrlOf, meetingAccess, onTask, onBoard };
