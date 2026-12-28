# vgrand-taskhub-backend

Node/Express + PostgreSQL backend for TaskHub — the VGrand group's internal app for to-dos (personal and business), the organisation hierarchy and real-time chat.

## Features

- JWT auth (user, admin, super_admin roles) plus an **organisation hierarchy** (Chairman → Chief of Staff → Directors → business heads → managers/accountants/… → members)
- Business scoping via `user_businesses` (each membership has a `designation`)
- Tasks across businesses: priority, review/approval flow, comments & activity, warnings, overdue alerts, deletion requests that go up the chain of command
- Personal **to-dos** (Todoist-style): lists, due dates/times, reminders, recurrence, @mentions that add the to-do to someone else's list, sharing into chat
- **Real-time chat** (1:1 and group) via Socket.IO, @mentions (and `@all` in groups)
- **Push notifications** through Firebase Cloud Messaging (web/PWA) and Expo (native)

## Setup

```bash
npm install
cp .env.example .env   # edit values
npm run migrate         # run SQL migrations (+ one-time organisation seed)
npm run dev             # start dev server
npm test                # unit tests (node --test)
```

The server also runs pending migrations on startup.

### Organisation seed

On first start (`SEED_ORGANIZATION=true`, default) `src/seed/organization.js` creates the four businesses (VGrand Family Restaurant, VGrand Infra, VTech, BVL Mines & Minerals) and the people:

| Username | Name | Position |
|---|---|---|
| `vinod` | T Vinod Kumar | Chairman (level 1, super admin) |
| `kaushal` | Kaushal | Chief of Staff (level 2) + Head of VTech |
| `akhil` | V Akhil | Director (level 3) |
| `varun` | N Varun Kumar | Director (level 3) |
| `chandrasekhar` | Chandrasekhar | Head, VGrand Family Restaurant |
| `srinivas` | Srinivas | Head, BVL Mines & Minerals |
| `nagarjuna` | Nagarjuna | Head, VGrand Infra |
| `ashok` | Ashok Kumar | Head, VGrand Infra |

New accounts get `SEED_DEFAULT_PASSWORD` and must change it on first login. There are no default passwords: without `SEED_DEFAULT_PASSWORD`, `OWNER_PASSWORD` (the `owner` login) or `SUPERADMIN_PASSWORD` (the `Superadmin` login), those accounts are skipped with a warning and created on the first start after the variable is set. An existing account with the same username is placed in the hierarchy instead (its password is untouched). Existing businesses whose names match are reused. The seed runs once (marker `seed:organization-v1` in the `migrations` table); afterwards everything is managed from the app's Organisation screen.

### Chain of command

Levels (lower = more senior): `0` system owner (`Superadmin` account), `1` Chairman, `2` Chief of Staff, `3` Director, `4` Head, `5` Manager, `6` Accountant / Supervisor / Coordinator, `7` Member, `8` Intern. A person's level inside a business is the most senior of their leadership tier and their designation there. See `src/utils/org.js`.

- Only someone **strictly more senior** can manage, delete, reset the password of, or change the role of another person.
- The Organisation portal (`/api/org/people…`) is for levels ≤ 2 (Chairman, Chief of Staff). Heads/managers can add people junior to them to their own business.
- Tasks: the creator or anyone senior to the creator can edit/delete; others can **request deletion**, which goes to the creator and the next tier up. Tasks with "review before closing" go to `in_review` when the assignee finishes; the creator or anyone senior to the finisher approves or requests changes.

### Environment variables

See `.env.example`. Notable ones:

| Variable | Description |
|---|---|
| `DATABASE_URL` / `DIRECT_URL` | Pooled / direct Postgres URLs (migrations use the direct one) |
| `DATABASE_SSL` | `true`/`false` to force TLS; auto-on for Render, Supabase, Railway, Neon |
| `CLIENT_URL` | Comma-separated allowed origins (your PWA URL) or `*` |
| `APP_TIMEZONE` | Timezone for "today" and to-do reminders (default `Asia/Kolkata`) |
| `FIREBASE_SERVICE_ACCOUNT` | Service-account JSON (raw or base64) for FCM — or use `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` |
| `SEED_ORGANIZATION`, `SEED_DEFAULT_PASSWORD` | One-time organisation seed |
| `OWNER_PASSWORD`, `SUPERADMIN_PASSWORD` | First-time password of the `owner` and `Superadmin` logins |
| `OPEN_SIGNUP` | Default off. `true` lets anyone make an account (it can then list the staff) |
| `OPEN_PASSWORD_RESET` | Default off. `true` lets anyone set any account's password with no proof of identity |
| `UPLOAD_DIR`, `UPLOAD_MAX_SIZE`, `UPLOAD_BASE_URL`, `CLOUDINARY_*` | Chat attachments |

## Notifications

`src/utils/notify.js` → `notify(userIds, { type, title, body, data })` stores an in-app notification, emits `notification:new` to each user's socket room and sends a push. `src/utils/push.js` sends **data-only** FCM messages to web tokens (the PWA service worker decides whether to show a system notification or an in-app banner) and Expo pushes to native tokens. Chat messages push without being stored; @mentions are stored and push even when a chat is muted.

`data` carries deep-link ids: `conversationId`, `todoId`, `approvalId`.

Jobs: `jobs/overdueNotifications.js` (daily) and `jobs/todoReminders.js` (every minute, for to-dos with a due time).

### Workflow and dependencies (migration 104)

- `todo_dependencies` drive readiness; nothing is stored for it. Every task from `TODO_SELECT` carries `dep_state` (`blocked` while a prerequisite is open, `ready` once all are done and it has not started), `downstream_count` (open tasks waiting on it, any depth) and `depends_on[]` with each prerequisite's status and owner.
- When a task finishes, `announceReady()` (`services/todoTimeline.js`) logs a `ready` activity entry on every task that became ready and notifies its owner (`todo_ready`).
- `PUT /api/todos/:id/depends-on { ids }` (`routes/todoWorkflow.js`): tasks the person can see in the same company (or personal with personal), at most 30, loops refused; dates move according to the board's Dependent On mode.
- `PUT /api/todos/:id/workflow` merges contact and coordination details into `todos.workflow` (`utils/workflowInfo.js` `cleanWorkflow`, tested): `contact_name`, `contact_phone`, `contact_email`, `vendor`, `contact_status` (`not_contacted`, `contacted`, `awaiting_response`, `meeting_scheduled`, `confirmed`), `last_contact`, `follow_up`, `next_action`, `partners[]`, `coordinator_id`, `approver_id`. A status change writes a `contact` activity entry.
- `PUT /api/todos/:id` takes `priority_reason`; it becomes the note of the `priority_changed` entry.
- `GET /api/me/work` also returns `yesterday`, `critical`, `ready`, `blocked` (kept apart from the rest), `follow_ups`, `awaiting_approval` and `next` ({ todo, reason }, from `workOrder`).
- Job `jobs/workflowAlerts.js` (hourly, 09:00 to 12:00): `follow_up_due` to the owner and coordinator when a follow-up date arrives or a contact has been awaiting a response for 3 days; `task_escalated` to the people above when a business task is late by its priority's limit (`ESCALATION_RULES`, JSON, default `{"1":1,"2":3}`). `workflow_alerts` keeps one alert per task, kind and day, so nothing is sent twice.

