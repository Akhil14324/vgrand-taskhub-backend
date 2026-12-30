# The hospital's road to opening (migrations 115 and 116)

One network of steps (activities) that wait for each other, for the V Grand hospital build, which opens on Saturday 9 October 2027.
Internal only: no vendor or site logins. Dates, durations, lead times and the cost per day are **estimates** and are labelled so.

## What is where

| Piece | Where |
| --- | --- |
| Schema (programmes, activities, links, checks, long-lead, licences, payments, baselines, delays; task codes, status columns, editors) | `src/migrations/115_programme_network.sql` |
| The hospital data (775 activities, 1,534 links, 33 blocks, 202 block links, 215 checks, 70 templates, 11 long-lead, 8 drawing points, 8 conflicts, 83 date proposals) | `src/migrations/116_hospital_network_data.sql`, **generated** by `node scripts/build-hospital-network-migration.js` from `data/hospital/hospital_network.json` |
| Schedule maths (working days Mon to Sat, FS / SS / FF with lags, float, critical road) | `src/services/programmeSchedule.js` (pure, tested) |
| Programme rules (recalculate, why blocked, what it unblocks, cost of delay, gates, start and done) | `src/services/programme.js`, `programmeExtras.js`, routes in `src/routes/programmes.js` (`/api/programmes`) |
| Task codes (C12.07), ordering, links, status columns, custom columns, editors, vendors who quoted | `src/services/taskCodes.js`, `deptTools.js`, `src/routes/departmentTools.js` (`/api/department-tools`) |
| Daily look-ahead, licence renewals, Saturday sheet notice | `src/jobs/programmeLookahead.js` |
| Assistant and voice tools | `src/services/programmeTools.js` |
| Reference drawing | `docs/hospital/Hospital connections flowchart.pdf` |

## Rules worth knowing

- **Loaded as done:** only the 12 activities the JSON marks done (excavation, foundation, cellar columns and walls; Akhil, 20 Dec, to confirm on site). Two more are in progress. Nothing else is ticked.
- **Tasks:** an activity that is a phase 1 task points at it. Every other step (360) gets a TaskHub task by 116, under its department and category, with no owner. An existing task's status, title and due date are never changed; due dates are only *proposed* ("Dates to approve").
- **Gates warn by default:** starting or finishing a step whose predecessors are open shows what is open and asks for a short reason (logged as `gate_override`). `gate_mode = 'block'` lets only an administrator go ahead.
- **Milestones that are only markers** (the data date, "structure complete") are transparent: what waits for them waits for what is open before them. A milestone that is a task of its own (floor plans, soft opening) blocks until it is ticked.
- **Ticking the task or the step is the same thing:** completing a linked task anywhere (My work, Departments, the task window) finishes the activity with today's date, and finishing the activity finishes the task, through one write path (`finishTodo`), with no loop.
- **Conditions:** `blood_storage_day1` is off. Its steps stay visible and grey and are left out of the opening's backward pass; turning it on links them to "Licences needed to open in hand" (opening 2027-10-11, one working day late).
- **Department tasks have no owner** and stay off personal lists (My work, Top three, personal boards, carry-forward, personal reminders) **in businesses that have department editors** (the hospital). Other businesses are unchanged. The old owners are kept in `department_owner_backup`.
  - **Except the lead** (2026-12-27): while daily accountability is on with `dept_tasks_on_lead_list` (both in `report_settings`), a department task with an assignee shows on that person's lists, and its assignment, due, overdue and reminder notices go to them instead of the editors. No lead is assigned automatically, and who can see a task is unchanged.
- **Department editors** (`department_editors`: kaushal, akhil, vamsi_krishna, deepika_m) see and change every department task in the business, even when they are not members of it. Gates still warn them and they can always go ahead with a reason.

## Reproduced numbers (local database, never the live one)

Early opening 2027-09-23, 14 working days of float, 65 critical steps. Blood storage on: 2027-10-11. Six more working days on the reinforcement of slabs 1st to 5th: 2027-10-21. Four more days per slab: 2027-10-12 (float -2).

## Checking it

`npm test` for the unit tests. `NETWORK_CHECK_ADMIN_URL=postgres://postgres:pw@localhost:5432/postgres npm run network:check` builds scratch databases on **localhost only**, runs migrations 001 to 116 and checks the API (road, gates, sensitivity, task codes, ordering, status columns, vendor panel, baseline, delays, weekly sheet, licences, payments, export). It refuses a database that is not on localhost.

## Fixes after the code review (migration 117, 2026-12-20)

