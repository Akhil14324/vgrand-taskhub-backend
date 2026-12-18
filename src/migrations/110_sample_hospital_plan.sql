-- The sample Hospital department, copied from the team's local TaskHub, under the Infra company: the "Construction"
-- goal with its six work categories and steps, the two finished fire tasks, statuses, dates, "Dependent on" links,
-- vendors and their follow-up history. Runs once (tracked in the migrations table), so what the team edits or deletes
-- is never brought back or overwritten. Only adds rows. Every task carries the label "Sample". The sample vendor's
-- made-up phone number is not copied. A database without an Infra company or an owner account is left as it is.
DO $seed$
DECLARE
  data JSONB := $data${ "users": [
  { "id": 1, "username": "apple_manager"
  },
  { "id": 2, "username": "apple_employee"
  },
  { "id": 3, "username": "Superadmin"
  },
  { "id": 4, "username": "vinod"
  },
  { "id": 5, "username": "kaushal"
  },
  { "id": 6, "username": "akhil"
  },
  { "id": 7, "username": "varun"
  },
  { "id": 8, "username": "chandrasekhar"
  },
  { "id": 9, "username": "srinivas"
  },
  { "id": 10, "username": "nagarjuna"
  },
  { "id": 12, "username": "vasavi"
  },
  { "id": 13, "username": "infra.accountant"
  },
  { "id": 14, "username": "shafi"
  },
  { "id": 15, "username": "prudvi"
  },
  { "id": 16, "username": "owner"
  },
  { "id": 11, "username": "ashok"
  }
 ], "todos": [
  { "id": 6, "notes": "", "title": "Fire NOC application", "status": "done", "done_at": "2026-12-16T21:17:25.035798+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-15", "priority": 2, "item_type": "task", "created_at": "2026-12-16T21:17:24.215857+05:30", "created_by": 16, "updated_at": "2026-12-16T21:17:25.038372+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:17:25.038372+05:30", "status_seconds": { "todo": 1
   }, "requires_approval": false
  },
  { "id": 7, "notes": "", "title": "Fire safety execution", "status": "done", "done_at": "2026-12-17T10:19:30.328234+05:30", "done_by": 11, "is_done": true, "due_date": "2026-12-20", "priority": 4, "workflow": { "vendor": "SafeFire Pvt Ltd", "pending": [
     { "done": true, "kind": "drawing", "text": "Sprinkler layout"
     }
    ], "partners": [
     { "done": false, "name": "ABC Builders", "role": "civil contractor"
     }
    ], "follow_up": "2026-12-19", "vendor_id": 1, "approver_id": 16, "next_action": "Send the floor plan", "contact_name": "Ravi", "last_contact": "2026-12-17", "last_response": "Layout ready, floor plan by Monday", "committed_date": "2026-12-21", "contact_status": "awaiting_response", "coordinator_id": 11
   }, "item_type": "task", "created_at": "2026-12-16T21:17:24.407055+05:30", "created_by": 16, "updated_at": "2026-12-17T10:19:30.347449+05:30", "approved_at": "2026-12-17T10:19:30.347449+05:30", "approved_by": 16, "assigned_at": "2026-12-16T21:17:24.407055+05:30", "assignee_id": 11, "review_state": "accepted", "status_since": "2026-12-17T10:19:30.333974+05:30", "submitted_at": "2026-12-17T10:19:23.3+05:30", "submitted_by": 11, "status_seconds": { "todo": 46919, "in_review": 7
   }, "requires_approval": true
  },
  { "id": 8, "notes": "", "title": "Fire Safety", "status": "todo", "is_done": false, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "created_at": "2026-12-16T21:19:23.478609+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-16T21:19:23.487782+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:23.478609+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 9, "notes": "", "title": "Fire safety: vendor identification", "status": "done", "done_at": "2026-12-17T08:22:49.159571+05:30", "done_by": 11, "is_done": true, "due_date": "2026-12-20", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:23.589419+05:30", "created_by": 16, "start_date": "2026-12-16", "started_at": "2026-12-16T21:46:54.809218+05:30", "updated_at": "2026-12-17T08:22:49.187345+05:30", "approved_at": "2026-12-17T08:22:49.187345+05:30", "approved_by": 16, "assigned_at": "2026-12-16T21:22:02.888246+05:30", "assignee_id": 11, "review_state": "accepted", "status_since": "2026-12-17T08:22:49.17437+05:30", "submitted_at": "2026-12-17T08:22:40.681+05:30", "submitted_by": 11, "status_seconds": { "todo": 1651, "in_review": 8, "in_progress": 38146
   }, "requires_approval": false
  },
  { "id": 10, "notes": "", "title": "Fire safety: vendor contact", "status": "todo", "is_done": false, "due_date": "2026-12-22", "priority": 4, "workflow": { "vendor": "SafeFire Pvt Ltd", "vendor_id": 1, "coordinator_id": 11
   }, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:23.696677+05:30", "created_by": 16, "start_date": "2026-12-21", "updated_at": "2026-12-17T10:28:38.635373+05:30", "assigned_at": "2026-12-16T21:22:02.930921+05:30", "assignee_id": 11, "review_state": "accepted", "status_since": "2026-12-16T21:19:23.696677+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 11, "notes": "", "title": "Fire safety: requirement discussion", "status": "todo", "is_done": false, "due_date": "2026-12-25", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:23.779576+05:30", "created_by": 16, "start_date": "2026-12-23", "updated_at": "2026-12-17T10:39:16.902463+05:30", "review_state": "accepted", "status_since": "2026-12-16T10:38:59.908678+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 12, "notes": "", "title": "Fire safety: vendor negotiation", "status": "todo", "is_done": false, "due_date": "2026-12-30", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:23.851354+05:30", "created_by": 16, "start_date": "2026-12-26", "updated_at": "2026-12-16T21:19:23.853668+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:23.851354+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 13, "notes": "", "title": "Fire safety: vendor finalization", "status": "todo", "is_done": false, "due_date": "2027-01-02", "priority": 4, "workflow": { "vendor": "SafeFire Systems", "vendor_id": 2
   }, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:23.932248+05:30", "created_by": 16, "start_date": "2026-12-31", "updated_at": "2026-12-17T10:08:43.566123+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:23.932248+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 14, "notes": "", "title": "Fire safety: coordination with the civil contractor", "status": "todo", "is_done": false, "due_date": "2027-01-07", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:24.004729+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-16T21:19:24.006842+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.004729+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 15, "notes": "", "title": "Fire safety: drawing preparation and approval", "status": "todo", "is_done": false, "due_date": "2027-01-12", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:24.079502+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-16T21:19:24.081271+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.079502+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 16, "notes": "", "title": "Fire safety: site readiness", "status": "todo", "is_done": false, "due_date": "2027-01-17", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:24.153526+05:30", "created_by": 16, "start_date": "2027-01-13", "updated_at": "2026-12-16T21:19:24.155274+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.153526+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 17, "notes": "", "title": "Fire safety: execution", "status": "todo", "is_done": false, "due_date": "2027-02-16", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:24.23306+05:30", "created_by": 16, "start_date": "2027-01-18", "updated_at": "2026-12-16T21:19:24.235058+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.23306+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 18, "notes": "", "title": "Fire safety: inspection and final approval", "status": "todo", "is_done": false, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-16T21:19:24.332656+05:30", "created_by": 16, "start_date": "2027-02-17", "updated_at": "2026-12-16T21:19:24.335432+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.332656+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 19, "notes": "", "title": "Medical Oxygen", "status": "todo", "is_done": false, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "created_at": "2026-12-16T21:19:24.38108+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-16T21:19:24.384388+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.38108+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 20, "notes": "", "title": "Medical oxygen: vendor identification", "status": "done", "done_at": "2026-12-16T21:47:21.838911+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-20", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.463706+05:30", "created_by": 16, "start_date": "2026-12-16", "step_since": "2026-12-16T21:47:21.84954+05:30", "step_state": "awaiting_review", "updated_at": "2026-12-18T11:43:05.263275+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:47:21.843146+05:30", "status_seconds": { "todo": 1677
   }, "requires_approval": false
  },
  { "id": 21, "notes": "", "title": "Medical oxygen: vendor contact", "status": "todo", "is_done": false, "due_date": "2026-12-22", "priority": 1, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.540753+05:30", "created_by": 16, "start_date": "2026-12-21", "updated_at": "2026-12-17T10:39:16.902463+05:30", "assigned_at": "2026-12-16T21:47:58.166751+05:30", "assignee_id": 10, "review_state": "accepted", "status_since": "2026-12-16T10:38:59.908678+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 22, "notes": "", "title": "Medical oxygen: requirement discussion", "status": "todo", "is_done": false, "due_date": "2026-12-25", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.616295+05:30", "created_by": 16, "start_date": "2026-12-23", "updated_at": "2026-12-16T21:19:24.617987+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.616295+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 23, "notes": "", "title": "Medical oxygen: vendor negotiation", "status": "todo", "is_done": false, "due_date": "2027-01-02", "priority": 2, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.700691+05:30", "created_by": 16, "start_date": "2026-12-29", "updated_at": "2026-12-16T21:50:11.332422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.700691+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 24, "notes": "", "title": "Medical oxygen: vendor finalization", "status": "todo", "is_done": false, "due_date": "2027-01-05", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.777771+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-16T21:48:22.167422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.777771+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 25, "notes": "", "title": "Medical oxygen: coordination with the civil contractor", "status": "todo", "is_done": false, "due_date": "2027-01-10", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.847949+05:30", "created_by": 16, "start_date": "2027-01-06", "updated_at": "2026-12-16T21:48:22.167422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.847949+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 26, "notes": "", "title": "Medical oxygen: drawing preparation and approval", "status": "todo", "is_done": false, "due_date": "2027-01-15", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.920138+05:30", "created_by": 16, "start_date": "2027-01-06", "updated_at": "2026-12-16T21:48:22.167422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.920138+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 27, "notes": "", "title": "Medical oxygen: site readiness", "status": "todo", "is_done": false, "due_date": "2027-01-20", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:24.994538+05:30", "created_by": 16, "start_date": "2027-01-16", "updated_at": "2026-12-16T21:48:22.167422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:24.994538+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 28, "notes": "", "title": "Medical oxygen: execution", "status": "todo", "is_done": false, "due_date": "2027-02-19", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:25.068691+05:30", "created_by": 16, "start_date": "2027-01-21", "updated_at": "2026-12-16T21:48:22.167422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.068691+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 29, "notes": "", "title": "Medical oxygen: inspection and final approval", "status": "todo", "is_done": false, "due_date": "2027-02-24", "priority": 4, "item_type": "task", "parent_id": 19, "created_at": "2026-12-16T21:19:25.150717+05:30", "created_by": 16, "start_date": "2027-02-20", "updated_at": "2026-12-16T21:48:22.167422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.150717+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 30, "notes": "", "title": "Plumbing", "status": "todo", "is_done": false, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "created_at": "2026-12-16T21:19:25.207699+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-16T21:19:25.213166+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.207699+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 31, "notes": "", "title": "Plumbing: vendor identification", "status": "done", "done_at": "2026-12-16T21:52:03.131474+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-20", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.29328+05:30", "created_by": 16, "start_date": "2026-12-16", "step_since": "2026-12-16T21:52:03.146079+05:30", "step_state": "awaiting_review", "updated_at": "2026-12-18T11:43:05.716649+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:52:03.13642+05:30", "status_seconds": { "todo": 1958
   }, "requires_approval": false
  },
  { "id": 32, "notes": "", "title": "Plumbing: vendor contact", "status": "todo", "is_done": false, "due_date": "2026-12-22", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.364334+05:30", "created_by": 16, "start_date": "2026-12-21", "updated_at": "2026-12-16T21:19:25.365876+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.364334+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 33, "notes": "", "title": "Plumbing: requirement discussion", "status": "todo", "is_done": false, "due_date": "2026-12-25", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.437589+05:30", "created_by": 16, "start_date": "2026-12-23", "updated_at": "2026-12-16T21:19:25.440259+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.437589+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 34, "notes": "", "title": "Plumbing: vendor negotiation", "status": "todo", "is_done": false, "due_date": "2026-12-30", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.528412+05:30", "created_by": 16, "start_date": "2026-12-26", "updated_at": "2026-12-16T21:19:25.530236+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.528412+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 35, "notes": "", "title": "Plumbing: vendor finalization", "status": "todo", "is_done": false, "due_date": "2027-01-02", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.604173+05:30", "created_by": 16, "start_date": "2026-12-31", "updated_at": "2026-12-16T21:19:25.605916+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.604173+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 36, "notes": "", "title": "Plumbing: coordination with the civil contractor", "status": "todo", "is_done": false, "due_date": "2027-01-07", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.674343+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-16T21:19:25.675946+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.674343+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 37, "notes": "", "title": "Plumbing: drawing preparation and approval", "status": "todo", "is_done": false, "due_date": "2027-01-12", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.745248+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-16T21:19:25.746766+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.745248+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 38, "notes": "", "title": "Plumbing: site readiness", "status": "todo", "is_done": false, "due_date": "2027-01-17", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.820354+05:30", "created_by": 16, "start_date": "2027-01-13", "updated_at": "2026-12-16T21:19:25.822049+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.820354+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 39, "notes": "", "title": "Plumbing: execution", "status": "todo", "is_done": false, "due_date": "2027-02-16", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.896036+05:30", "created_by": 16, "start_date": "2027-01-18", "updated_at": "2026-12-16T21:19:25.898261+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.896036+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 40, "notes": "", "title": "Plumbing: inspection and final approval", "status": "todo", "is_done": false, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "parent_id": 30, "created_at": "2026-12-16T21:19:25.986777+05:30", "created_by": 16, "start_date": "2027-02-17", "updated_at": "2026-12-16T21:19:25.988365+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:25.986777+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 41, "notes": "", "title": "Electrical", "status": "in_progress", "is_done": false, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "created_at": "2026-12-16T21:19:26.033742+05:30", "created_by": 16, "start_date": "2026-12-16", "started_at": "2026-12-16T21:50:19.990028+05:30", "updated_at": "2026-12-17T13:05:44.926996+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:44.926996+05:30", "status_seconds": { "todo": 1762, "blocked": 92, "in_progress": 54915
   }, "requires_approval": false
  },
  { "id": 42, "notes": "", "title": "Electrical: vendor identification", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-20", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.120396+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 43, "notes": "", "title": "Electrical: vendor contact", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-22", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.202326+05:30", "created_by": 16, "start_date": "2026-12-21", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 44, "notes": "", "title": "Electrical: requirement discussion", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-25", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.284802+05:30", "created_by": 16, "start_date": "2026-12-23", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 45, "notes": "", "title": "Electrical: vendor negotiation", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2026-12-30", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.354904+05:30", "created_by": 16, "start_date": "2026-12-26", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 46, "notes": "", "title": "Electrical: vendor finalization", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2027-01-02", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.423048+05:30", "created_by": 16, "start_date": "2026-12-31", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 47, "notes": "", "title": "Electrical: coordination with the civil contractor", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2027-01-07", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.500321+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 48, "notes": "", "title": "Electrical: drawing preparation and approval", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2027-01-12", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.573973+05:30", "created_by": 16, "start_date": "2027-01-03", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 49, "notes": "", "title": "Electrical: site readiness", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2027-01-17", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.657066+05:30", "created_by": 16, "start_date": "2027-01-13", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 50, "notes": "", "title": "Electrical: execution", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2027-02-16", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.730046+05:30", "created_by": 16, "start_date": "2027-01-18", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 51, "notes": "", "title": "Electrical: inspection and final approval", "status": "done", "done_at": "2026-12-17T13:05:35.159602+05:30", "done_by": 16, "is_done": true, "due_date": "2027-02-21", "priority": 4, "item_type": "task", "parent_id": 41, "created_at": "2026-12-16T21:19:26.79863+05:30", "created_by": 16, "start_date": "2027-02-17", "updated_at": "2026-12-17T13:05:35.159602+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:05:35.159602+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 52, "notes": "", "title": "HVAC", "status": "todo", "is_done": false, "due_date": "2027-02-21", "priority": 4, "workflow": { "last_contact": "2026-12-17", "committed_date": "2026-12-19", "contact_status": "follow_up_required"
   }, "item_type": "task", "created_at": "2026-12-16T21:19:26.845863+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-17T10:47:42.764636+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:26.845863+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 53, "notes": "", "title": "HVAC: vendor identification", "status": "todo", "is_done": false, "due_date": "2026-12-15", "priority": 1, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:26.927878+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-17T08:24:19.419931+05:30", "assigned_at": "2026-12-16T21:22:02.959364+05:30", "assignee_id": 11, "review_state": "accepted", "status_since": "2026-12-16T21:19:26.927878+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 54, "notes": "", "title": "HVAC: vendor contact", "status": "todo", "is_done": false, "due_date": "2026-12-17", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:26.998621+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-18T11:40:10.395172+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:26.998621+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 55, "notes": "", "title": "HVAC: requirement discussion", "status": "todo", "is_done": false, "due_date": "2026-12-20", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.06868+05:30", "created_by": 16, "start_date": "2026-12-18", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.06868+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 56, "notes": "", "title": "HVAC: vendor negotiation", "status": "todo", "is_done": false, "due_date": "2026-12-25", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.137686+05:30", "created_by": 16, "start_date": "2026-12-21", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.137686+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 57, "notes": "", "title": "HVAC: vendor finalization", "status": "todo", "is_done": false, "due_date": "2026-12-28", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.204814+05:30", "created_by": 16, "start_date": "2026-12-26", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.204814+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 58, "notes": "", "title": "HVAC: coordination with the civil contractor", "status": "todo", "is_done": false, "due_date": "2027-01-02", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.271505+05:30", "created_by": 16, "start_date": "2026-12-29", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.271505+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 59, "notes": "", "title": "HVAC: drawing preparation and approval", "status": "todo", "is_done": false, "due_date": "2027-01-07", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.33925+05:30", "created_by": 16, "start_date": "2026-12-29", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.33925+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 60, "notes": "", "title": "HVAC: site readiness", "status": "todo", "is_done": false, "due_date": "2027-01-12", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.412727+05:30", "created_by": 16, "start_date": "2027-01-08", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.412727+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 61, "notes": "", "title": "HVAC: execution", "status": "todo", "is_done": false, "due_date": "2027-02-11", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.488003+05:30", "created_by": 16, "start_date": "2027-01-13", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.488003+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 62, "notes": "", "title": "HVAC: inspection and final approval", "status": "todo", "is_done": false, "due_date": "2027-02-16", "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:19:27.558427+05:30", "created_by": 16, "start_date": "2027-02-12", "updated_at": "2026-12-16T21:21:58.470422+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.558427+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 63, "notes": "", "title": "Civil Construction", "status": "todo", "is_done": false, "due_date": "2027-05-27", "priority": 4, "item_type": "task", "created_at": "2026-12-16T21:19:27.607711+05:30", "created_by": 16, "start_date": "2026-12-16", "updated_at": "2026-12-16T21:19:27.611567+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.607711+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 64, "notes": "", "title": "Civil: contractor identification", "status": "todo", "is_done": false, "due_date": "2026-12-22", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:27.694087+05:30", "created_by": 16, "start_date": "2026-12-16", "step_since": "2026-12-18T11:44:48.849871+05:30", "updated_at": "2026-12-18T11:45:02.547044+05:30", "review_state": "accepted", "status_since": "2026-12-18T11:45:02.547044+05:30", "status_seconds": { "todo": 138321
   }, "requires_approval": false
  },
  { "id": 65, "notes": "", "title": "Civil: contractor negotiation and finalization", "status": "todo", "is_done": false, "due_date": "2026-12-29", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:27.762241+05:30", "created_by": 16, "start_date": "2026-12-23", "updated_at": "2026-12-16T21:19:27.763495+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.762241+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 66, "notes": "", "title": "Civil: structural drawings approval", "status": "todo", "is_done": false, "due_date": "2027-01-12", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:27.832329+05:30", "created_by": 16, "start_date": "2026-12-30", "updated_at": "2026-12-16T21:19:27.834485+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.832329+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 67, "notes": "", "title": "Civil: site preparation", "status": "todo", "is_done": false, "due_date": "2027-01-22", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:27.907265+05:30", "created_by": 16, "start_date": "2027-01-13", "updated_at": "2026-12-16T21:19:27.909124+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.907265+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 68, "notes": "", "title": "Civil: foundation", "status": "todo", "is_done": false, "due_date": "2027-02-16", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:27.99707+05:30", "created_by": 16, "start_date": "2027-01-23", "updated_at": "2026-12-16T21:19:27.999287+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:27.99707+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 69, "notes": "", "title": "Civil: structure", "status": "todo", "is_done": false, "due_date": "2027-04-17", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:28.064798+05:30", "created_by": 16, "start_date": "2027-02-17", "updated_at": "2026-12-16T21:19:28.066315+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:28.064798+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 70, "notes": "", "title": "Civil: service openings for the other vendors", "status": "todo", "is_done": false, "due_date": "2027-02-26", "priority": 1, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:28.128976+05:30", "created_by": 16, "start_date": "2027-02-17", "updated_at": "2026-12-17T10:17:23.431788+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:28.128976+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 71, "notes": "", "title": "Civil: masonry and plastering", "status": "todo", "is_done": false, "due_date": "2027-05-22", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:28.19478+05:30", "created_by": 16, "start_date": "2027-04-18", "updated_at": "2026-12-16T21:19:28.196397+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:28.19478+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 72, "notes": "", "title": "Civil: inspection and handover to services", "status": "todo", "is_done": false, "due_date": "2027-05-27", "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-16T21:19:28.260534+05:30", "created_by": 16, "start_date": "2027-05-23", "updated_at": "2026-12-16T21:19:28.262244+05:30", "review_state": "accepted", "status_since": "2026-12-16T21:19:28.260534+05:30", "status_seconds": {}, "requires_approval": false
  },
  { "id": 73, "notes": "", "title": "HVAC: shortlist three vendors", "status": "todo", "is_done": false, "priority": 4, "item_type": "task", "parent_id": 52, "created_at": "2026-12-16T21:58:33.371033+05:30", "created_by": 16, "started_at": "2026-12-17T13:57:45.658242+05:30", "updated_at": "2026-12-17T13:57:54.589694+05:30", "review_state": "accepted", "status_since": "2026-12-17T13:57:54.589694+05:30", "status_seconds": { "todo": 57552, "in_progress": 9
   }, "requires_approval": false
  },
  { "id": 77, "notes": "", "title": "Upto cellar floor", "status": "done", "done_at": "2026-12-18T15:45:33.375584+05:30", "done_by": 11, "is_done": true, "priority": 4, "item_type": "task", "parent_id": 63, "created_at": "2026-12-18T15:33:02.3238+05:30", "created_by": 11, "step_since": "2026-12-18T15:45:33.409135+05:30", "step_state": "awaiting_review", "updated_at": "2026-12-18T15:45:33.409135+05:30", "review_state": "accepted", "status_since": "2026-12-18T15:45:33.390601+05:30", "status_seconds": { "todo": 55
   }, "requires_approval": false
  },
  { "id": 78, "notes": "", "title": "yet to sign agreement and about to vendor finalized", "status": "todo", "is_done": false, "due_date": "2026-12-21", "priority": 4, "item_type": "task", "parent_id": 8, "created_at": "2026-12-18T15:34:45.462974+05:30", "created_by": 11, "updated_at": "2026-12-18T15:35:09.814617+05:30", "review_state": "accepted", "status_since": "2026-12-18T15:34:45.462974+05:30", "status_seconds": {}, "requires_approval": false
  }
 ], "members": [
  { "todo_id": 71, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 68, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 51, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 70, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 52, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 69, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 60, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 22, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 59, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 65, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 73, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 44, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 11, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 42, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 40, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 43, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 9, "user_id": 11, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 9, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 15, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 48, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 26, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 72, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 57, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 61, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 19, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 77, "user_id": 11, "added_by": 11, "is_owner": false, "watching": false
  },
  { "todo_id": 77, "user_id": 16, "added_by": 11, "is_owner": false, "watching": false
  },
  { "todo_id": 30, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 21, "user_id": 10, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 21, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 17, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 28, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 37, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 56, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 54, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 29, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 34, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 67, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 63, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 10, "user_id": 11, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 10, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 35, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 45, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 6, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 39, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 36, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 31, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 50, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 14, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 66, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 13, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 16, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 62, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 41, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 46, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 53, "user_id": 11, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 53, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 32, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 7, "user_id": 11, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 7, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 38, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 12, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 78, "user_id": 11, "added_by": 11, "is_owner": false, "watching": false
  },
  { "todo_id": 78, "user_id": 16, "added_by": 11, "is_owner": false, "watching": false
  },
  { "todo_id": 24, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 25, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 49, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 47, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 20, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 33, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 18, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 64, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 55, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 27, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 23, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 58, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  },
  { "todo_id": 8, "user_id": 16, "added_by": 16, "is_owner": false, "watching": false
  }
 ], "roots": [
  { "todo_id": 6
  },
  { "todo_id": 7
  },
  { "todo_id": 8
  },
  { "todo_id": 19
  },
  { "todo_id": 30
  },
  { "todo_id": 41
  },
  { "todo_id": 52
  },
  { "todo_id": 63
  }
 ], "goaled": [
  { "todo_id": 8
  },
  { "todo_id": 19
  },
  { "todo_id": 30
  },
  { "todo_id": 41
  },
  { "todo_id": 52
  },
  { "todo_id": 63
  }
 ], "goal": { "title": "Construction", "status": "active", "ends_on": "2027-05-27", "keywords": "", "starts_on": "2026-12-16", "description": ""
 }, "links": [
  { "todo_id": 7, "depends_on_id": 6
  },
  { "todo_id": 70, "depends_on_id": 7
  },
  { "todo_id": 58, "depends_on_id": 57
  },
  { "todo_id": 23, "depends_on_id": 57
  },
  { "todo_id": 59, "depends_on_id": 57
  },
  { "todo_id": 60, "depends_on_id": 58
  },
  { "todo_id": 28, "depends_on_id": 27
  },
  { "todo_id": 24, "depends_on_id": 23
  },
  { "todo_id": 16, "depends_on_id": 15
  },
  { "todo_id": 17, "depends_on_id": 16
  },
  { "todo_id": 13, "depends_on_id": 12
  },
  { "todo_id": 16, "depends_on_id": 14
  },
  { "todo_id": 11, "depends_on_id": 10
  },
  { "todo_id": 18, "depends_on_id": 17
  },
  { "todo_id": 54, "depends_on_id": 73
  },
  { "todo_id": 22, "depends_on_id": 21
  },
  { "todo_id": 12, "depends_on_id": 11
  },
  { "todo_id": 32, "depends_on_id": 31
  },
  { "todo_id": 23, "depends_on_id": 22
  },
  { "todo_id": 33, "depends_on_id": 32
  },
  { "todo_id": 34, "depends_on_id": 33
  },
  { "todo_id": 35, "depends_on_id": 34
  },
  { "todo_id": 36, "depends_on_id": 35
  },
  { "todo_id": 37, "depends_on_id": 35
  },
  { "todo_id": 38, "depends_on_id": 36
  },
  { "todo_id": 38, "depends_on_id": 37
  },
  { "todo_id": 39, "depends_on_id": 38
  },
  { "todo_id": 40, "depends_on_id": 39
  },
  { "todo_id": 57, "depends_on_id": 56
  },
  { "todo_id": 56, "depends_on_id": 55
  },
  { "todo_id": 54, "depends_on_id": 53
  },
  { "todo_id": 25, "depends_on_id": 24
  },
  { "todo_id": 26, "depends_on_id": 24
  },
  { "todo_id": 27, "depends_on_id": 25
  },
  { "todo_id": 27, "depends_on_id": 26
  },
  { "todo_id": 29, "depends_on_id": 28
  },
  { "todo_id": 14, "depends_on_id": 13
  },
  { "todo_id": 15, "depends_on_id": 13
  },
  { "todo_id": 71, "depends_on_id": 70
  },
  { "todo_id": 43, "depends_on_id": 42
  },
  { "todo_id": 55, "depends_on_id": 54
  },
  { "todo_id": 21, "depends_on_id": 20
  },
  { "todo_id": 66, "depends_on_id": 65
  },
  { "todo_id": 65, "depends_on_id": 64
  },
  { "todo_id": 67, "depends_on_id": 66
  },
  { "todo_id": 68, "depends_on_id": 67
  },
  { "todo_id": 69, "depends_on_id": 68
  },
  { "todo_id": 71, "depends_on_id": 69
  },
  { "todo_id": 72, "depends_on_id": 71
  },
  { "todo_id": 60, "depends_on_id": 59
  },
  { "todo_id": 61, "depends_on_id": 60
  },
  { "todo_id": 62, "depends_on_id": 61
  },
  { "todo_id": 10, "depends_on_id": 9
  },
  { "todo_id": 44, "depends_on_id": 43
  },
  { "todo_id": 45, "depends_on_id": 44
  },
  { "todo_id": 46, "depends_on_id": 45
  },
  { "todo_id": 47, "depends_on_id": 46
  },
  { "todo_id": 48, "depends_on_id": 46
  },
  { "todo_id": 49, "depends_on_id": 47
  },
  { "todo_id": 49, "depends_on_id": 48
  },
  { "todo_id": 50, "depends_on_id": 49
  },
  { "todo_id": 51, "depends_on_id": 50
  }
 ], "vendors": [
  { "id": 1, "kind": "vendor", "name": "SafeFire Pvt Ltd", "trade": "Fire safety", "contact_name": "Ravi"
  },
  { "id": 2, "kind": "vendor", "name": "SafeFire Systems"
  }
 ], "talks": [
  { "notes": "Asked for the sprinkler layout", "channel": "call", "todo_id": 7, "response": "Will send it on Friday", "follow_up": "2026-12-19", "vendor_id": 1, "created_at": "2026-12-17T10:08:56.73721+05:30", "created_by": 16, "status_after": "awaiting_response", "committed_date": "2026-12-19"
  },
  { "notes": "Chased the floor plan and the sprinkler layout", "channel": "whatsapp", "todo_id": 7, "response": "Layout ready, floor plan by Monday", "follow_up": "2026-12-19", "vendor_id": 1, "created_at": "2026-12-17T10:18:23.98483+05:30", "created_by": 16, "status_after": "awaiting_response", "committed_date": "2026-12-21"
  },
  { "channel": "whatsapp", "todo_id": 52, "created_at": "2026-12-17T10:46:56.325102+05:30", "created_by": 16, "status_after": "contacted"
  },
  { "channel": "whatsapp", "todo_id": 52, "created_at": "2026-12-17T10:47:42.760864+05:30", "created_by": 16, "status_after": "follow_up_required", "committed_date": "2026-12-19"
  }
 ], "blockers": [
  { "kind": "issue", "note": "Waiting for the electrical load approval", "todo_id": 41, "raised_at": "2026-12-16T21:48:48.261255+05:30", "raised_by": 16, "resolved_at": "2026-12-16T21:50:19.948704+05:30", "resolved_by": 16
  }
 ]
}$data$;
  biz INT;
  owner_user INT;
  dept INT;
  board INT;
  goal INT;
  who JSONB := '{}';   -- sample user id -> user id here (matched by username, else the owner)
  made JSONB := '{}';  -- sample task id -> task id here
  seller JSONB := '{}';
  x JSONB;
  t todos%ROWTYPE;
  w JSONB;
  new_id INT;
  parent_new INT;
