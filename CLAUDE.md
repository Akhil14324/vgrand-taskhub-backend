# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Node/Express + PostgreSQL + Socket.IO backend for TaskHub (CommonJS, plain JavaScript, no linter or build step). The client is a separate repo, `Taskhub-mobile` (sibling folder, web/PWA only): an API or socket contract change usually needs edits in both, and `Taskhub-mobile/CLAUDE.md` is the longer description of how the client uses each endpoint. `README.md` documents the REST routes, the socket event contract and the env variables; it is partly stale (it still mentions Expo native push, and the client has dropped some modules whose routes remain here).

## Commands

- `npm install`, `cp .env.example .env`, then `npm run dev` (nodemon) or `npm start`. The server refuses to start unless `JWT_SECRET` is set and at least 32 characters.
- `npm test` runs `node --test` (built-in runner, tests sit next to the code as `*.test.js`). One file: `node --test src/utils/timeline.test.js`. One test: `node --test --test-name-pattern="<text>" src/utils/timeline.test.js`.
- `npm run migrate` applies migrations plus the one-time seeds by hand. `npm run manifest` runs `src/scripts/manifest.js` (has its own test). Other scripts: `seed:review`, `seed:elite-homes`.
- There is no lint. The quickest syntax check is `node --check <file>`.
- **Pre-push guard:** after a fresh clone, copy `scripts/git-hooks/pre-push` to `.git/hooks/pre-push`. A push to `main` runs `npm test` and `node --check` on every `src/**/*.js` and is refused if either fails (`git push --no-verify` skips it). `main` auto-deploys to Railway, so a file that does not parse crashes production on boot.

## Architecture

- **Boot** (`src/server.js`): one big file that mounts every router from `src/routes/`, sets up CORS from `CLIENT_URL` (comma-separated allowlist, also used for Socket.IO), `helmet`, rate limits, `requestId`, then starts the schedulers from `src/jobs/` (`schedule*()` each; reminders every minute, overdue and brief daily, `processAlerts` hourly 09:00-11:00) and the socket server from `src/socket/index.js`. Adding a route means requiring and mounting it here.
- **Layers:** `routes/` are thin Express handlers, `services/` hold the multi-query logic (`todoQueries.js` is the shared to-do `SELECT` and `listTodos` / `getTodoFor`, `todoAccess.js` the permission rules, `boards.js` / `boardBuild.js` / `boardImport.js` the board engine, `monitor.js` the Team monitor, `dependencies.js` task dependencies), `utils/` are mostly pure functions with unit tests. Put new logic in a pure `utils/` or `services/` module with a test rather than in a route.
- **One item, two kinds.** A to-do with no `business_id` is personal (visible through `todo_members`); with one it is a business task (the whole business sees it, leadership sees every business). The old `tasks` tables are unused leftovers (migration 030). Boards (migration 055 on) are views over to-dos: `todos.board_id` for business boards, and a per-person `my_todos` board that lists personal to-dos by `todo_lists` without copying anything.
- **Permissions are computed here.** Every to-do response carries `permissions` flags (`can_edit`, `can_approve`, `can_decline`, ...) from `services/todoAccess.js`, and the client never re-derives them. The chain of command is `utils/org.js` / `utils/orgTree.js` (level 0 system owner, 1 Chairman ... 8 Intern; only someone strictly more senior can manage someone else). Team monitor visibility follows the same hierarchy: nobody sees upward. Module access beyond role goes through `hasPermission(actor, key, ...)` in `utils/permissions.js`; the feature switches are in `utils/features.js`.
- **Auth and actor context:** `middleware/auth.js` `authenticate` verifies the JWT (the user row is cached in memory for a short time) and runs the request inside `runAsActor()` (`utils/actorContext.js`, AsyncLocalStorage) so `utils/notify.js` knows who caused a notification. Jobs have no actor. AI agents (MCP) use separate tokens that work only on `/mcp` (`routes/agentOAuth.js`, `routes/mcp.js`, read-only tools).
- **Realtime and notifications:** every socket joins `user:<id>` and `conv:<id>` rooms. A to-do change is announced with `todo:changed` (`{ todoId, action }`; `todoId: 0` makes the client reload everything) and a board change with `board:changed`. `notify(userIds, { type, title, body, data })` stores the notification, emits `notification:new` and sends a data-only FCM push (`utils/push.js`); `data` carries the deep-link ids the client opens. The socket contract lives in `README.md` and in the client's `ChatContext.jsx`: keep both in step when you add an event.
- **Status and timeline.** Statuses are `todo`, `in_progress`, `blocked`, `in_review`, `on_hold`, `done`. Status moves go through `setStatus()` and are logged to `todo_events` (`kind = 'status'`, `from_value`, `to_value`, time) by `services/todoTimeline.js` / `logEvent`; that table is the history, while `todos.status` is only the current state. `done_at` is set on completion and cleared on reopen.
- **Time and dates:** "today" and reminders use `APP_TIMEZONE` (default `Asia/Kolkata`); SQL compares `done_at AT TIME ZONE $tz` to a date. Dates travel as `YYYY-MM-DD` strings.

## Mirrored client code

Some logic exists on both sides and must be changed together (the backend copy has the tests): `utils/timeline.js` (`todoHealth()`), `services/processes.js` (stalled / weighted progress), `utils/boardDashboard.js` (filter, metric and axis lists; the server allow-lists what the client computes), `utils/columns.js` (the 20 named colours), `utils/buddyProfile.js` (`cleanBuddy`), `utils/timebox.js` (slot maths). Board view settings are validated by `cleanViewSettings`; a new setting must be added there or it is silently dropped.

## Migrations

SQL files in `src/migrations/` run in filename order and are recorded in the `migrations` table; **every boot applies the pending ones** (`applyPendingMigrations()` in `migrations/run.js`, under a Postgres advisory lock, each file all-or-nothing). With `MIGRATIONS_AUTO=false` (Railway) boot applies the files only and skips seeds and backfills; `npm run migrate` does the full run. Number the next file after the highest existing one (two files may share a number, e.g. 013 and 065, but avoid it), keep it additive and safe to repeat, and use the direct (non-pooled) `DIRECT_URL` for manual runs.

## Environment

See `.env.example`. Names that matter: `DATABASE_URL` / `DIRECT_URL`, `DATABASE_SSL`, `JWT_SECRET`, `CLIENT_URL`, `APP_TIMEZONE`, `FIREBASE_*`, `SEED_ORGANIZATION` / `SEED_DEFAULT_PASSWORD`, `UPLOAD_*` / `CLOUDINARY_*`, `OPEN_PASSWORD_RESET` (must be `false` in production), `MCP_ENABLED` / `MCP_ALLOWED_USERNAMES` / `MCP_PUBLIC_URL`, and the `CLAUDE_*` set for the "Run with Claude" feature (`routes/claude.js`, dispatches `.github/workflows/claude-task.yml` in each repo).