### Hospital departments, quotes and decisions (migrations 111-113)

- **111_hospital_departments.sql**: the hospital business (name matches `%health%care%`, not archived) gets six departments (Construction & MEP, Purchase & Vendors, Approvals & Licences, Finance & Loan, Hospital Setup & Handover, HR & Doctors). Generic departments nothing uses (no classification, goal, team or project) are archived, never deleted; the owners (kaushal, akhil, vamsi_krishna, deepika_m, ashok, nagarjuna) become `member`s of the business if they are not yet (designations are never changed). `ensureDefaults()` in `services/departments.js` only fills a business with zero department rows and archived rows count, so the generic ones do not come back. Nothing happens when there is no such business.
- **112_task_quotes_decisions.sql**: `task_quotes` and `task_decisions` (row level security on, index on `todo_id`), and `todo_attachments.quote_id` so a quote's files are ordinary task files. Routes (`routes/taskQuotes.js`, `routes/taskDecisions.js`, under `/api/todos/:id/...`, same permission as `PUT /todos/:id/workflow`): `GET|POST /quotes`, `PUT /quotes/:qid`, `PUT /quotes/:qid/status` (awaited, received, shortlisted, rejected, expired), `POST /quotes/:qid/select` (`{ replace }`; records the vendor in `workflow.vendor_id` / `vendor`, ticks and finishes nothing), `POST /quotes/:qid/unselect`, `POST /quotes/:qid/requote` (`{ follow_up, note }`: back to Awaited plus a `vendor_communications` row), file upload with `POST /api/collab/todos/:id/attachments?quote_id=`; `GET|POST /decisions`, `PUT /decisions/:did/decide` (`{ chosen, reason }`) and `/reopen`. Each change writes a task activity entry (`quote_added`, `quote_changed`, `quote_selected`, `decision_added`, `decision_decided`, `decision_reopened`) and tells the task's owner. A pending entry on a task can now be of kind `decision` (`PENDING_KINDS` in `utils/workflowInfo.js`).
- **113_hospital_phase1_data.sql**: the hospital's phase 1 data (37 work categories, 409 tasks, 72 quotes, 11 existing tasks put in a department), embedded as JSON and built like 110. Every task loads Not started and every quote Received or Awaited, never Selected; "Our read" is a hint kept in `workflow.last_response`. Users are found by username (a missing one leaves the task unassigned and prints a NOTICE). Safe to run twice (same title under the same parent, same vendor and title on a task are skipped).
- **Focus business:** `DEPARTMENTS_FOCUS_BUSINESS` (a business id) is returned by `GET /api/departments/structure` as `focus_business_id` and is the business the Departments screen opens on. Without it the hospital business (same name match) is used.

### Smart prioritisation (migration 105)

- `utils/prioritize.js` (pure, tested in `prioritize.test.js`) works out for each open task: importance (its priority, raised when it holds up critical work), urgency (overdue / immediate = within 3 hours / today / this week / later), readiness (ready / blocked / scheduled / completed), impact (what waits for it), the category (do_now, schedule, delegate, do_later), a score, the reasons, whom to contact, what it blocks, what happens after it and, for blocked or scheduled work, what to do instead. Blocked tasks never get a rank.
- `GET /api/me/plan?person=` (`services/plan.js` `planFor`): the person's plan: `first`, `order`, `sections` (do_now, yesterday, today, important_later, upcoming, blocked, follow_ups, later), `counts`, `items[].plan`, `awaiting_approval`. Allowed for yourself, level 0, or someone you monitor. `GET /api/me/plan/people` lists whose plan you may open.
- `PUT /api/todos/:id/order { move: first|up|down|last, reason }` and `DELETE /api/todos/:id/order` (`routes/todoWorkflow.js`): a manager's override of the worked-out order, kept in `task_order_overrides` (one per task), written to the activity as `order_changed` and sent to the assignee as `todo_adjusted`. Not for your own tasks.

### Vendor coordination and follow-ups (migration 106)

Vendors and contractors never log in; the people inside follow them up.

