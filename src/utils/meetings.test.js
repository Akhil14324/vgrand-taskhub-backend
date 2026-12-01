const test = require('node:test');
const assert = require('node:assert');
const { googleConfig, seal, open, authUrl, accountProblem } = require('./google');
const { readInput, inviteList, eventBody, meetUrlOf, meetingAccess, onTask, onBoard } = require('./meetings');

const env = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', GOOGLE_ALLOWED_ACCOUNT: 'Meet@Company.example', GOOGLE_TOKEN_KEY: 'x'.repeat(32), RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.app' };
const now = new Date('2026-11-30T10:00:00Z');

test('settings: what is missing is named; the callback address follows the server', () => {
  assert.strictEqual(googleConfig({}).ready, false);
  assert.strictEqual(googleConfig({}).missing.length, 5);
  const c = googleConfig(env);
  assert.ok(c.ready);
  assert.strictEqual(c.allowedAccount, 'meet@company.example');
  assert.strictEqual(c.redirectUri, 'https://app.up.railway.app/api/google/oauth/callback');
  assert.strictEqual(googleConfig({ ...env, GOOGLE_TOKEN_KEY: 'short' }).ready, false);
});

test('the stored token is encrypted and tamper-evident', () => {
  const sealed = seal('1//refresh', env.GOOGLE_TOKEN_KEY);
  assert.ok(!sealed.includes('refresh'));
  assert.strictEqual(open(sealed, env.GOOGLE_TOKEN_KEY), '1//refresh');
  assert.notStrictEqual(seal('1//refresh', env.GOOGLE_TOKEN_KEY), sealed);
  assert.throws(() => open(sealed, 'y'.repeat(32)));
  assert.throws(() => open(`${sealed.slice(0, -2)}AA`, env.GOOGLE_TOKEN_KEY));
});

test('sign-in asks for lasting calendar access for the company account', () => {
  const url = new URL(authUrl(googleConfig(env), 'abc'));
  assert.strictEqual(url.origin, 'https://accounts.google.com');
  assert.strictEqual(url.searchParams.get('access_type'), 'offline');
  assert.strictEqual(url.searchParams.get('prompt'), 'consent');
  assert.strictEqual(url.searchParams.get('state'), 'abc');
  assert.strictEqual(url.searchParams.get('hd'), 'company.example');
  assert.strictEqual(url.searchParams.get('scope'), 'openid email https://www.googleapis.com/auth/calendar.events');
  assert.ok(!url.toString().includes('client_secret'));
});

test('a Gmail address named as the company account may be connected, and only that one', () => {
  const c = googleConfig({ ...env, GOOGLE_ALLOWED_ACCOUNT: 'Company.Meetings@gmail.com' });
  assert.strictEqual(accountProblem({ email: 'company.meetings@gmail.com', email_verified: true }, c), null);
  assert.match(accountProblem({ email: 'someone.else@gmail.com', email_verified: true }, c), /not the company account/);
  assert.match(accountProblem({ email: 'company.meetings@gmail.com', email_verified: false }, c), /not verified/);
  assert.strictEqual(new URL(authUrl(c, 's')).searchParams.get('hd'), null);
  assert.strictEqual(new URL(authUrl(c, 's')).searchParams.get('login_hint'), 'company.meetings@gmail.com');
});

test('a company-domain address has to be its Workspace account', () => {
  const c = googleConfig(env);
  assert.strictEqual(accountProblem({ email: 'meet@company.example', email_verified: true, hd: 'company.example' }, c), null);
  assert.match(accountProblem({ email: 'someone@company.example', email_verified: true, hd: 'company.example' }, c), /not the company account/);
  assert.match(accountProblem({ email: 'meet@company.example', email_verified: true }, c), /personal Google account/);
  assert.match(accountProblem({ email: 'meet@company.example', email_verified: false, hd: 'x' }, c), /not verified/);
});

