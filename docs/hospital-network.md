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
- **Department editors** (`department_editors`: kaushal, akhil, vamsi_krishna, deepika_m) see and change every department task in the business, even when they are not members of it. Gates still warn them and they can always go ahead with a reason.

## Reproduced numbers (local database, never the live one)

Early opening 2027-09-23, 14 working days of float, 65 critical steps. Blood storage on: 2027-10-11. Six more working days on the reinforcement of slabs 1st to 5th: 2027-10-21. Four more days per slab: 2027-10-12 (float -2).

## Checking it

`npm test` for the unit tests. `NETWORK_CHECK_ADMIN_URL=postgres://postgres:pw@localhost:5432/postgres npm run network:check` builds scratch databases on **localhost only**, runs migrations 001 to 116 and checks the API (road, gates, sensitivity, task codes, ordering, status columns, vendor panel, baseline, delays, weekly sheet, licences, payments, export). It refuses a database that is not on localhost.