BEGIN
  SELECT id INTO biz FROM businesses WHERE name ILIKE '%infra%' ORDER BY id LIMIT 1;
  SELECT id INTO owner_user FROM users WHERE status = 'active' AND (LOWER(username) = 'owner' OR role = 'super_admin')
    ORDER BY (LOWER(username) = 'owner') DESC NULLS LAST, id LIMIT 1;
  IF biz IS NULL OR owner_user IS NULL THEN
    RETURN;
  END IF;

  FOR x IN SELECT * FROM jsonb_array_elements(data->'users') LOOP
    who := who || jsonb_build_object(x->>'id',
      COALESCE((SELECT id FROM users WHERE LOWER(username) = LOWER(x->>'username') LIMIT 1), owner_user));
  END LOOP;

  SELECT id INTO dept FROM departments
    WHERE business_id = biz AND LOWER(name) = 'hospital' AND archived_at IS NULL ORDER BY id LIMIT 1;
  IF dept IS NULL THEN
    INSERT INTO departments (business_id, name, sort_order, created_by)
    VALUES (biz, 'Hospital', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM departments WHERE business_id = biz), owner_user)
    RETURNING id INTO dept;
  END IF;
  SELECT id INTO board FROM boards WHERE business_id = biz AND is_default;

  SELECT id INTO goal FROM goals
    WHERE department_id = dept AND LOWER(title) = LOWER(data->'goal'->>'title') AND status = 'active' ORDER BY id LIMIT 1;
  IF goal IS NULL THEN
    INSERT INTO goals (title, description, keywords, scope, business_id, department_id, owner_id, starts_on, ends_on)
    VALUES (data->'goal'->>'title', COALESCE(data->'goal'->>'description', ''), COALESCE(data->'goal'->>'keywords', ''),
            'business', biz, dept, owner_user, (data->'goal'->>'starts_on')::date, (data->'goal'->>'ends_on')::date)
    RETURNING id INTO goal;
  END IF;

  FOR x IN SELECT * FROM jsonb_array_elements(data->'vendors') LOOP
    SELECT id INTO new_id FROM vendors WHERE business_id = biz AND LOWER(name) = LOWER(x->>'name') ORDER BY id LIMIT 1;
    IF new_id IS NULL THEN
      INSERT INTO vendors (business_id, name, kind, trade, contact_name, created_by)
      VALUES (biz, x->>'name', x->>'kind', x->>'trade', x->>'contact_name', owner_user) RETURNING id INTO new_id;
    END IF;
    seller := seller || jsonb_build_object(x->>'id', new_id);
  END LOOP;

  FOR x IN SELECT * FROM jsonb_array_elements(data->'todos') LOOP
    t := jsonb_populate_record(NULL::todos, x);
    IF t.parent_id IS NULL THEN
      parent_new := NULL;
      -- A task the department already has is left alone, with everything under it.
      CONTINUE WHEN EXISTS (SELECT 1 FROM todos o JOIN task_classifications c ON c.todo_id = o.id
                             WHERE c.department_id = dept AND o.parent_id IS NULL AND LOWER(o.title) = LOWER(t.title));
    ELSE
      parent_new := (made->>t.parent_id::text)::int;
      CONTINUE WHEN parent_new IS NULL;
    END IF;

    w := t.workflow;
    IF w ? 'vendor_id' THEN w := jsonb_set(w, '{vendor_id}', COALESCE(seller->(w->>'vendor_id'), 'null')); END IF;
    IF w ? 'approver_id' THEN w := jsonb_set(w, '{approver_id}', COALESCE(who->(w->>'approver_id'), 'null')); END IF;
    IF w ? 'coordinator_id' THEN w := jsonb_set(w, '{coordinator_id}', COALESCE(who->(w->>'coordinator_id'), 'null')); END IF;

    INSERT INTO todos (created_by, title, notes, parent_id, business_id, board_id, labels, status, priority, is_done,
      done_at, done_by, due_date, start_date, deadline_date, assignee_id, assigned_at, started_at, status_since,
      status_seconds, requires_approval, review_state, submitted_by, submitted_at, approved_by, approved_at,
      step_state, step_since, item_type, workflow, created_at, updated_at)
    VALUES (COALESCE((who->>t.created_by::text)::int, owner_user), t.title, COALESCE(t.notes, ''), parent_new, biz, board,
      ARRAY['Sample'], t.status, t.priority, t.is_done, t.done_at, (who->>t.done_by::text)::int, t.due_date,
      t.start_date, t.deadline_date, (who->>t.assignee_id::text)::int, t.assigned_at, t.started_at, t.status_since,
      COALESCE(t.status_seconds, '{}'::jsonb), t.requires_approval, t.review_state, (who->>t.submitted_by::text)::int,
      t.submitted_at, (who->>t.approved_by::text)::int, t.approved_at, t.step_state, t.step_since,
      COALESCE(t.item_type, 'task'), w, t.created_at, t.updated_at)
    RETURNING id INTO new_id;
    made := made || jsonb_build_object(t.id::text, new_id);
  END LOOP;

  INSERT INTO todo_members (todo_id, user_id, added_by, watching, is_owner)
  SELECT (made->>(m->>'todo_id'))::int, (who->>(m->>'user_id'))::int, (who->>(m->>'added_by'))::int,
         COALESCE((m->>'watching')::boolean, FALSE), COALESCE((m->>'is_owner')::boolean, FALSE)
    FROM jsonb_array_elements(data->'members') m WHERE made ? (m->>'todo_id')
  ON CONFLICT DO NOTHING;

  INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at)
  SELECT (made->>(r->>'todo_id'))::int, dept, owner_user, NOW()
    FROM jsonb_array_elements(data->'roots') r WHERE made ? (r->>'todo_id')
  ON CONFLICT (todo_id) DO UPDATE SET department_id = EXCLUDED.department_id;

  INSERT INTO goal_tasks (todo_id, goal_id, linked_by, source)
  SELECT (made->>(g->>'todo_id'))::int, goal, owner_user, 'manual'
    FROM jsonb_array_elements(data->'goaled') g WHERE made ? (g->>'todo_id')
  ON CONFLICT (todo_id) DO NOTHING;

  INSERT INTO todo_dependencies (todo_id, depends_on_id, created_by)
  SELECT (made->>(l->>'todo_id'))::int, (made->>(l->>'depends_on_id'))::int, owner_user
    FROM jsonb_array_elements(data->'links') l WHERE made ? (l->>'todo_id') AND made ? (l->>'depends_on_id')
  ON CONFLICT DO NOTHING;

  INSERT INTO vendor_communications (todo_id, vendor_id, channel, status_after, notes, response, committed_date, follow_up, created_by, created_at)
  SELECT (made->>(k.todo_id::text))::int, (seller->>(k.vendor_id::text))::int, k.channel, k.status_after, k.notes, k.response,
         k.committed_date, k.follow_up, COALESCE((who->>k.created_by::text)::int, owner_user), k.created_at
    FROM jsonb_array_elements(data->'talks') e, jsonb_populate_record(NULL::vendor_communications, e) k
   WHERE made ? (k.todo_id::text);

  INSERT INTO todo_blockers (todo_id, kind, note, raised_by, raised_at, resolved_by, resolved_at)
  SELECT (made->>(b.todo_id::text))::int, b.kind, b.note, (who->>b.raised_by::text)::int, b.raised_at,
         (who->>b.resolved_by::text)::int, b.resolved_at
    FROM jsonb_array_elements(data->'blockers') e, jsonb_populate_record(NULL::todo_blockers, e) b
   WHERE made ? (b.todo_id::text);
END
$seed$;