- **Delay cost** is worked out again (`programme.whatIf`): the slip is the working days the new early opening falls after the target opening (the promised date less the rain allowance), never after today's early opening. A step with float does not move the opening (H505 + 20 days: 0 days, Rs 0); four more days on every slab from the 1st floor up gives 2027-10-12, 2 working days past 9 Oct, Rs 3,28,768. The assistant's slab scenario uses the same rule.
- **Editors** control department tasks only: `accessFor` no longer gives them the whole business, `VISIBLE` reads a negative business id in `$3` as "department tasks of that business", `structure.can_manage` is leadership and managers only, `programme.forActor` checks `department_editors` itself, adding or removing editors is for leadership and the business managers, and the actor cache is cleared when it changes.
- **Vendors:** `POST /department-tools/tasks/:id/vendor-profile { quote_id }` only makes or links the profile; `current-vendor` accepts a quote only from the task's own category and a vendor only if the person may use it and it belongs to the business.
- **Repair data** (117, safe to run twice, 116 untouched): long-lead orders linked to their category and quotes; dismissed proposals with no due date reopened; due dates earlier than the plan can finish and work dates for steps starting within 30 days proposed (never written directly); the frozen "Waits for" line removed from the notes 116 wrote; the 8 record items moved into their category's notes under "--- Records (moved from tasks, 20 Dec 2026) ---" and into the recycle bin; the bed count and Dr NTR Vaidya Seva notes. A phase 1 task that 116 could not find is listed with a NOTICE, not deleted.
- **Proposals:** `syncProposals` never dismisses a task with no due date, and proposes the early finish when the due date is earlier than the plan can finish. A task carries `can_slip_to` (the latest finish) next to its due date.
- **Gate on ticks:** `finishTodo` calls `programme.gateForTodo`: a step with open predecessors answers 409 `{ code: 'gate_open', blocking }` unless the request has `override_reason` (logged as `gate_override`). Same for `POST /todos/:id/toggle` and the Kanban `POST /department-tools/tasks/:id/card`. The global error handler now returns `code` and `blocking`.
- **Department tasks off personal lists:** `GET /api/todos` uses `personal: true`; assignment, due, overdue and reminder notifications of a department task go to the department editors (`notify`).
- **Small:** the skip-photo reason is stored on the event; signing off or marking a check not needed is for leadership and editors; new departments get a code letter and the six status columns (`departmentDefaults.js`); a card stays in the Kanban column it was moved to (`department_item_status`).
- **Glossary:** `glossary_terms` (seeded from `data/glossary.csv`, 119 terms), `GET|POST|PATCH|DELETE /api/glossary` (reading for everyone; writing for leadership and department editors), and `findTerms` (`services/glossary.js`, tested) with the app's rules. `node scripts/build-network-repair-migration.js` regenerates 117.

## Adding a missed step (2026-12-20)

`POST /api/programmes/:id/activities { name, department_id, category_todo_id, kind?, duration_days?, floor_code?, note?, waits_for?: [activityId], unblocks?: [activityId] }` (leadership and department editors). In one transaction it makes the step (key `NEW.n`) and its task under the work category, links it finish-to-start both ways, refuses loops (409 `cycle`), then works the whole plan out again and sets the task's due date to the early finish. A step with nothing after it cannot move the opening; the answer says so (`moves_the_opening`). The code (for example C11.18) follows the other steps of the category. Checked by `network:check partH`.

## Fixing and removing a step (2026-12-20)

`PATCH /api/programmes/:id/activities/:aid` also takes `name`, `kind` (not to or from a milestone), `floor_code` (empty clears it), and `department_id` with `category_todo_id` (the task moves under that category and goes to the end of it). The task's title follows the name. `DELETE /api/programmes/:id/activities/:aid?reconnect=false|true` (default true) takes the step out: its task goes to the recycle bin, every step before it is linked finish-to-start to every step after it, and the plan is worked out again. Refused for milestones and the opening (400) and for finished steps (409 `already_done`). Leadership and department editors only. Checked by `network:check partH`.

## Adding orders, checks and conflicts (2026-12-20)

`POST /api/programmes/:id/long-lead { item, need_on | need_on_activity_id, lead_weeks?, order_by?, category_todo_id?, notes? }` (code L01, L02 ...; order-by is need date less lead weeks when not given, and labelled an estimate), `POST /api/programmes/:id/checks { title, due_on?, gate_activity_id?, template_id?, floor_code?, notes? }` (key CHK.n; due date defaults to the gate step's latest start), `POST /api/programmes/:id/conflicts { title, detail?, todo_ids? }` (code K1, K2 ...). Leadership and department editors only. `POST /issues` (drawing points) already existed. Checked by `network:check partH`.

## Why questions in the assistants (2026-12-21)


## Board and proposed dependencies (2026-12-30)

`GET /api/programmes/:id/board` returns what the Road to opening views draw: each step's status (done, ready, progress, blocked, risk), what it waits for, who is responsible (task assignee, else step owner, else department manager), planned (baseline), forecast and actual dates, the effect on the opening, floor totals and the deadline summary. Worked out on each read; the target date is never changed by it.

`GET|POST /api/programmes/:id/suggestions` proposes dependencies that look missing (`services/programmeInsights.js`: floor readiness, approved drawing, HT power, water). Nothing changes until leadership or a department editor approves; the answer is kept in `programme_link_decisions` (migration 124).

The migration that creates `programme_link_decisions` is not in the repository yet, so no dependency is proposed until that table is added.