test('a new meeting: defaults, time and length checks, people', () => {
  const { value } = readInput({}, { now, fallbackTitle: 'Meeting: Report' });
  assert.deepStrictEqual([value.title, value.start.toISOString(), value.end - value.start], ['Meeting: Report', now.toISOString(), 30 * 60000]);
  assert.match(readInput({ starts_at: 'nonsense' }, { now }).error, /not valid/);
  assert.match(readInput({ starts_at: '2026-11-29T10:00:00Z' }, { now }).error, /passed/);
  assert.match(readInput({ starts_at: '2028-01-01T00:00:00Z' }, { now }).error, /year/);
  for (const minutes of [0, 4, 1441, 2.5, 'x']) assert.match(readInput({ minutes }, { now }).error, /between/);
  assert.match(readInput({ participant_emails: ['a@b.co', 'not-an-address'] }, { now }).error, /not an e-mail/);
  assert.match(readInput({ participant_ids: Array.from({ length: 51 }, (_, i) => i + 1) }, { now }).error, /50/);
  const people = readInput({ participant_ids: [3, 3, '4', -1], participant_emails: ['A@B.co', 'a@b.co'] }, { now }).value;
  assert.deepStrictEqual([people.ids, people.emails], [[3, 4], ['a@b.co']]);
});

test('changing a meeting keeps what is not sent, even after it has started', () => {
  const before = { meeting_title: 'Review', meeting_description: 'd', scheduled_start: '2026-11-30T09:00:00Z', scheduled_end: '2026-11-30T10:30:00Z', participant_ids: [2] };
  const { value } = readInput({ title: 'Review 2' }, { now, before });
  assert.deepStrictEqual([value.title, value.description, value.end - value.start, value.ids, value.emails], ['Review 2', 'd', 90 * 60000, [2], null]);
  assert.match(readInput({ title: ' ' }, { now, before }).error, /title/);
  assert.match(readInput({ starts_at: '2026-11-30T08:00:00Z' }, { now, before }).error, /passed/);
});

test('invitations go once to each address, never to the organiser', () => {
  assert.deepStrictEqual(inviteList('meet@company.example', ['A@x.com', 'meet@company.example'], ['a@x.com', null, 'bad', 'b@x.com']), ['a@x.com', 'b@x.com']);
});

test('the calendar event asks Google for a Meet link under our own id', () => {
  const base = { eventId: 'th0a1b', title: 'T', description: 'D', start: now, end: new Date(now.getTime() + 1800000), attendees: ['a@x.com'], scheduledBy: 'Asha', about: 'Report', timeZone: 'Asia/Kolkata' };
  const made = eventBody(base, { create: true });
  assert.strictEqual(made.id, 'th0a1b');
  assert.strictEqual(made.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
  assert.match(made.description, /D\n\nAbout: Report\nScheduled in TaskHub by Asha\./);
  assert.deepStrictEqual(made.attendees, [{ email: 'a@x.com' }]);
  const changed = eventBody(base);
  assert.ok(!('id' in changed) && !('conferenceData' in changed));
});

test('only a real Google Meet address is taken from an event', () => {
  assert.strictEqual(meetUrlOf({ hangoutLink: 'https://meet.google.com/abc-defg-hij' }), 'https://meet.google.com/abc-defg-hij');
  assert.strictEqual(meetUrlOf({ conferenceData: { entryPoints: [{ entryPointType: 'phone', uri: 'tel:1' }, { entryPointType: 'video', uri: 'https://meet.google.com/x' }] } }), 'https://meet.google.com/x');
  assert.strictEqual(meetUrlOf({ hangoutLink: 'https://evil.example/meet.google.com' }), null);
  assert.strictEqual(meetUrlOf({}), null);
});

test('who may see and manage a meeting', () => {
  const meeting = { created_by: 1, participant_ids: [2], participant_emails: ['c@x.com'] };
  const none = onTask(null);
  const can = (userId, on = none, extra = {}) => meetingAccess(meeting, { userId, ...extra }, on);
  assert.deepStrictEqual(can(1), { view: true, manage: true, seeEmails: true });
  assert.deepStrictEqual(can(2), { view: true, manage: false, seeEmails: true });
  assert.deepStrictEqual(can(3, none, { email: 'C@x.com' }), { view: true, manage: false, seeEmails: true });
  assert.deepStrictEqual(can(4), { view: false, manage: false, seeEmails: false });
  assert.deepStrictEqual(can(4, onTask({ permissions: { can_comment: true } })), { view: true, manage: false, seeEmails: false });
  assert.deepStrictEqual(can(4, onTask({ permissions: { can_edit: true } })), { view: true, manage: true, seeEmails: false });
  assert.deepStrictEqual(can(9, none, { isAdmin: true }), { view: true, manage: true, seeEmails: true });
  assert.strictEqual(onTask({ permissions: { can_change_status: true } }).schedule, true);
  assert.strictEqual(onTask({ permissions: { can_comment: true } }).schedule, false);
  assert.deepStrictEqual(onBoard({ view: true, add: false, manage: false }), { view: true, schedule: false, manage: false });
});
