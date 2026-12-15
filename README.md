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

New accounts get `SEED_DEFAULT_PASSWORD` and must change it on first login. An existing account with the same username is placed in the hierarchy instead (its password is untouched). Existing businesses whose names match are reused. The seed runs once (marker `seed:organization-v1` in the `migrations` table); afterwards everything is managed from the app's Organisation screen.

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
| `OPEN_SIGNUP` | Default off. `true` lets anyone make an account (it can then list the staff) |
| `OPEN_PASSWORD_RESET` | Default off. `true` lets anyone set any account's password with no proof of identity |
| `UPLOAD_DIR`, `UPLOAD_MAX_SIZE`, `UPLOAD_BASE_URL`, `CLOUDINARY_*` | Chat attachments |

## Notifications

`src/utils/notify.js` → `notify(userIds, { type, title, body, data })` stores an in-app notification, emits `notification:new` to each user's socket room and sends a push. `src/utils/push.js` sends **data-only** FCM messages to web tokens (the PWA service worker decides whether to show a system notification or an in-app banner) and Expo pushes to native tokens. Chat messages push without being stored; @mentions are stored and push even when a chat is muted.

`data` carries deep-link ids: `conversationId`, `todoId`, `approvalId`.

Jobs: `jobs/overdueNotifications.js` (daily) and `jobs/todoReminders.js` (every minute, for to-dos with a due time).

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