- **Tables:** `vendors` (one profile per company and name: kind vendor / contractor / consultant, trade, contact person, phone, WhatsApp, email, notes, `archived_at`), `vendor_communications` (one row per call, WhatsApp, email, meeting or site visit logged on a task: notes, vendor response, status after, committed date, follow-up, `attachment_ids`) and `vendor_settings` (one row of reminder settings). The migration made a profile for every vendor name already typed on a task and set `workflow.vendor_id`.
- **Task fields** (`todos.workflow`, `cleanWorkflow` in `utils/workflowInfo.js`): `vendor_id`, `contractor_id`, `coordinator_id` (talks to the vendor), `approver_id`, `contact_status` (not_contacted, contacted, awaiting_response, follow_up_required, meeting_scheduled, confirmed, resolved; never the task's own status), `last_contact`, `last_response`, `committed_date`, `follow_up`, `meeting_date` / `meeting_time`, `pending` (`[{ text, kind: drawing|quotation|document|other, done }]`), `next_action`, `partners`.
- **Approval:** an `approver_id` other than the assignee makes the task need review (`needsReviewSql` in `services/reviewRule.js`); the review goes to that approver by default. Tasks waiting on it are released only when it is finished and approved, never because the vendor was contacted.
- **Rules** (`utils/vendorFollowups.js`, pure, tested): `assessFollowUp(task)` gives the category (contact_now, yesterday, today, awaiting, scheduled, important_later, later, settled), urgency, score, reasons, whom to contact, next action, the work it holds up and what happens after. A vendor contacted recently with the next step booked is not flagged for holding up work. `buildCentre` adds the sections, panels (missed, blockers, meetings, approvals, today_followups) and the next recommended action.
- **Endpoints:** `GET /api/vendors/centre?scope=mine|team|all&business_id&department_id&person_id` (the client asks per department, from the Departments screen's Vendors view: with `business_id` the default scope is everything there the viewer may see, `mine` narrows it; `department_id=none` = the business's tasks without a department), `GET|POST /api/vendors`, `GET|PATCH|DELETE /api/vendors/:id` (DELETE archives), `GET|PUT /api/vendors/settings` (PUT: leadership), `GET|POST /api/todos/:id/communications`.
- **Alerts:** `jobs/workflowAlerts.js` `vendorAlerts()` sends `vendor_followup` (data `{ todoId, screen: 'Departments', view: 'vendors', businessId, departmentId, level, kinds }`, which opens the task's department on its Vendors view) once per task per day, between the settings' hours, to whoever talks to the vendor (else the owner); the owner too when it is "contact now". Each says whom, why, how urgent and what it affects.

### Work carry-forward and daily follow-up (migration 107)

- **Tables:** `work_carry` (one row per task per day it stopped: `day`, `to_day`, `person_id`, `reason` stopped | in_progress | due | overdue, `note`, `next_step`, `streak`, `stopped_by`, `reminded_at`, `followed_at`, `escalated_at`; unique `(todo_id, day)`) and `carry_settings` (one row, JSONB).
- **Job:** `jobs/carryForward.js`, every 15 minutes in the app time zone. From `carry_hour` (19): open department tasks and steps that are in progress, due today or late get a row (never finished, in review, Stuck, On hold, blocked or not started yet; rules in `utils/carryForward.js`, tested). From `remind_hour` (9) on `to_day`: `work_carried` to the person responsible, one per department, with where it stopped and what is next. From `followup_hour` (15, at least 3 hours later): `carry_followup` when nothing has happened on it since. At `escalate_after` days in a row (3) and as often again: `carry_escalated` to the people who monitor that person and the task's creator. Notification data `{ screen: 'Departments', businessId, departmentId, quick: 'carried', todoId? }`.
- **Endpoints:** `GET /api/todos/:id/carry` (`{ history, today, settings }`), `POST /api/todos/:id/carry { note, next_step, resume_on }` ("Stop for today"; people on the task; logs a `carried` event), `DELETE /api/todos/:id/carry` (take today's stop back), `GET|PUT /api/carry/settings` (`enabled`, `carry_hour`, `remind_hour`, `followup_hour`, `escalate_after`, `include_overdue`, `skip_sundays`; PUT is leadership only). `TODO_SELECT` returns `carry`: the task's last two rows, newest first; `/me/plan` lists carried work under `yesterday` with the reason in `plan.why`.

### Voice assistant: full voice control (migration 108)

A screen of its own in the app (route `Voice`, "Voice assistant" in the sidebar and the phone More menu) for people who do not read English or are new to apps: one big microphone, everything said aloud, words on screen optional.

- **Languages:** Telugu, Hindi, English, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi and Odia (`utils/voiceLang.js`, tested). The language is detected from what is heard (the speech service's answer, then the script of the words) and the answer comes back in it; mixed Telugu or Hindi with English words is fine. A person can fix their language by voice ("speak Telugu from now on") or from the language button; it is kept in `voice_profiles`.
- **Flow (`POST /api/voice/turn`):** the app records one utterance (the microphone opens only after a tap and closes by itself after ~1.3 s of quiet; nothing is recorded in the background) → speech to text → `services/voice/agent.js` runs the AI with tools → the answer is spoken (server voice when set up, else the device's voice). With "Keep talking" on, the app listens again after each answer and stops after two silent turns.
- **Tools (`services/voice/tools.js`)** call the app's own API as the speaker (`services/automation/internalApi.js`), so every permission, rule, notification and timeline entry is the app's own, nothing is stored twice, and every change shows in every module at once. Reads: `my_day` (from `GET /me/plan`: first task and why, overdue, due today, carried from yesterday, blocked and by what, whom to contact, vendor follow-ups, what goes on tomorrow), `find_tasks`, `task_details`, `notifications`, `reviews`, `vendor_followups`, `department_goals`, `find_person`, `set_language`. Changes: `create_task` (personal, or company work with `assign_to`), `edit_task`, `assign_task`, `change_status`, `post_progress`, `complete_task` (work that needs review is sent to the reviewer), `change_deadline` (a request to whoever gave the task when the speaker may not change it), `set_reminder`, `log_vendor_contact`, `send_for_review`, `report_blocker`, `ask_for_help`, `stop_for_today`.
- **Safety:** a change is never made in the turn it is asked for. `prepare` checks the task, the person and `todo.permissions` and returns a sentence; it is read back and made only after a yes (spoken: short yes/no words in each language are read locally, anything longer goes to the AI; or the Yes / No buttons). Several matching tasks or people → the choices are read out. The pending change is taken off the conversation atomically before it runs, and each turn carries a `turn_id` whose answer is kept, so a double press or a retried request does nothing twice. Success is said only from the server's own answer. Every change is in `voice_audit_log` (proposed → running → done / failed, or cancelled, refused, expired; `GET /api/voice/history`).
- **Context:** `voice_sessions` keeps the last 12 lines said, the tasks just read out ("the first one", "the second task") and the task talked about last ("that work", "it").
- **On screen as well as spoken:** every turn returns `show` (`kind`: plan, tasks, task, reviews, created, changed, about) with task cards: name, priority, deadline, status, who has it, who gave it, and `overdue` / `high` flags; the plan's first task carries the reasons. "What tasks do I have?" uses the day plan (`/me/plan`), so the order is the same as My Work.
- **Finishing work:** "I completed this task" resolves the task from the conversation. An own task without review is toggled done; a task that needs review goes to `POST /reviews` (the reviewer is notified) and is never reported as done. For work going to a reviewer the pending change carries `files: { todo_id, suggested }`: the screen offers "Add photos or PDFs" (the app's own `?for=review` evidence upload), `suggested` when the task or the last feedback asks for a photo, bill or document, and the uploaded ids go with the yes as `attachment_ids` (checked by `/reviews`).
- **New tasks:** the due date is asked for when missing (or `no_date`), and an open task with the same words for the same person is not made again without the person saying it is new work (`even_if_similar`). "For me" in a company is assigned to the speaker. Description edits can replace or add (`add_to_details`); priority changes read back from/to (urgent, high, normal, low).
- **Other endpoints:** `GET /api/voice/status`, `PUT /api/voice/profile { lang | 'auto', speech_rate, consent }` (consent to the microphone is recorded), `POST /api/voice/speak { text, lang }` (repeat; 204 = the device speaks), `GET /api/voice/internal/tasks|people|companies` (lookups for the tools; only what the person may see).
- **Set-up (environment):** `OPENAI_API_KEY` (the AI that understands and answers; already used by the app) plus a speech service:
  - `SARVAM_API_KEY` (recommended): Sarvam AI, built for Indian languages. Hearing with `saaras:v4` (`language_code=unknown` detects the language; `codemix` keeps English words), speaking with `bulbul:v3` in 11 Indian languages. Dec 2026 prices: about Rs 0.49 per minute heard and Rs 3 per 1,000 characters spoken (Rs 2 on `bulbul:v4-flash`). Optional `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL`, `VOICE_SPEAKER` (default `priya`).
  - Without Sarvam, hearing falls back to OpenAI `whisper-1` (Rs ~0.5 per minute, names the language it heard) and the device speaks the answers. OpenAI's own speech voice (`gpt-4o-mini-tts`) is not used: it has no Telugu and OpenAI retires it on 6 Jan 2027. Device voices are good on Android Chrome (Google voices for Telugu, Hindi, Tamil, Kannada) but often missing on Windows; the screen says so when a language has no voice.
  - `VOICE_STT_PROVIDER` / `VOICE_TTS_PROVIDER` (`sarvam | openai | browser`) force a choice.
- Rate limit: 300 voice requests per person per 15 minutes.

### Smart execution order of a department's Workflow view (no migration)

`GET /api/departments/plan?ids=1,2,3` takes the department's top-level tasks shown on screen (max 300) and works out
the order for them and every step under them that the viewer may see (`services/departmentPlan.js`). It runs the same
prioritiser as `GET /api/me/plan` (`utils/prioritize.js`) and then `utils/executionOrder.js` (pure, tested in
`executionOrder.test.js`). Nothing is stored; every request works it out again.

Response: `{ today, computed_at, items: { [id]: info }, first, parallel, counts, steps }`.

- `step` / `step_end`: the execution step from the dependencies (1 = waits for nothing open). Tasks on the same step
  can run at the same time. A task with open steps of its own spans from its first to its last step.
- `rank`: 1 = do first. Only work that can be done now gets one: ready, not stopped for today, and not just waiting
  for a vendor's answer. Carried-in work (+8) and a due vendor follow-up (+5) are added to the prioritiser's score.
- `indicator`: `{ key, label, tone }`. Keys: `do_first`, `do_now`, `continue_today`, `ready`, `important_later`,
  `scheduled`, `continues`, `waiting_vendor`, `awaiting_approval`, `blocked`, `has_steps`, `completed`. Tones are
  label-palette names.
- `action`: what to do. For blocked work it is what clears the way, never "start it".
- Also: `why`, `responsible`, `contact`, `when`, `blocking`, `after`, `actions`, `vendor`, `carried`, `continues`,
  `override` and `can_override` (as for `PUT /todos/:id/order`).
- `first`: `{ kind: 'task', id }`, or `{ kind: 'unblock', id, action }` when nothing can start.
- `parallel`: other step-1 work, best first.

### Top 3 per work category (migration 109)

The same response carries `focus: { limit: 3, categories }` and, on every item, `slot` (1 to 3 or null) and `queue`
(why it waits). Rules in `utils/focusQueue.js` (pure, tested in `focusQueue.test.js`):

- A work category is a top-level task with steps; top-level tasks without steps share "Other tasks" (`id: null`).
  Each category is `{ id, title, todo, pending, done, counts, note }` (ids).
- `todo`: at most 3 pieces of work (open, no open steps of their own) that have a `rank`, best rank first. Blocked,
  scheduled, stopped-for-today, waiting-for-vendor and in-review work never takes a place, even when places are free.
  A manager's order override (`PUT /todos/:id/order`) moves a task through its score but never past a dependency.
- `pending`: the rest, each with `queue = { kind, label, detail }`; kinds `slot` (can start, "Number N in line"),
  `vendor`, `approval`, `scheduled`, `blocked`.
- `done`: finished work of the category, newest first.

The app no longer shows this per-category selection (2026-12-18); it stays in the response. What the app shows is each
person's top three, below.

### Each person's top three (My to-dos and the voice assistant, migration 109)

`GET /api/me/plan` returns `top: [{ id, rank }]` (at most 3) and `top_queue` (how many more could be done now): the
first three of `topThree()` in `utils/executionOrder.js` (tested), over the person's own open **department work**
(a business task or step with a department, `department_id` on the row; personal to-dos and business work outside a
department never take a place). Only ready work counts: never blocked (open prerequisite or blocker, Stuck, On hold), scheduled for a later day, stopped for today,
waiting for a vendor's answer (a due follow-up counts) or in review. Yesterday's carried work and a due follow-up count a
little extra; a manager's order override (`PUT /todos/:id/order`) is part of the score and never passes a dependency.

- `GET /api/boards/:id` on the person's `my_todos` board returns the same `top` and `top_queue`, marks those items
  `top_rank` (1 to 3) and adds the department work among them, which is otherwise not on that board. A step is sent
  as a top-level row with `top_parent: { id, title }` (`parent_id` null) while it is one of the three.
- The voice assistant's top three (`services/voice/tools.js` `activeWork`, `GET /api/voice/active`) and its
  "what should I do first" read `plan.top`, so it reads exactly the rows My to-dos shows first.

Nothing about the tasks is stored. `focus_slots` (key `person:<id>`) only remembers each person's last three, so that
when a place frees the person gets one `focus_next` notification ("Number 2 in your top 3: ...",
`data { screen: 'Board', boardId, todoId }`, the board being their My to-dos), at most once per task per day
(`focus_notices`). `services/focusSlots.js` does it 1.5 s after a task is finished (`releaseDependents`), sent for
review (`POST /reviews`) or reordered, for the task's owner and the owners of what waits for it, and
`jobs/focusQueue.js` every 10 minutes from 07:00 to 21:00 for everyone with open work given to them (a start day
arrives, a pause ends, a follow-up falls due). The first time a person is seen nobody is told.

## Socket.IO Event Contract

Each socket joins `user:<id>` (personal room) on connect and `conv:<id>` rooms via `join_conversations`.

**Client emits:**
- `join_conversations` — `{ conversationIds: number[] }`
- `send_message` — `{ conversationId, body?, attachmentUrl?, attachmentType?, clientTempId?, replyToId? }` (ack callback)
- `typing_start` / `typing_stop` — `{ conversationId }`
- `mark_read` — `{ conversationId, messageId }`
- `react_to_message` — `{ messageId, emoji }` (ack)
- `edit_message` — `{ messageId, body }` (ack)
- `pin_message` — `{ conversationId, messageId }` (ack)
- `forward_message` — `{ messageId, targetConversationId }` (ack)
- `update_last_seen`

**Server emits:**
- `message:new` — `{ id, conversationId, senderId, senderName, body, attachmentUrl, attachmentType, replyToId, replyTo, meta, createdAt }` (`meta.kind === 'todos'` for shared to-do cards)
- `message:read` — `{ conversationId, userId, lastReadMessageId }`
- `message:reaction`, `message:edited`, `message:deleted`, `conversation:deleted`
- `typing:update` — `{ conversationId, userId, userName, typing }`
- `presence:update` — `{ userId, online }`; `presence:snapshot` — `{ userIds }` sent on connect
- `conversation:updated` — `{ conversationId, messageId, lastMessagePreview, lastMessageAt }` (personal room)
- `notification:new` — the stored notification row (personal room)
- `automation:effect` — `{ kind: 'toast'|'alert'|'sound'|'vibrate'|'speak'|'open'|'open_todo'|'focus', ... }` (personal room; something an automation wants the open app to do) and `automation:run` — `{ id, profileId, status, error }` (a run finished; the Automations screen refreshes)
- `todo:changed` — `{ todoId, action }` (personal rooms of everyone who can see the to-do: its members and, for a business to-do, the whole business and leadership)
- `board:changed` — `{ boardId, what }` with `what` one of `created`, `board`, `columns`, `groups`, `views`, `members` (personal rooms of everyone who can see the board). Items on a board still announce themselves with `todo:changed`.

## REST Endpoints

### Chat (`/api/chat`)

| Method | Path | Description |
|---|---|---|
| GET | `/users` | Everyone you can start a chat with (all active colleagues) |
| GET | `/conversations` | Your conversations with unread counts |
| POST | `/conversations` | Create direct or group conversation |
| GET | `/conversations/:id/messages` | Paginated history (`?before=<id>` or `?after=<id>`) |
| POST | `/conversations/:id/messages` | REST fallback send (same fan-out as the socket) |
| PATCH | `/conversations/:id/read` | Mark read up to message ID |
| POST | `/upload` | Upload image/file attachment |

### To-dos and business tasks (`/api/todos`)

There is one kind of item. A **to-do** with no `business_id` is personal (visible to the people on it, `todo_members`). A **business task** is a to-do with a `business_id`: everyone in that business sees it, leadership sees every business, and permissions follow the chain of command (`src/services/todoAccess.js`). Every response carries server-computed `permissions` flags (`can_edit`, `can_delete`, `can_change_status`, `can_assign`, `can_approve`, `can_review`, `can_warn`, `can_request_delete`, `can_add_subtask`, `can_comment`); clients never re-derive them.

Statuses: `todo` · `in_progress` · `blocked` · `in_review` · `on_hold` · `done`. Sub-tasks nest to 8 levels; each has its own description (`notes`) and comments.

| Method | Path | Description |
|---|---|---|
| GET | `/` | My lists, sections, filters, the to-dos I can see (open, plus finished recently) and the businesses I belong to |
| GET | `/:id` | One to-do I can see, with its direct sub-tasks |
| POST | `/` | Create `{ title, notes, due_date, due_time, priority, list_id, section_id, recurrence, labels, parent_id, business_id, assign_to, requires_approval, mention_ids }`. With `business_id`: set directly by someone who manages the business, otherwise stored as a *proposal* (`review_state = 'proposed'`) |
| PUT | `/:id` | Edit (needs `can_edit`); `list_id`/`section_id` move it in *my* lists only; `assigned_user_id` reassigns a business task |
| POST | `/:id/toggle` | Tick / untick. Recurring ones roll to the next date; business work that needs review goes `in_review` instead of closing. A task somebody else assigned cannot be ticked (`403`, `code: review_required`): see Mandatory review |
| POST | `/:id/status` | `todo` · `in_progress` · `on_hold` (done and in review go through toggle, blocked through blockers) |
| POST | `/:id/review` | `{ decision: accept|reject, note }` decide on a proposed business task |
| POST | `/:id/approve`, `/:id/reject` | Review finished work (`note`) |
| POST | `/:id/warn` | `{ message }` warn the assignee (must be senior) |
| POST | `/:id/request-delete` | `{ reason }` ask the chain of command to delete |
| DELETE | `/:id` | Personal: the creator deletes for everyone, others leave. Business: whoever set it, or a senior |
| POST | `/:id/assign`, `/:id/updates`, `/:id/blockers` | Accountable person, progress checkpoint, blockers (see `routes/todoTimeline.js`) |
| GET | `/:id/timeline` | History, comments, blockers and the numbers of one to-do |
| GET | `/gantt?business_id=&scope=mine&assignee_id=&from=&to=` | Rows for the timeline chart: each to-do with the stretches it spent in one status with one person |
| GET | `/assignees?business_id=` | People business work in that business can be given to |
| GET/POST | `/:id/comments` | Comments (separate from the description) |
| POST | `/board-order` | `{ ids }` my own order of cards on a board |
| GET | `/completed`, `/insights` | Completion history, 7-day counts and streak |
| POST | `/share` | `{ conversation_ids, todo_ids, title?, note? }` checklist card in chat |
| POST | `/import`, `/reorder`, `/:id/duplicate` | Copy shared items, manual order, duplicate (personal) |
| POST/PUT/DELETE | `/lists`, `/sections`, `/filters` | Lists, sections and saved filters |
| POST | `/:id/move-to-business` | `{ business_id, assign_to? }` turn my personal to-do (and its sub-tasks) into a business task; a manager's is accepted, anyone else's becomes a proposal |
| POST | `/sections` | `{ name }` a section of my Inbox (list sections use `/lists/:id/sections`) |

The Team Monitor (`/api/monitor`) follows the hierarchy: leadership sees people strictly below them, business heads those below them in their business; nobody sees upward.

### Mandatory review (`/api/reviews`, migrations 076 and 080)
A task somebody else gave to its assignee (`needs_review`, defined once in `services/reviewRule.js`) is completed only by approving its review. Toggle, status, `/:id/approve`, imports, sub-task cascades and every internal caller of `finishTodo` are refused. To-dos people make for themselves tick off as before. Only the assignee submits (`POST /api/reviews` `{ todo_id, reviewer_id?, note?, attachment_ids? }`; the reviewer defaults to whoever assigned it). The chosen reviewer, a more senior business manager, or the task's department manager decides (`/:id/approve`, `/:id/rework`, `/:id/push`; see below). Nobody decides their own work. `task_reviews` keeps every round, who decided (`decided_by`) and the files sent. Tasks that were already `in_review` get a round on first use so they can still be decided.

### Rework, push to tomorrow and review comments (migration 082)
`/:id/rework` and `/:id/push` need a `note`. Both close the round as `changes_requested` (`decision_kind` `rework` or `push`) and put the task back to `todo`; push also sets the due date to tomorrow (`APP_TIMEZONE`), keeping `previous_due_date` and `new_due_date`. `/reject` and `/changes` from older apps act as rework. To-dos carry `last_review` and `rework_state` (`required`, `rescheduled`, then `working` once started). A task sent back needs an approval to be completed, even one its owner made. Comments: `POST /:id/comments` `{ body }`, `GET /task/:todoId` (current round and conversation); table `review_comments` is append-only, and a file sent for review cannot be removed. Each submission is a new round with its own notification and 5-hour cycle.

### Rework evidence (migration 102)
A reviewer can attach photos and PDFs (JPG, PNG, WebP, PDF; up to 10 MB each, 10 per decision) to `/:id/rework` and `/:id/push`. Each file is uploaded first with `POST /api/reviews/:id/files` (multipart `file`; only whoever may decide that round, while it waits, so a reviewer who cannot see the task can still attach) and becomes a draft `todo_attachments` row of the task with `review_id` set, stored like every other task file. `DELETE /:id/files/:fileId` takes back a draft (its uploader only). The decision sends `attachment_ids`; every id must be that person's draft for that round or nothing is decided. The decision lists them in `task_reviews.decision_attachment_ids` and makes them visible; a failure while sending the task back puts them back to drafts. Sent evidence cannot be deleted and stays out of the task's own Files list (`GET /collab/todos/:id`). Rounds carry `decision_files` (`GET /reviews/:id`, `GET /reviews/task/:todoId`), thread decisions carry `files`, `todo.last_review.files` has the latest round's files, and the rework / push notification says how many files came with it (`data.review.files`). Checks in `services/reviewEvidence.js` (tested).

### Work evidence on Submit for review

Optional photos, screenshots and PDFs the employee sends with finished work. They upload through the ordinary task route with `?for=review` (`POST /api/collab/todos/:id/attachments?for=review`): photos and PDFs up to 10 MB only (`evidenceProblem` in `services/reviewEvidence.js`), stored as drafts. `POST /api/reviews` accepts the uploader's own files on that task in `attachment_ids` (task files or these drafts; anything else is a 400 with `code: 'review_files'` and nothing is sent) and makes the drafts visible. Every round now carries `submitted_files` (work evidence, from `attachment_ids`) next to `decision_files` (the reviewer's correction evidence); the thread's submission item carries `files`, and the reviewer's notification `data.review.files` counts them. A sent file cannot be deleted.

### Review notifications and reminders (migration 081)
Submitting a task tells its reviewers at once, then every 5 hours until it is approved, rejected or withdrawn (`jobs/reviewReminders.js` looks every minute; rules in `utils/reviewReminders.js`; sending in `services/reviewNotifications.js`). Recipients: the chosen reviewer and, for business tasks, the leads, managers and department managers who may decide it. State is in `task_reviews` (`notified_at`, `last_reminder_at`, `reminder_count`) and `review_notices` (unique per review, person and round), so restarts and several instances never lose or repeat one. Failed device pushes are retried up to 3 times within 30 minutes. After an outage one reminder goes out, then the 5-hour grid continues.

### Business & departments (`/api/departments`, migration 079)
Departments belong to a business (`departments`, with `department_members` for people and managers). `task_classifications` holds what a person confirmed and what the analysis suggests; **no task row is changed**. A business task's business stays `todos.business_id`; for a personal task the business is only a label, so visibility never changes. Endpoints and permissions are described at the top of `routes/departments.js` and `services/departments.js`. `POST /api/todos` also accepts `department_id` (and `class_business_id` for a personal task). `POST /analyze` suggests for unplaced tasks (OpenAI when `OPENAI_API_KEY` is set, else the rules in `utils/classify.js`); suggestions apply only after `POST /approve`. History entries use the event kind `classified`.

### Notes (`/api/notes`)
A private notepad (migration 060): only the person who wrote a note sees it.
- `GET /` (`?q=` searches title and text; pinned first), `POST /` `{ title?, body? }`, `GET|PATCH|DELETE /:id` (`PATCH` takes `title`, `body`, `pinned`; delete hides the note)
- `POST /:id/images` (multipart `file`, pictures only, stored like to-do files) and `DELETE /:id/images/:imageId`

### Dump (`/api/dump`, migration 063)
A holding area for a person's own open personal to-dos. It is a flag on their own membership (`todo_members.dumped_at`): nothing is moved or changed, so the list, section and order come back on restore, and other people on a shared to-do still see it. `listTodos` hides what the viewer dumped by default (`dumped: 'hide'`; `'only'` / `'any'` for the Dump itself, `getTodoFor` and the Team monitor), reminders and the My day counts skip it, and business tasks are never dumped.
- `GET /` my dumped to-dos (with sub-tasks), newest first
- `POST /all` dump every open personal to-do (and its sub-tasks) -> `{ count, ids }`; `POST /send` `{ ids }` dump these
- `POST /restore` `{ ids }` or `{ all: true }` bring back (and what is below them)
Each change emits `todo:changed` with `todoId: 0` so the app reloads its lists.

### My to-dos board (`/api/boards`, migration 061)
Each person has one board of `kind: 'my_todos'`, created when their boards are first listed. `GET /:id` returns the personal to-dos the person is on (no `board_id` needed), grouped by their lists (`groups` are `todo_lists`; an item's `business_section_id` is its `list_id`). `POST /:id/groups` makes a list, `PATCH /:id/groups/:gid` renames or recolours one, and `POST /:id/items` with `group_id` adds to that list.

### Stalled tasks (`services/processes.js`, job `processAlerts`, migration 062)
Progress is weighted by time (a step's `duration_minutes`, or the average of its siblings' estimates). A task is **stalled** when it is open, has two or more steps, is not finished, no step has been finished (and the task not made) for 3 days, and its date is within a week or past (no date: 6 days). `GET /api/monitor/overview` returns `stalled` (up to 20, worst first). Once a day between 09:00 and 11:00 the job `processAlerts` sends a `process_stalled` notification to the task's owner and to everyone who may monitor them, once per task per 3 days (table `process_alerts`).

### Steps in the team monitor (`/api/monitor`)
`GET /overview` and `GET /people/:id` add `stats.steps = { total, done, processes, finished, pct, stalled }`: the lowest-level sub-tasks under the person's open tasks (total and done), the number of open tasks that have steps, and the steps finished in the period. `team.steps` is the sum.

### Task dependencies (`/api/boards`)
- `PUT /:id/items/:todoId/depends-on` `{ ids }` replaces what a task waits for (same board, no loops). A task that would start on or before the day what it waits for ends is moved to the day after, together with everything that waits for it.
- When a task's `due_date` changes through `PUT /api/todos/:id`, every task that waits for it (any depth) moves by the same number of days and gets a timeline entry. `todo.depends_on` lists `{ id, title, due_date, is_done }`. `GET /:id/dependencies` returns the arrows for the Gantt.

### Approvals (`/api/approvals`)

`GET /` → `{ requests, reviews, proposals, mine, count }`: deletion requests, finished work and proposed tasks waiting on you, and your own requests · `POST /:id/decide` `{ decision: approve|reject, note }` · `DELETE /:id` (withdraw).

### Organisation (`/api/org`)

`GET /structure` (org chart, everyone) · `GET /directory?q=` (people for @mentions/pickers) · `GET /catalog` · portal only: `GET/POST /people`, `PUT /people/:id`, `PUT /people/:id/password`, `DELETE /people/:id` · `PUT/DELETE /businesses/:id/members/:userId` (portal, or heads/managers for people junior to them).

### Run with Claude (`/api/claude`)

A to-do that mentions `@claude` (title, notes or a comment) gets a "Run with Claude" button (`components/todos/ClaudePanel.jsx`). Nothing runs by itself. Only the usernames in `CLAUDE_ALLOWED_USERNAMES` (default `akhil`) can see or use it: for everyone else `GET /todo/:id` answers `{ enabled: false }` and the other endpoints answer 404, so the app shows no Claude UI at all.

`GET /todo/:id` (mention, permissions, last 5 runs) · `POST /todo/:id/run` `{ repo: 'mobile'|'backend' }` dispatches the `claude-task.yml` workflow of that repo through the GitHub API · `POST /runs/:id/approve` squash-merges the pull request into main · `POST /runs/:id/reject` closes it and deletes the branch · `POST /callback` is called by the workflow, no login, the raw body is signed (`X-Claude-Signature: sha256=<hmac>`, key `CLAUDE_WEBHOOK_SECRET`, `ts` within 10 minutes). Statuses: `queued` → `running` → `pr_ready` → `merged` / `rejected`, or `failed` / `no_changes` (a run with no answer for 60 minutes is shown as failed). Table `claude_runs` (migration 040). Env: `CLAUDE_WEBHOOK_SECRET`, `CLAUDE_ALLOWED_USERNAMES`, `CLAUDE_REPOS` (one `key=owner/repo` per project), a GitHub token per repo owner (`CLAUDE_GITHUB_TOKEN_<OWNER>`, else `CLAUDE_GITHUB_TOKEN`), optional `CLAUDE_BASE_BRANCH` (default: each repo's own default branch) and `CLAUDE_CALLBACK_URL` (see `.env.example`). The workflow (`.github/workflows/claude-task.yml`, the same file in both repos) needs the repo secrets `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, uses the Claude subscription) and `CLAUDE_WEBHOOK_SECRET`, and Settings > Actions > "Allow GitHub Actions to create and approve pull requests".

### Task pool and scheduled tasks (`/api/pool`, migration 079)

Super admin only (`actor.global === 0`; no permission switch). Tables `pool_settings` (one row: `enabled`, `mode` = `review` | `auto`), `pool_people` (who is kept topped up: `target_open` default 7, `skills`, `notes`), `pool_tasks` (the backlog; status `waiting` → `proposed` → `claimed` → `assigned`, or `cancelled`) and `scheduled_tasks` (`scheduled` → `releasing` → `released` | `failed` | `cancelled`). Code: `utils/taskPool.js` (pure matching + tests), `services/taskPool.js` (database side), `routes/taskPool.js`, `jobs/taskPool.js` (release every minute, fill every 10 minutes; every item is claimed with a conditional update so several servers are safe).

`GET /` everything for the screen (settings, people with open counts, backlog, scheduled, 60-day record) · `PUT /settings { enabled, mode }` · `PUT|DELETE /people/:userId` · `POST /run { dry_run }` · `POST /tasks`, `PUT|DELETE /tasks/:id`, `POST /tasks/:id/approve|reject|assign { user_id }` · `POST /scheduled`, `PUT|DELETE /scheduled/:id`, `POST /scheduled/:id/release`.

A person is "below target" when their open top-level accepted tasks (not in their Dump) plus tasks proposed to them are fewer than `target_open`. GPT (`OPENAI_API_KEY`) picks from the backlog only; its answer is checked (known ids, slots, max 2 large tasks per person, business members only) and falls back to rules (`matchByRules`) when GPT is off or fails. Tasks are created through `createTodoCore` as the backlog item's author.

### Notifications (`/api/notifications`)

`GET /` · `GET /unread-count` · `PUT /:id/read` · `PUT /read-all` · `DELETE /read` · `POST /push-token` `{ token, platform, provider: fcm|expo }` · `DELETE /push-token` · `GET /push-status` · `POST /test`.

### Google Meet (`/api/google`, `/api/meetings`, migration 083)
Meetings are made with one company Google account, named in `GOOGLE_ALLOWED_ACCOUNT` (Workspace, or that exact Gmail address; setup: [docs/google-meet-setup.md](docs/google-meet-setup.md)). `GET /api/google/status`; administrators (`manage_meetings`) `POST /api/google/connect` (returns the Google address), `DELETE /api/google/connection`; Google returns to `GET /api/google/oauth/callback`. `GET /api/meetings?task_id=|project_id=|when=upcoming|past`, `GET /api/meetings/people`, `GET /api/meetings/:id?refresh=1`, `POST /api/meetings` `{ task_id | project_id, title?, description?, starts_at?, minutes?, participant_ids?, participant_emails?, request_key? }`, `PUT /api/meetings/:id`, `POST /api/meetings/:id/cancel`. Scheduling needs work rights on the task or project (board); the creator, whoever may edit the task or manage the board, and administrators change or cancel. The refresh token is stored encrypted (`GOOGLE_TOKEN_KEY`) and never sent to the app.

### Branch hierarchy (`/api/hierarchy`, migration 094)

Organization → Business → Region → Branch → Department → Team → Project → Task → Sub-task. Region, team and project are optional, and a task may sit at any level.

- A branch is a `sites` row. Departments (and sub-departments) belong to a branch or to the business as a whole; names are unique per branch.
- Roles: business administrator (`user_businesses` head/manager), regional manager (`region_managers`), branch manager (`site_members` head/manager), department head (`department_members.is_manager`), team leader (`team_members.is_lead`). The leadership circle sees everything. Each is scoped, so one person can hold different roles in different branches.
- A task with no branch is visible as before. A branch task is visible to that branch, its region's managers, branches sharing its project, business administrators, leadership and the people on it. Giving work to another branch needs one of the roles above.
- A task has one owning branch (`todos.site_id`); transfer it with `PUT /tasks/:id/placement`. Sub-tasks follow their parent.
- Dashboards count accepted top-level tasks: total = completed + pending; in progress and overdue are part of pending. `from`/`to` keep tasks created by `to` and not finished before `from`.

Endpoints: `GET /tree`; `GET /businesses/:id/dashboard`, `GET /businesses/:id/people`, `PATCH /businesses/:id`, `PUT /businesses/:id/admins/:userId`; `POST|PATCH /regions`, `/branches`, `/departments`, `/teams`, `/projects`; members under `/regions/:id/managers`, `/branches/:id/members`, `/departments/:id/members`, `/teams/:id/members`; `GET /branches/:id/dashboard`; `PUT /people/:userId`; `PUT /tasks/:todoId/placement`. A new business is created with `POST /api/org/businesses`. `POST /api/todos` also takes `site_id`, `department_id`, `team_id`, `project_id`.

## Migrations

SQL files in `src/migrations/` run in filename order and are tracked in the `migrations` table. **Every boot applies the files the database has not seen yet**, so a deploy brings the tables its code needs (`applyPendingMigrations()` in `src/migrations/run.js`: only the SQL files, one at a time under a Postgres advisory lock so two starting instances never race, each file all-or-nothing). With `MIGRATIONS_AUTO` unset the boot also runs the seeds and the board backfill; with `MIGRATIONS_AUTO=false` (Railway) it applies the files and skips those. `npm run migrate` still does the full run by hand. Write migrations additive and safe to repeat. `027_org_todos_approvals.sql` adds the hierarchy columns, task workflow, approvals, to-dos, notification data and FCM token support. `030_unify_tasks_into_todos.sql` makes a task a to-do that belongs to a business: it adds the business, review, approval and warning columns to `todos` and **copies** existing tasks (with their comments, history, warnings, approvals, notifications and chat cards) into it. The old `tasks` and `task_activity` tables are left in place, unused, and can be dropped by a later migration once you are happy with the copy. `031_todo_board_order.sql` stores each person's own board ordering. `032_inbox_sections.sql` lets a section belong to a person (`owner_id`) instead of a list, so the Inbox can have sections.

## AI agents (MCP)

AI agents (Claude and other MCP clients) can work with a person's TaskHub at `<backend>/mcp`. They always run **as that
person**, through the same service functions and permission checks as the web app (`src/services/todoWrites.js`,
`listWrites.js`, `todoTimelineWrites.js`, `recycle.js`: the web routes call them too).

- **Reading** (every connection): `list_my_todos`, `list_todos` (filters, cursor paging; "visible" is everything the person
  may see, the whole app only with the `view_all_todos` permission), `get_todo`, `search_todos`, `list_comments`,
  `list_attachments`, `list_blockers`, `list_lists`, `list_sections`, `list_labels`, `list_businesses`, `get_business`,
  `list_users`, `get_user`, `get_team_monitor`, `get_person_monitor`, `list_recycle_bin`.
- **Writing** (only when `MCP_WRITES_ENABLED=true` **and** the person ticked the unticked option on the sign-in page, scope
  `todos:write`; otherwise these tools are not registered at all). Which write tools exist is limited by `MCP_WRITE_TOOLS`
  (see below). **By default only three can write**, and nothing can edit, finish, assign, comment on or delete:
  - `create_list { name, color?, emoji? }`: a personal list; a list the person already has with that name (any capitals)
    is returned instead (`existed: true`), checked under an advisory lock so two calls at once make one list.
  - `move_todo_to_list { todo_id, list_id }` and `move_todos_to_list { todo_ids[1..60], list_id }`: change only
    `todo_members.list_id / section_id` of the person's own row (and of its sub-tasks, which stay with their parent), through
    `moveTodosToList` in `services/todoWrites.js`. Personal to-dos only (no business task, no sub-task), the list must be the
    person's own, and the to-do must be one the web app lets them edit. All or none: every id is checked first, and if any
    fails nothing is written and the error lists a result per id. A to-do that changes list leaves its section.
  With `MCP_WRITE_TOOLS=all` the full set is offered: `create_todo`, `create_subtask`, `add_comment`, `add_attachment_by_url`
  (https only), `add_blocker`, `create_section`, `update_todo`, `set_todo_status`, `set_todo_done`, `assign_todo`,
  `reorder_todos`, `resolve_blocker`, `update_list`, `update_section`, `rename_label`, `delete_todo`, `delete_comment`,
  `delete_attachment`, `delete_list`, `delete_section`, `delete_label`, `restore_todo`; a comma list (`create_list,update_todo`)
  offers just those. `list_my_mcp_actions` (the audit reader) is offered whenever writing is.
- **Deleting:** a deleted to-do sits in the recycle bin for 90 days (`delete_todo` says so and gives the entry id for
  `restore_todo`). Comments, attachments, lists, sections and labels are archived in `deleted_rows` too but have no restore tool.
- **Everything else:** with `MCP_WRITE_TOOLS=all`, `list_actions`, `describe_action`, `app_read` and `app_change` reach the
  rest of the web and mobile API as the signed-in person (the first three are read tools and are offered to every
  connection). Sign-in, passwords, `login-as`, agent connections and server callbacks are never reachable; answers hide
  password, token and key fields; `app_change` can upload files from https addresses.
- **Audit:** every create, update, delete and restore writes one row to `mcp_audit_log` (user, connection, tool, entity,
  entity id, before / after JSON, `via = 'mcp'`) in the same transaction as the change. The table is append-only.
- **Limits:** 60 write calls per person per 15 minutes (in memory, per server process), on top of the 300 requests per
  15 minutes for everything.

Switch it on with these host variables, then redeploy:

| Variable | Value |
|---|---|
| `OPEN_PASSWORD_RESET` | `false` (required in production) |
| `MCP_ENABLED` | `true` |
| `MCP_ALLOWED_USERNAMES` | pilot usernames, comma separated, or `*` |
| `MCP_PUBLIC_URL` | the public https address, if Railway's own domain is not the one to use |
| `MCP_WRITE_TOOLS` | Which write tools are offered once writes are on: empty = `create_list`, `move_todo_to_list`, `move_todos_to_list` only (default); `all` = every write tool; or a comma list of tool names |
| `MCP_WRITES_ENABLED` | `true` to offer the write tools (default off). Migration 078 adds `agent_grants.scope` and `mcp_audit_log`; connections made before it stay read-only |

A person adds `<backend>/mcp` as a connector in their AI app, signs in on the TaskHub page and presses Allow.
Agent tokens work only on `/mcp` (access 1 hour, refresh 30 days, stored hashed). `GET /api/agents` lists a
person's connections and `DELETE /api/agents/:id` removes one; a password change or deactivation removes all
(database trigger, migration 077). Task text read by an agent is sent to that agent's provider.

## Drive knowledge (migration 114)

The assistants (text and voice) answer from the text of the company's Google Drive files. Setup for the owner: `docs/drive-knowledge-setup.md`. Off until `GOOGLE_DRIVE_SA_JSON` is set (the app starts normally and logs one line).

- **Drive access** `utils/googleDrive.js`: service account, JWT signed with RS256, scope `drive.readonly`, token cached until 2 minutes before expiry, retries on 429/5xx, `listFolder`, `getFile`, `download`, `exportFile`, `changes.list`. Only GET requests are ever made. The key only comes from the environment.
- **Tables** (migration 114, `vector` extension optional): `knowledge_sources`, `knowledge_files`, `knowledge_chunks` (`tsv` generated with the `simple` config, `embedding vector(1536)` + HNSW only where pgvector exists), `knowledge_runs`, `ai_usage` (every OpenAI call made for indexing and for answers: model, tokens, estimated dollars). Only text, chunks and embeddings are stored, never files.
- **Sync** `jobs/knowledgeSync.js` + `services/knowledge/`: every `KNOWLEDGE_SYNC_MINUTES`, one run at a time (Postgres advisory lock). First run per folder lists the tree and saves a start page token; later runs read `changes.list` and keep files whose parents lead up to a configured folder. A file is read again only when its id is new or its modifiedTime / md5 changed; trashed, removed or moved-out files become `deleted` and lose their chunks; a failing file is retried up to 3 times. Extraction: PDF text (pdf-parse; pages with almost no text, scans, go to OpenAI as file input), Excel / Google Sheets as Markdown row blocks with the header repeated, Word / Google Docs, pictures by OpenAI vision (`KNOWLEDGE_VISION_MAX_PER_RUN` per run), text files; other types are `skipped` with the reason. Chunks are about 800 tokens with 100 overlap, never split a table row, and start with `File: | Folder: | Vendor: | Date:`.
- **Tools** (`services/knowledge/tools.js`, in `routes/assistant.js` READ_TOOLS and the voice tools): `search_documents` (vector + keyword + file-name words, merged by reciprocal rank fusion), `open_document` (stored text, paged; a file not yet indexed is read from Drive on the spot and queued), `list_documents`. Results only hold files of businesses the asker may see (leadership and admins see all; members see their business). `POST /api/assistant/chat` and the voice turn return `sources: [{ file_id, name, link, kind }]`.
- **Admin** (`routes/knowledge.js`, administrators only): `GET /api/knowledge/status`, `POST /api/knowledge/sync`, `POST /api/knowledge/reindex` (`{ file_id }`, `{ failed: true }` or `{ all: true }`). `npm run knowledge:sync` / `knowledge:reindex` are for a local database only (they refuse a hosted one). `npm run knowledge:check` runs the whole sync against stand-in Drive and OpenAI servers and a local Postgres.

## Road to opening (migrations 115 and 116)

The hospital build as one network of steps that wait for each other: schedule, critical road, gates, task codes, department status columns and editors. See [docs/hospital-network.md](docs/hospital-network.md). Endpoints: `/api/programmes/*` and `/api/department-tools/*`. The data is loaded by migration 116, generated from `data/hospital/hospital_network.json` by `scripts/build-hospital-network-migration.js`.
