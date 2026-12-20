-- Migration: 113_hospital_phase1_data.sql
-- The hospital's phase 1 work, loaded for Kaushal's team to run from TaskHub Departments: 37 work categories and their
-- tasks (446 items), 72 quotes, and 11 existing TaskHub tasks put in a department. Built like 110_sample_hospital_plan.sql:
-- the data is embedded below, ids are worked out at run time, users are found by username (never by id).
--
-- Nothing is loaded as finished or finalised: every task is Not started and every quote is Received or Awaited, never
-- Selected. "Our read" (Looks done / Under way / Not started) is only a hint kept in workflow.last_response so people
-- can tick what is really done. Safe to run twice: a task with the same title under the same parent in its department,
-- and a quote with the same vendor and title on the same task, are skipped. Only adds rows; the 11 existing tasks
-- only get a department (their status, owner, dates and text are not touched). A person not found by username leaves
-- the task unassigned and is printed as a NOTICE. One transaction (the migration runner sends the file as one query).
DO $seed$
DECLARE
  data JSONB := $data${
 "departments": [
  "Construction & MEP",
  "Purchase & Vendors",
  "Approvals & Licences",
  "Finance & Loan",
  "Hospital Setup & Handover",
  "HR & Doctors"
 ],
 "items": [
  {
   "key": "H001",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Site status and civil works",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Write down which floor slab is being cast and the next pour date",
    "last_response": "Our read: Under way. Cellar + ground + 4 floors, about 86,400 sq ft (bank report: 1,10,800 sft). Civil is a Rs 28.14 crore lump sum in the bank report."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H002",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Record the floor-by-floor progress (which slabs are cast)",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 1,
   "owner_username": "ashok",
   "due_date": "2026-12-22",
   "workflow": {
    "next_action": "Ask the site engineer and update here every week",
    "pending": [
     {
      "kind": "document",
      "text": "Floor progress",
      "done": false
     }
    ],
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H003",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Next slab pour date",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 1,
   "owner_username": "ashok",
   "due_date": "2026-12-22",
   "workflow": {
    "next_action": "Get the date; every trade sleeve must be marked before it",
    "pending": [
     {
      "kind": "decision",
      "text": "Pour date",
      "done": false
     }
    ],
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H004",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Steel order: placed or pending",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 2,
   "owner_username": "nagarjuna",
   "due_date": "2026-12-24",
   "workflow": {
    "next_action": "Confirm with Nagarjuna anna (old TaskHub asks #72 and #128)",
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H005",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Cement PO: NCL Industries, OPC 53, 108 MT at Rs 260 per bag (7 Oct)",
   "status": "todo",
   "our_read": "Looks done (to confirm)",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "next_action": "Confirm delivered and billed",
    "vendor": "NCL Industries",
    "last_response": "Our read: Looks done (to confirm). PO placed 7 Oct; delivery within 15 days."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H006",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Structural design: RR Associates (Rs 4 per sq ft)",
   "status": "todo",
   "our_read": "Looks done (to confirm)",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "vendor": "RR Associates",
    "last_response": "Our read: Looks done (to confirm). Offer 14 Aug."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H007",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Building permission drawings: Mr Design & Draft (Rs 3.5 lakh + GST)",
   "status": "todo",
   "our_read": "Looks done (to confirm)",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Check how much is paid",
    "vendor": "Mr Design and Draft",
    "last_response": "Our read: Looks done (to confirm). Offer 2 Sep; payment 30/40/30."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H008",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Civil service openings (sleeves) for every trade before each pour",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "ashok",
   "due_date": "2027-01-24",
   "workflow": {
    "next_action": "Keep one sleeve checklist per floor",
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H009",
   "department": "Construction & MEP",
   "parent_key": "H001",
   "title": "Masonry and plastering",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2027-04-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Hospital construction plan"
  },
  {
   "key": "H010",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Architecture and drawings",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the electrical drawings first",
    "last_response": "Our read: Under way. Floor plans updated 8 Dec (6 pages)."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H011",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Floor plans (updated 8 Dec)",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H012",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Electrical drawings and cable list",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2026-12-23",
   "workflow": {
    "next_action": "Ask the consultant",
    "pending": [
     {
      "kind": "drawing",
      "text": "Electrical drawings and cable list",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H013",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Medical gas drawing (gas shaft and gas yard confirmed by the architect)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2026-12-26",
   "workflow": {
    "next_action": "Send the 490-point gas plan to the architect",
    "pending": [
     {
      "kind": "drawing",
      "text": "Medical gas drawing",
      "done": false
     }
    ],
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H014",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Plumbing drawing with STP/ETP tank positions",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "ashok",
   "due_date": "2027-01-10",
   "workflow": {
    "next_action": "Wait for the STP choice",
    "pending": [
     {
      "kind": "drawing",
      "text": "Plumbing drawing with STP/ETP tank positions",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H015",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "AC drawing (unit per room, sleeves, drains)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "next_action": "Use the AC plan units per room",
    "pending": [
     {
      "kind": "drawing",
      "text": "AC drawing",
      "done": false
     }
    ],
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H016",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Fire fighting drawing (hydrant, sprinkler, alarm)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "next_action": "Ask Super Technologies",
    "pending": [
     {
      "kind": "drawing",
      "text": "Fire fighting drawing",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H017",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Lift shaft and pit sizes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "ashok",
   "due_date": "2027-01-17",
   "workflow": {
    "next_action": "Get sizes from KONE and a bed-lift maker",
    "pending": [
     {
      "kind": "drawing",
      "text": "Lift shaft and pit sizes",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H018",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "Radiation shielding layout (CT, cath lab, X-ray, mammography)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-02-28",
   "workflow": {
    "next_action": "Ask the imaging vendors for room layouts",
    "pending": [
     {
      "kind": "drawing",
      "text": "Radiation shielding layout",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H019",
   "department": "Construction & MEP",
   "parent_key": "H010",
   "title": "MRI room layout and RF cage",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-02-28",
   "workflow": {
    "next_action": "Philips and United Imaging layouts exist; pick one after the MRI decision",
    "pending": [
     {
      "kind": "drawing",
      "text": "MRI room layout and RF cage",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H020",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Electrical and power backup",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": "2027-01-24",
   "workflow": {
    "next_action": "Get the electrical drawings and cable list",
    "last_response": "Our read: Under way. First trade in the order: conduits and earthing go into every pour. Main LT panels in bank report: Sree Lakshmi Rs 7.57 lakh incl GST."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H021",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: vendor identification",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2026-12-24",
   "workflow": {
    "next_action": "Find a fourth cable vendor",
    "last_response": "Our read: Under way. Have: Sree Lakshmi Power Controls (Guntur). Found by search: Vijay Electrical Distributors (Vijayawada), Ebeenezer Electrical Works (Guntur). Fourth not found."
   },
   "notes": ""
  },
  {
   "key": "H022",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: vendor contact",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2026-12-27",
   "workflow": {
    "next_action": "Send the cable list to all of them",
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H023",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: requirement discussion",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2026-12-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H024",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: vendor negotiation",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H025",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: vendor finalization",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H026",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H027",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: drawing preparation and approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H028",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H029",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H030",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H031",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electrical vendor agreement (same format as the fire agreement)",
   "status": "todo",
   "our_read": "Under way (to confirm)",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2026-12-24",
   "workflow": {
    "next_action": "Vamsi finishes; Akhil reviews",
    "pending": [
     {
      "kind": "document",
      "text": "Agreement draft",
      "done": false
     }
    ],
    "last_response": "Our read: Under way (to confirm)."
   },
   "notes": "Source: Intern plan 18 Dec"
  },
  {
   "key": "H032",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Lock the copper price for 3 months (small advance, pay against bills)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Company and advance amount",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Kaushal anna call 14 Dec"
  },
  {
   "key": "H034",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Transformer 11 kV / 433 V, 1000 kVA with HT breaker panel: get 3 quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Transformer 11 kV / 433 V, 1000 kVA with HT breaker panel",
      "done": false
     }
    ],
    "last_response": "Our read: Not started. Not in the bank report budget."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H035",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Diesel generators 2 x 500 kVA silent with auto changeover: get 3 quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Diesel generators 2 x 500 kVA silent with auto changeover",
      "done": false
     }
    ],
    "last_response": "Our read: Not started. Not in the bank report budget."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H036",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "UPS 3 x 60 kVA (N+1) for OT, ICU and IT: get 3 quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-17",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "UPS 3 x 60 kVA (N+1) for OT, ICU and IT",
      "done": false
     }
    ],
    "last_response": "Our read: Not started. Not in the bank report budget."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H037",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "UPS for CT (90 kVA), MRI (80 kVA) and cath lab (100 kVA): get quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "UPS for CT (90 kVA), MRI (80 kVA) and cath lab (100 kVA)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started. Not in the bank report budget."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H038",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Floor distribution boards and armoured copper cabling: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Floor distribution boards and armoured copper cabling",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H039",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Hospital LED light fittings (IP65 for OT and ICU): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "deepika_m",
   "due_date": "2027-02-15",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Hospital LED light fittings (IP65 for OT and ICU)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H040",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Lightning protection and earthing pits: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "deepika_m",
   "due_date": "2027-01-17",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Lightning protection and earthing pits",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H041",
   "department": "Construction & MEP",
   "parent_key": "H020",
   "title": "Electricity board HT connection application",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-02-28",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H042",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Medical gas pipeline (oxygen, vacuum, medical air, nitrous oxide)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "next_action": "Kaushal anna checks Bharath's revised quote",
    "last_response": "Our read: Under way. Plan: about 490 outlet points, about Rs 60.6 lakh before GST, plant room on the ground floor, gas removal in every OT. Bharath leads."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H043",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: vendor identification",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done. Bharath (Ongole), Alpine (Vijayawada), Shreya (Pune, brochure), Linde India, M.R. Engg Works."
   },
   "notes": ""
  },
  {
   "key": "H044",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: vendor contact",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H045",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: requirement discussion",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H046",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: vendor negotiation",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-26",
   "workflow": {
    "next_action": "Check Bharath's revised quote against the 490-point plan",
    "last_response": "Our read: Under way. Bharath sent a revised quote (Kaushal anna, 19 Dec)."
   },
   "notes": ""
  },
  {
   "key": "H047",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: vendor finalization",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H048",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2026-12-27",
   "workflow": {
    "next_action": "Walk the site with Bharath and mark the sleeves before the next pour",
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H049",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: drawing preparation and approval",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2026-12-26",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": ""
  },
  {
   "key": "H050",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H051",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H052",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Medical gas: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H053",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Gas plan to Indian health ministry guidelines (490 points)",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done. About Rs 60.6 lakh before GST."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H054",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Alpine vs Bharath item-by-item comparison",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done. Not like for like: Bharath 130 outlets and 1,420 m pipe vs plan about 12,920 ft."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H060",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Decide the outlet type (British or German DIN)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-24",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Outlet type",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H061",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Decide whether general wards get suction",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-24",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Ward suction",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H062",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Decide when to add the liquid oxygen tank (6 or 10 KL)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Liquid oxygen timing",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H063",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Decide oxygen manifold (2 x 20 cylinders) vs on-site oxygen generator",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Oxygen source",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H064",
   "department": "Construction & MEP",
   "parent_key": "H042",
   "title": "Order gas pipe and sleeves only (stage payments, 10% held)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-03",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Gas vendor",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Medical gas plan 18 Dec"
  },
  {
   "key": "H065",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Plumbing, water and sewage (STP, ETP, RO, dialysis water)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "next_action": "Move the Hydromo quotes into TaskHub",
    "last_response": "Our read: Under way. The STP chosen decides how the plumbing is laid. STP in bank report: Plato 53 KLD."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H066",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: vendor identification",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H067",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: vendor contact",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-02",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": ""
  },
  {
   "key": "H068",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: requirement discussion",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H069",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: vendor negotiation",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H070",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: vendor finalization",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H071",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H072",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: drawing preparation and approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H073",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H074",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H075",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Plumbing: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H082",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Choose the STP: Plato or Hydromo (or a third)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "STP vendor",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H083",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Fix the ETP size (15 or 20 KLD) and vendor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "ETP",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H084",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Water treatment plant (50 KLD filters + softener + 10 KLD RO): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-17",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "WTP",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H085",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Hydro-pneumatic pumps (2 sets, VFD): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Pumps",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H086",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Solar water heater with heat pump backup (5,000 L/day): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-02-28",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Solar water heating",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H087",
   "department": "Construction & MEP",
   "parent_key": "H065",
   "title": "Tank drawings to the plumber so sleeves match",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "drawing",
      "text": "Tank drawings",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H088",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Air conditioning and ventilation (HVAC)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-17",
   "workflow": {
    "next_action": "Kaushal anna decides 2 or 5 OTs on day 1",
    "last_response": "Our read: Under way. About 359 TR needed (89 wall splits, 18 cassettes, 5 ductables, 12 air handlers) vs 278 TR quoted. Both quotes expired. Gap Rs 0.75 to 1.5 crore."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H089",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: vendor identification",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H090",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: vendor contact",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H091",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: requirement discussion",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-03",
   "workflow": {
    "next_action": "Ask doctors, an HVAC professional and vendors the questionnaire in the AC finalization sheet",
    "last_response": "Our read: Under way."
   },
   "notes": ""
  },
  {
   "key": "H092",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: vendor negotiation",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-17",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H093",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: vendor finalization",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-24",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H094",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H095",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: drawing preparation and approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H096",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H097",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H098",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "HVAC: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H099",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "AC plan with unit type per room on all 5 floors",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H100",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "AC finalization sheet (69 questions, 38-item checklist, 4 quotes compared)",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H105",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "Decide 2 or all 5 OTs on day 1",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-26",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "OTs on day 1",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H106",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "Decide VRF or single splits",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-26",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "VRF or splits",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H107",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "Decide MS Medical or Life Infra for the OT air handlers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "OT air handler vendor",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H108",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "Negative pressure isolation rooms (2 units with HEPA exhaust): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Isolation units",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H109",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "Basement jet fans and kitchen/laundry exhaust: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-02-28",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Ventilation",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H110",
   "department": "Construction & MEP",
   "parent_key": "H088",
   "title": "Lay AC copper pipe and drain sleeves now",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: AC plan 18 Dec + AC finalization sheet 19 Dec"
  },
  {
   "key": "H111",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Fire protection",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Confirm fire reporting is final and the agreement is signed",
    "last_response": "Our read: Under way. Fire is the only trade closed (Kaushal anna, 14 Dec). Super Technologies replaces the earlier MS B-class offer."
   },
   "notes": "Source: Kaushal anna call 14 Dec"
  },
  {
   "key": "H112",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: vendor identification",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H113",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: vendor contact",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H114",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: requirement discussion",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H115",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: vendor negotiation",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H116",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: vendor finalization",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H117",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2027-01-07",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H118",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: drawing preparation and approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-12",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H119",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H120",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H121",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Fire safety: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H125",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Confirm fire reporting is finalised",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-24",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Fire reporting final",
      "done": false
     }
    ],
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: Kaushal anna call 19 Dec"
  },
  {
   "key": "H126",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Sign the fire agreement (English/Telugu vendor agreement)",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-24",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Signed agreement",
      "done": false
     }
    ],
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H127",
   "department": "Construction & MEP",
   "parent_key": "H111",
   "title": "Clean-agent extinguishers for server and MRI rooms: add to scope",
   "status": "todo",
   "our_read": "Not started",
   "priority": 4,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-02-28",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H128",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Lifts",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-17",
   "workflow": {
    "next_action": "Add a bed lift and confirm shaft sizes",
    "last_response": "Our read: Under way. Bank report: KONE 6 passenger lifts, Rs 1.38 crore incl GST. No bed lift."
   },
   "notes": "Source: BOQ G8 (bank report, 3 Dec)"
  },
  {
   "key": "H129",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: vendor identification",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H130",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: vendor contact",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H131",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: requirement discussion",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "ashok",
   "due_date": "2027-01-17",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": ""
  },
  {
   "key": "H132",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: vendor negotiation",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H133",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: vendor finalization",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H134",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H135",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: drawing preparation and approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H136",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H137",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H138",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Lifts: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H142",
   "department": "Construction & MEP",
   "parent_key": "H128",
   "title": "Decide the bed lift (size and number)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-17",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Bed lift",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H143",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Modular operation theatres",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-02-28",
   "workflow": {
    "next_action": "Decide which OTs are built first",
    "last_response": "Our read: Under way. Bank report: 4 OTs by MS Medical (2 modular, 2 laminar), Rs 86.6 lakh incl GST. Suggested day 1: OT 1 (4th floor) + emergency OT."
   },
   "notes": "Source: BOQ G8 (bank report, 3 Dec)"
  },
  {
   "key": "H144",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: vendor identification",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H145",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: vendor contact",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 2,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": ""
  },
  {
   "key": "H146",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: requirement discussion",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": ""
  },
  {
   "key": "H147",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: vendor negotiation",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H148",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: vendor finalization",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H149",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: coordination with the civil contractor",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H150",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: drawing preparation and approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H151",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: site readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H152",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: execution",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H153",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Modular OT: inspection and final approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": ""
  },
  {
   "key": "H162",
   "department": "Construction & MEP",
   "parent_key": "H143",
   "title": "Decide which OTs are built on day 1",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-26",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "OTs on day 1",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H163",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Radiation shielding and MRI cage",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-03-31",
   "workflow": {
    "next_action": "Wait for the imaging decisions",
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H164",
   "department": "Construction & MEP",
   "parent_key": "H163",
   "title": "Lead lining for CT, cath lab, X-ray and mammography rooms: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Lead lining for CT, cath lab, X-ray and mammography rooms",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H165",
   "department": "Construction & MEP",
   "parent_key": "H163",
   "title": "Lead-lined doors (8) and lead glass windows (3): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Lead-lined doors (8) and lead glass windows (3)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H166",
   "department": "Construction & MEP",
   "parent_key": "H163",
   "title": "MRI RF shielding cage: quote (only if MRI is on day 1)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "MRI RF shielding cage",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H167",
   "department": "Construction & MEP",
   "parent_key": "H163",
   "title": "Radiation safety layout approval (needed for the licence)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "drawing",
      "text": "Shielding layout",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H168",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Interiors and finishes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "next_action": "Get quantities from the floor plans",
    "last_response": "Our read: Not started. Not itemised in the bank report (civil lump sum)."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H169",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Antimicrobial vinyl flooring (about 35,000 sq ft): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Flooring",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H170",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "False ceiling (about 60,000 sq ft): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Ceiling",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H171",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Antibacterial paint (about 1,20,000 sq ft): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Paint",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H172",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Room doors (120) with hardware: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Doors",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H173",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Crash rails, handrails and corner guards (1,200 m): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Rails",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H174",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Cubicle curtain tracks (50 sets): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Curtains",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H175",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Signage and wayfinding: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Signage",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H176",
   "department": "Construction & MEP",
   "parent_key": "H168",
   "title": "Windows, tiles and sanitary fittings (list them first): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "deepika_m",
   "due_date": "2027-04-30",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Sanitary",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H177",
   "department": "Construction & MEP",
   "parent_key": null,
   "title": "Low current systems (nurse call, network, CCTV, PA, access)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-24",
   "workflow": {
    "next_action": "Lay conduits along with the electrical",
    "last_response": "Our read: Not started. Kaushal anna asked Srinu (Madhu sir reference, Sanghamitra IT) for quotes on 25 Nov; a Networking & CCTV Excel came 27 Nov."
   },
   "notes": "Source: WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H178",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "Lay nurse call, data and CCTV conduits along with the electrical",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "ashok",
   "due_date": "2027-01-24",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H180",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "Nurse call system (108 bed points): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Nurse call system (108 bed points)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H181",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "Structured network and Wi-Fi: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Structured network and Wi-Fi",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H182",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "IP CCTV (128 cameras): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "IP CCTV (128 cameras)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H183",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "Access control (16 doors): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Access control (16 doors)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H184",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "Public address and code blue system: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Public address and code blue system",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H185",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "IP telephone system (150 extensions): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "IP telephone system (150 extensions)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H186",
   "department": "Construction & MEP",
   "parent_key": "H177",
   "title": "Patient queue display: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Patient queue display",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H187",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Buying rules and cross-package work",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Send the 174-item list to the person collecting quotes",
    "last_response": "Our read: Under way. Rules: same specification to 3+ sellers, 5-year cost, order 3-4 months before opening, stage payments with 10% held, 3-year warranty, engineer in Ongole within 24-48 h. Opening November 2027 (bank report says April 2028)."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H188",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Full item list for quotation (174 items, no prices)",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H189",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Collect the extra quotes from the person who took the item list",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "His quotes",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H190",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Email 5 new hospitals (South India) for their quotes and experience",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "next_action": "Kaushal anna sends from the company mail; draft is ready",
    "pending": [
     {
      "kind": "decision",
      "text": "Go-ahead to send",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H191",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Fix the opening date (Nov 2027 vs April 2028 in the bank report)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Opening month",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H192",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Fix the bed count (100 bank report, 126 floor plans, 136 furniture list)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Bed count",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H193",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Doctors sign off the opening-day equipment list",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Signed list",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H194",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Fix the equipment ceiling per package",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-31",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Ceilings",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H195",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Pick one negotiator and one signer",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Negotiator and signer",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H196",
   "department": "Purchase & Vendors",
   "parent_key": "H187",
   "title": "Equipment Plan Google Sheet: tabs 2 and 5 still show heart and brain surgery on day 1",
   "status": "todo",
   "our_read": "Not started",
   "priority": 4,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "next_action": "Update the sheet",
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H197",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Radiology and imaging (MRI, CT, X-ray, ultrasound, mammography)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Kaushal anna decides MRI timing",
    "last_response": "Our read: Under way. Bank report: Philips Achieva MRI Rs 3.68 Cr, Philips 128 CT Rs 2.21 Cr, Allengers DR x2, Samsung V8 x2 and HM70 x2. Refurbished options noted from Mevian (GE CT 2019 Rs 1.6 Cr; MRI Rs 3-4 Cr)."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H198",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H199",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H200",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H201",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H202",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H203",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H204",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H205",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H206",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "Radiology and imaging: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H219",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "MRI and cath lab: day 1 or later (tell bank and auditor first)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "MRI and cath lab: day 1 or later (tell bank and auditor first)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H220",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "DICOM film imager and PACS: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "DICOM film imager and PACS",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H221",
   "department": "Purchase & Vendors",
   "parent_key": "H197",
   "title": "CT and MRI contrast injector: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "CT and MRI contrast injector",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H222",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Cardiology and cath lab",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. Bank report: Philips FD20 cath lab Rs 2.21 Cr + about Rs 42.5 lakh extras; Samsung CV8 echo; BPL ECG, TMT, Holter via Trinethra."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H223",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H224",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H225",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H226",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H227",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H228",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H229",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H230",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H231",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cardiology and cath lab: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H235",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Pressure injector and balloon heart pump: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Pressure injector and balloon heart pump",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H236",
   "department": "Purchase & Vendors",
   "parent_key": "H222",
   "title": "Cath recovery beds and lead aprons: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Cath recovery beds and lead aprons",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H237",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Critical care and ICU (monitors, ventilators, pumps, defibrillators)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Send the critical care specification to 5 sellers",
    "last_response": "Our read: Under way. Not decided. Mindray order under consideration about Rs 69.1 lakh before GST (41 monitors, 2 ventilators, 25 pumps, 4 ECG, 3 defibrillators). Bank report uses Trinethra (BPL)."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H238",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H239",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H240",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H241",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H242",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H243",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H244",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H245",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H246",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Critical care and ICU: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H253",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Pick the monitor maker (Mindray, Edan, BPL, Schiller, Staan)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Pick the monitor maker (Mindray, Edan, BPL, Schiller, Staan)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H254",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Central nursing stations (3): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Central nursing stations (3)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H255",
   "department": "Purchase & Vendors",
   "parent_key": "H237",
   "title": "Blood gas analysers (2): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Blood gas analysers (2)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H256",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Neonatal care (NICU)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. Bank report: Zeal warmers, resuscitation units, phototherapy via Vinayaka."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H257",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H258",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H259",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H260",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H261",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H262",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H263",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H264",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H265",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal care: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H267",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal ventilators with HFOV (2): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Neonatal ventilators with HFOV (2)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H268",
   "department": "Purchase & Vendors",
   "parent_key": "H256",
   "title": "Neonatal incubator: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Neonatal incubator",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H269",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Operation theatre equipment (tables, lights, anaesthesia, C-arm, laparoscopy)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. OT tables and lights: Life Medical about Rs 2.3-2.6 lakh vs Staan up to Rs 22.3 lakh. Lines to question: MRI-safe anaesthesia Rs 69 lakh, Stryker 4K laparoscopy Rs 65 lakh, instruments Rs 47 lakh in one line."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H270",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H271",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H272",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H273",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H274",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H275",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H276",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H277",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H278",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Operation theatre equipment: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H287",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Pick OT lights and tables",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Pick OT lights and tables",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H288",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Electrosurgical units (4): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Electrosurgical units (4)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H289",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Harmonic scalpel (2): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Harmonic scalpel (2)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H290",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Neuro microscope: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Neuro microscope",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H291",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Heart-lung machine (only if heart surgery is planned): quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Heart-lung machine (only if heart surgery is planned)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H292",
   "department": "Purchase & Vendors",
   "parent_key": "H269",
   "title": "Holmium laser and phaco: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Holmium laser and phaco",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H293",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Endoscopy, neurology and sleep studies",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. Bank report: Nihon Kohden EEG, ENMG, polysomnography. Sleep study Rs 45 lakh flagged as possible waste."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H294",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H295",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H296",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H297",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H298",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H299",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H300",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H301",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H302",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Endoscopy, neurology and sleep studies: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H306",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "GI endoscopy and colonoscopy system: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "GI endoscopy and colonoscopy system",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H307",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Video bronchoscope: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Video bronchoscope",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H308",
   "department": "Purchase & Vendors",
   "parent_key": "H293",
   "title": "Pulmonary function test system: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Pulmonary function test system",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H309",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Laboratory",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the first quotes (Mindray, Erba, Transasia)",
    "last_response": "Our read: Under way. No lab machines in the bank report although it counts lab income."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H310",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H311",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H312",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H313",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H314",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H315",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H316",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H317",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H318",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Laboratory: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H319",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Biochemistry analyser: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Biochemistry analyser",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H320",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Haematology 5-part analyser: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Haematology 5-part analyser",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H321",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Coagulation and electrolyte analysers: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Coagulation and electrolyte analysers",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H322",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Immunoassay analyser: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Immunoassay analyser",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H323",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Microbiology set and blood culture: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Microbiology set and blood culture",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H324",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "RT-PCR system: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "RT-PCR system",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H325",
   "department": "Purchase & Vendors",
   "parent_key": "H309",
   "title": "Histopathology set: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Histopathology set",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H326",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Blood bank",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Decide if the blood bank is on day 1",
    "last_response": "Our read: Under way. Missing from the bank report."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H327",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H328",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H329",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H330",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H331",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H332",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H333",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H334",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H335",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H336",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Blood bank refrigerators (2): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Blood bank refrigerators (2)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H337",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Deep freezer -80/-40: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Deep freezer -80/-40",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H338",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Component centrifuge: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Component centrifuge",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H339",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Platelet agitator: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Platelet agitator",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H340",
   "department": "Purchase & Vendors",
   "parent_key": "H326",
   "title": "Donor couches and tube sealer: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Donor couches and tube sealer",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H341",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Dialysis",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. Bank report: Fresenius 4008S x4. HD vs HDF are different machines."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H342",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H343",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H344",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H345",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H346",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H347",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H348",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H349",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H350",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H353",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialysis chairs: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Dialysis chairs",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H354",
   "department": "Purchase & Vendors",
   "parent_key": "H341",
   "title": "Dialyser reprocessor: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Dialyser reprocessor",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H355",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Beds, furniture and trolleys",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. ICU bed decided: 5-function motorised, maker open. Life Medical Rs 78,500 per bed; Welcraft \"five-function\" is hand-cranked."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H356",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H357",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H358",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H359",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H360",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H361",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H362",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H363",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H364",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Beds, furniture and trolleys: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H368",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Pick the ICU bed maker",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "decision",
      "text": "Pick the ICU bed maker",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H369",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "OPD furniture, waiting chairs and office furniture: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "OPD furniture, waiting chairs and office furniture",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H370",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Pharmacy racks: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Pharmacy racks",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H371",
   "department": "Purchase & Vendors",
   "parent_key": "H355",
   "title": "Wheelchairs and stretchers: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Wheelchairs and stretchers",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H372",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Sterilisation (CSSD)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. Bank report: Kishore (Mediquip) 3 sterilisers Rs 38 lakh incl GST, 100% advance."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H373",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H374",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H375",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H376",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H377",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H378",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H379",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H380",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H381",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Sterilisation: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H383",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Plasma steriliser: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Plasma steriliser",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H384",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "Washer-disinfector and ultrasonic cleaner: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Washer-disinfector and ultrasonic cleaner",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H385",
   "department": "Purchase & Vendors",
   "parent_key": "H372",
   "title": "CSSD furniture: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "CSSD furniture",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H386",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Kitchen",
   "status": "todo",
   "our_read": "Under way",
   "priority": 4,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Later; get quotes by March",
    "last_response": "Our read: Under way. Not in the bank report."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H387",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H388",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H389",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H390",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H391",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H392",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H393",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H394",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H395",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Kitchen: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H396",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Cooking kettles and ranges: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Cooking kettles and ranges",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H397",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Walk-in cold room: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Walk-in cold room",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H398",
   "department": "Purchase & Vendors",
   "parent_key": "H386",
   "title": "Food trolleys and dishwasher: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Food trolleys and dishwasher",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H399",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Laundry",
   "status": "todo",
   "our_read": "Under way",
   "priority": 4,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Later; get quotes by March",
    "last_response": "Our read: Under way. Not in the bank report."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H400",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H401",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H402",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H403",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H404",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H405",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H406",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H407",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H408",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Laundry: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H409",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Washer-extractors and dryers (50 kg): quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Washer-extractors and dryers (50 kg)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H410",
   "department": "Purchase & Vendors",
   "parent_key": "H399",
   "title": "Flatwork ironer: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Flatwork ironer",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H411",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Mortuary, biomedical waste and ambulances",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Decide ambulance timing",
    "last_response": "Our read: Under way. Ambulances dropped from the bank report on 3 Dec."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H412",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H413",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H414",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H415",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H416",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H417",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H418",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H419",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H420",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary, biomedical waste and ambulances: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H421",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Mortuary cold chamber (4 bodies): quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Mortuary cold chamber (4 bodies)",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H422",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "Biomedical waste set: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Biomedical waste set",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H423",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "ALS cardiac ambulance: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "ALS cardiac ambulance",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H424",
   "department": "Purchase & Vendors",
   "parent_key": "H411",
   "title": "BLS ambulance: quote",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "BLS ambulance",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H425",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Hospital software and IT (HIMS, PACS, servers)",
   "status": "todo",
   "our_read": "Under way",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Get the doctors to sign the requirement list",
    "last_response": "Our read: Under way. Bank report: Suvarna HIMS Rs 35.4 lakh incl GST."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H426",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H427",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H428",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H429",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H430",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H431",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H432",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H433",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H434",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Hospital software and IT: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H437",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "PACS and image archive: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "PACS and image archive",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H438",
   "department": "Purchase & Vendors",
   "parent_key": "H425",
   "title": "Servers, storage and firewall: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Servers, storage and firewall",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H439",
   "department": "Purchase & Vendors",
   "parent_key": null,
   "title": "Physiotherapy",
   "status": "todo",
   "our_read": "Under way",
   "priority": 4,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Later",
    "last_response": "Our read: Under way. Not in the bank report."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H440",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: requirement list signed by the doctors",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Under way."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H441",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: same specification sent to at least 3 sellers",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H442",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: compare 5-year cost (price, warranty, service)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-05-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H443",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: negotiate (3 rounds, no 100% advance)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H444",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: management approval",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H445",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: purchase order",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-07-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H446",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: delivery and inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H447",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: installation, testing and calibration",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H448",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy: staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": null,
   "due_date": "2027-10-15",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H449",
   "department": "Purchase & Vendors",
   "parent_key": "H439",
   "title": "Physiotherapy set: quotes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-03-31",
   "workflow": {
    "pending": [
     {
      "kind": "quotation",
      "text": "Physiotherapy set",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Item list for quotation 19 Dec"
  },
  {
   "key": "H450",
   "department": "Approvals & Licences",
   "parent_key": null,
   "title": "Building permissions",
   "status": "todo",
   "our_read": "Under way",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Ask Nagarjuna anna where each permission stands",
    "last_response": "Our read: Under way. Municipality fee waits for the mortgage document + fire provisional + pollution board provisional (Vinod sir, Oct). Mortgage document sent to the document writer."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H451",
   "department": "Approvals & Licences",
   "parent_key": "H450",
   "title": "Mortgage document to the document writer / registrar",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H452",
   "department": "Approvals & Licences",
   "parent_key": "H450",
   "title": "Fire provisional NOC",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 1,
   "owner_username": "nagarjuna",
   "due_date": "2026-12-31",
   "workflow": {
    "next_action": "Confirm status",
    "pending": [
     {
      "kind": "document",
      "text": "Fire provisional",
      "done": false
     }
    ],
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H453",
   "department": "Approvals & Licences",
   "parent_key": "H450",
   "title": "Pollution control board: consent to establish",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 1,
   "owner_username": "nagarjuna",
   "due_date": "2026-12-31",
   "workflow": {
    "next_action": "Confirm status",
    "pending": [
     {
      "kind": "document",
      "text": "PCB consent to establish",
      "done": false
     }
    ],
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H454",
   "department": "Approvals & Licences",
   "parent_key": "H450",
   "title": "Municipality building permission fee and approval",
   "status": "todo",
   "our_read": "Under way (to confirm)",
   "priority": 1,
   "owner_username": "nagarjuna",
   "due_date": "2026-12-31",
   "workflow": {
    "next_action": "Confirm status",
    "pending": [
     {
      "kind": "document",
      "text": "Building approval",
      "done": false
     }
    ],
    "last_response": "Our read: Under way (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H455",
   "department": "Approvals & Licences",
   "parent_key": "H450",
   "title": "All permission files kept by Shafi",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 1,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H456",
   "department": "Approvals & Licences",
   "parent_key": null,
   "title": "Licences before opening",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Make the full list with who files each and when",
    "last_response": "Our read: Not started. Most are filed 2-6 months before opening."
   },
   "notes": "Source: Approvals plan"
  },
  {
   "key": "H457",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Fire NOC (final, after installation)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "nagarjuna",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Fire NOC",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H458",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Pollution control board: consent to operate",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "nagarjuna",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Pollution control board: consent to operate",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H459",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Biomedical waste authorisation",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Biomedical waste authorisation",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H460",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Clinical establishment registration (AP)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Clinical establishment registration",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H461",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Radiation licence (AERB) for X-ray, CT, cath lab, C-arm",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Radiation licence",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H462",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Pharmacy drug licence",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Pharmacy drug licence",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H463",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Blood bank licence (if day 1)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Blood bank licence",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H464",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Lift licence",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Lift licence",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H465",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Electrical safety inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "ashok",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Electrical safety inspection",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H466",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Occupancy certificate",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "nagarjuna",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Occupancy certificate",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H467",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "NABH entry-level accreditation (after opening)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "NABH entry-level accreditation",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H468",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "Ayushman Bharat / Aarogyasri and insurer empanelment",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Ayushman Bharat / Aarogyasri and insurer empanelment",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H469",
   "department": "Approvals & Licences",
   "parent_key": "H456",
   "title": "PNDT registration for ultrasound",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "PNDT registration for ultrasound",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Approvals plan + bank report"
  },
  {
   "key": "H470",
   "department": "Finance & Loan",
   "parent_key": null,
   "title": "Bank loan and DPR",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Akhil reviews Vamsi's loan options",
    "last_response": "Our read: Under way. DPR submitted 19 Dec. Bank report Rs 64 crore: equipment loan Rs 18 Cr, construction term loan Rs 7 Cr, equity Rs 16 Cr, promoters unsecured Rs 23 Cr."
   },
   "notes": "Source: BOQ G8 (bank report, 3 Dec)"
  },
  {
   "key": "H471",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "DPR submitted",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2026-12-19",
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: Team notes 19 Dec"
  },
  {
   "key": "H472",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "DPR loan options (3-4 Excel options, about 60% loan)",
   "status": "todo",
   "our_read": "Looks done",
   "priority": 3,
   "owner_username": "vamsi_krishna",
   "due_date": "2026-12-19",
   "workflow": {
    "last_response": "Our read: Looks done."
   },
   "notes": "Source: Kaushal anna call 19 Dec"
  },
  {
   "key": "H473",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Review Vamsi's loan options",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2026-12-21",
   "workflow": {
    "pending": [
     {
      "kind": "document",
      "text": "Loan options Excel",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Kaushal anna call 19 Dec"
  },
  {
   "key": "H474",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Rationalise the DPR for Rs 60-65 crore (#1051)",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2026-12-24",
   "workflow": {
    "next_action": "Confirm if done with the submission",
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H475",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Meet bankers / loan sanction",
   "status": "todo",
   "our_read": "Under way (to confirm)",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-31",
   "workflow": {
    "next_action": "Write the bank name and the next meeting date",
    "last_response": "Our read: Under way (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H476",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Construction term loan needs its own repayment schedule",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started. The workbook schedules only the equipment loan."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H477",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Fix the bank report gaps (civil Rs 28.14 Cr vs Rs 20.45 Cr estimate; lab income without lab machines; power, blood bank, nurse call, ambulances missing)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H478",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Replace reference-hospital revenue, opex and manpower with V Grand figures",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H479",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Fix the #REF! errors in the auditor workbook",
   "status": "todo",
   "our_read": "Not started",
   "priority": 4,
   "owner_username": "vamsi_krishna",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H480",
   "department": "Finance & Loan",
   "parent_key": "H470",
   "title": "Contingency, preliminary costs, deposits and interest during construction (not in the Rs 64 Cr)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H481",
   "department": "Finance & Loan",
   "parent_key": null,
   "title": "Vendor payments and advances",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "List every advance paid so far",
    "last_response": "Our read: Under way. Rule: stage payments, 10% held until it works, never 100% advance."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H482",
   "department": "Finance & Loan",
   "parent_key": "H481",
   "title": "List all advances paid so far (cement, design, structure, others)",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 2,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H483",
   "department": "Finance & Loan",
   "parent_key": "H481",
   "title": "Fire (Super Technologies): payment schedule",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H484",
   "department": "Finance & Loan",
   "parent_key": "H481",
   "title": "Copper/cable price-lock advance",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H485",
   "department": "Finance & Loan",
   "parent_key": "H481",
   "title": "Medical gas: payment stages",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H486",
   "department": "Finance & Loan",
   "parent_key": "H481",
   "title": "Track every bill against the Rs 4.31 crore building-services budget",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-01-10",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Buying strategy 15 Dec"
  },
  {
   "key": "H487",
   "department": "Finance & Loan",
   "parent_key": "H481",
   "title": "GKM Healthcare Rs 50 lakh adjustment loan: letter and return date (#131)",
   "status": "todo",
   "our_read": "Not started (to confirm)",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2026-12-31",
   "workflow": {
    "next_action": "Confirm whether it was returned",
    "last_response": "Our read: Not started (to confirm)."
   },
   "notes": "Source: TaskHub"
  },
  {
   "key": "H488",
   "department": "Hospital Setup & Handover",
   "parent_key": null,
   "title": "Handover and opening readiness",
   "status": "todo",
   "our_read": "Not started",
   "priority": 4,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Starts after interiors",
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H489",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Snag list walk-through",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H490",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Fix the snags",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H491",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Final inspection",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H492",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Drawings, manuals and warranties handed over",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H493",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Annual maintenance contracts for every machine",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H494",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Trial run / mock patient drills",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H495",
   "department": "Hospital Setup & Handover",
   "parent_key": "H488",
   "title": "Soft opening",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-10-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Interiors and handover plan"
  },
  {
   "key": "H496",
   "department": "Hospital Setup & Handover",
   "parent_key": null,
   "title": "Operations setup",
   "status": "todo",
   "our_read": "Not started",
   "priority": 4,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Write the list of hospital policies needed",
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H497",
   "department": "Hospital Setup & Handover",
   "parent_key": "H496",
   "title": "Hospital policies and SOPs (NABH entry level)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H498",
   "department": "Hospital Setup & Handover",
   "parent_key": "H496",
   "title": "HIMS setup and staff training",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H499",
   "department": "Hospital Setup & Handover",
   "parent_key": "H496",
   "title": "Pharmacy and consumables first stock",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H500",
   "department": "Hospital Setup & Handover",
   "parent_key": "H496",
   "title": "Insurance desk and TPA tie-ups",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H501",
   "department": "Hospital Setup & Handover",
   "parent_key": "H496",
   "title": "Housekeeping, security and laundry contracts",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H502",
   "department": "Hospital Setup & Handover",
   "parent_key": "H496",
   "title": "Hospital branding and opening marketing",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "akhil",
   "due_date": "2027-09-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: NABH entry level"
  },
  {
   "key": "H503",
   "department": "HR & Doctors",
   "parent_key": null,
   "title": "Doctors to consult on the design now",
   "status": "todo",
   "our_read": "Under way",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": null,
   "workflow": {
    "next_action": "Find names for the 4 doctor types",
    "last_response": "Our read: Under way. No doctor names in our notes yet."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H504",
   "department": "HR & Doctors",
   "parent_key": "H503",
   "title": "ICU doctor or anaesthetist: gas outlets per ICU bed and OT",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-03",
   "workflow": {
    "pending": [
     {
      "kind": "other",
      "text": "Doctor name",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H505",
   "department": "HR & Doctors",
   "parent_key": "H503",
   "title": "Kidney specialist: dialysis water plant",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "other",
      "text": "Doctor name",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H506",
   "department": "HR & Doctors",
   "parent_key": "H503",
   "title": "Infection control doctor: ETP and OT air changes",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "other",
      "text": "Doctor name",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H507",
   "department": "HR & Doctors",
   "parent_key": "H503",
   "title": "Radiologist: power and rooms for MRI, CT and cath lab",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "other",
      "text": "Doctor name",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H508",
   "department": "HR & Doctors",
   "parent_key": "H503",
   "title": "Surgeon: OT tables, lights and instrument sets",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-10",
   "workflow": {
    "pending": [
     {
      "kind": "other",
      "text": "Doctor name",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H509",
   "department": "HR & Doctors",
   "parent_key": "H503",
   "title": "Biomedical engineer (consultant): equipment specifications",
   "status": "todo",
   "our_read": "Not started",
   "priority": 2,
   "owner_username": "akhil",
   "due_date": "2027-01-31",
   "workflow": {
    "pending": [
     {
      "kind": "other",
      "text": "Doctor name",
      "done": false
     }
    ],
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Trade order plan 17 Dec"
  },
  {
   "key": "H510",
   "department": "HR & Doctors",
   "parent_key": null,
   "title": "Hiring and payroll",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": null,
   "workflow": {
    "next_action": "Make the manpower plan per department",
    "last_response": "Our read: Not started. Bank report manpower still uses the reference hospital figures. 15 departments planned."
   },
   "notes": "Source: Notion: Hospital Procurement"
  },
  {
   "key": "H511",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Manpower plan per department (doctors, nurses, technicians, admin)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-02-28",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H512",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Medical director / medical superintendent",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-04-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H513",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Heads of departments for the 15 specialities",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H514",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Nursing superintendent and nurses",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H515",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Technicians (lab, radiology, OT, dialysis, CSSD)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H516",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Admin, billing, insurance desk and front office",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H517",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Salary structure and payroll setup",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-08-31",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  },
  {
   "key": "H518",
   "department": "HR & Doctors",
   "parent_key": "H510",
   "title": "Doctor agreements (salary vs revenue share)",
   "status": "todo",
   "our_read": "Not started",
   "priority": 3,
   "owner_username": "kaushal",
   "due_date": "2027-06-30",
   "workflow": {
    "last_response": "Our read: Not started."
   },
   "notes": "Source: Bank report + plan"
  }
 ],
 "quotes": [
  {
   "key": "H033",
   "parent_key": "H020",
   "vendor": "Sree Lakshmi Power Controls",
   "title": "Main LT panels x2",
   "amount_text": "Rs 7,57,088 incl GST",
   "quote_date_text": "23 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Ask to renew with the cable list",
   "owner_username": "vamsi_krishna",
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 757088,
   "gst_included": true
  },
  {
   "key": "H055",
   "parent_key": "H042",
   "vendor": "Bharath Health Care and Gas System",
   "title": "MGPS (revised)",
   "amount_text": "not read yet",
   "quote_date_text": "19 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Kaushal anna checks it: pipe length, outlets per gas, standby compressor and pump, warranty, stage payments",
   "owner_username": "kaushal",
   "follow_up": "2026-12-22",
   "notes": "Received.",
   "source": "Kaushal anna call 19 Dec"
  },
  {
   "key": "H056",
   "parent_key": "H042",
   "vendor": "Bharath Health Care and Gas System",
   "title": "MGPS",
   "amount_text": "Rs 34,02,483 incl GST",
   "quote_date_text": "8 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). 130 outlets, 1,420 m pipe, duplex compressors and pumps, bed head panels, 2 pendants. Terms and warranty not written.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3402483,
   "gst_included": true
  },
  {
   "key": "H057",
   "parent_key": "H042",
   "vendor": "Alpine Surgical",
   "title": "MGPS",
   "amount_text": "Rs 40,84,039 incl GST",
   "quote_date_text": "24 Aug",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Ask to requote on the same specification",
   "owner_username": "vamsi_krishna",
   "follow_up": "2026-12-27",
   "notes": "Received; not used in the bank report. Expired. 425 outlets, 2,270 m pipe, single compressor and pump, 80% advance.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 4084039,
   "gst_included": true
  },
  {
   "key": "H058",
   "parent_key": "H042",
   "vendor": "Unknown sender",
   "title": "MGPS quote in the WhatsApp group",
   "amount_text": "not read",
   "quote_date_text": "4 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Find who sent it and move it here",
   "owner_username": "deepika_m",
   "follow_up": "2026-12-24",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H059",
   "parent_key": "H042",
   "vendor": "Suresh (Kamala Hassan sir reference)",
   "title": "Oxygen quote",
   "amount_text": null,
   "quote_date_text": "promised 4 Dec",
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Check if it came; follow up",
   "owner_username": "kaushal",
   "follow_up": "2026-12-24",
   "notes": "Promised or to be asked.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H076",
   "parent_key": "H065",
   "vendor": "Plato Green Tech",
   "title": "Aquatron 53 KLD STP",
   "amount_text": "Rs 23,55,652 incl GST",
   "quote_date_text": "12 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Ask to renew before 11 Jan",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-02",
   "notes": "In the bank report (3 Dec). Valid 60 days, until about 11 Jan.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 2355652,
   "gst_included": true
  },
  {
   "key": "H077",
   "parent_key": "H065",
   "vendor": "Hydromo",
   "title": "50 KLD MBBR STP (HYD399)",
   "amount_text": "not read",
   "quote_date_text": "5 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Move the PDF here and compare with Plato",
   "owner_username": "deepika_m",
   "follow_up": "2027-01-02",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H078",
   "parent_key": "H065",
   "vendor": "Hydromo",
   "title": "20 KLD ETP (HYD399)",
   "amount_text": "not read",
   "quote_date_text": "5 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Move the PDF here",
   "owner_username": "deepika_m",
   "follow_up": "2027-01-02",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H079",
   "parent_key": "H065",
   "vendor": "Hydromo",
   "title": "1 KL dialysis water plant (HYD399)",
   "amount_text": "not read",
   "quote_date_text": "5 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Move the PDF here; check with the kidney specialist",
   "owner_username": "deepika_m",
   "follow_up": "2027-01-02",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H080",
   "parent_key": "H065",
   "vendor": "Hydromo",
   "title": "2 KL RO plant (HYD399)",
   "amount_text": "not read",
   "quote_date_text": "5 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Move the PDF here",
   "owner_username": "deepika_m",
   "follow_up": "2027-01-02",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H081",
   "parent_key": "H065",
   "vendor": "Unknown",
   "title": "QUO 091 (posted by Nagarjuna anna)",
   "amount_text": "not read",
   "quote_date_text": "5 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Open it and say what it is for",
   "owner_username": "deepika_m",
   "follow_up": "2026-12-24",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H101",
   "parent_key": "H088",
   "vendor": "Mitsubishi Heavy Industries (International Aircon)",
   "title": "High side, 126 indoor units",
   "amount_text": "Rs 1,34,88,200 incl GST",
   "quote_date_text": "29 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Requote with the room-by-room list incl. the 3 unquoted OTs",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-17",
   "notes": "In the bank report (3 Dec). Valid 15 days: expired. Civil work extra.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 13488200,
   "gst_included": true
  },
  {
   "key": "H102",
   "parent_key": "H088",
   "vendor": "Vendor not named",
   "title": "Low side (B): piping, cable, brackets, drains, installation",
   "amount_text": "Rs 58,87,728 incl GST",
   "quote_date_text": null,
   "status": "received",
   "in_bank_report": true,
   "next_step": "Get the vendor name; requote with Mitsubishi",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-17",
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 5887728,
   "gst_included": true
  },
  {
   "key": "H103",
   "parent_key": "H088",
   "vendor": "RAW Agency (Voltas)",
   "title": "VRF air conditioning",
   "amount_text": "Rs 2,02,11,406 incl GST",
   "quote_date_text": "10 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Requote on the same unit list for comparison",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-17",
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 20211406,
   "gst_included": true
  },
  {
   "key": "H104",
   "parent_key": "H088",
   "vendor": "Almed",
   "title": "HVAC / air handlers (brochure only)",
   "amount_text": null,
   "quote_date_text": "11 Dec",
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Ask for a written quote",
   "owner_username": "deepika_m",
   "follow_up": "2027-01-10",
   "notes": "Promised or to be asked.",
   "source": "HANDOFF note 18 Dec (Hospital Related)"
  },
  {
   "key": "H122",
   "parent_key": "H111",
   "vendor": "Super Technologies",
   "title": "Hydrant, sprinkler, alarm, extinguishers, pump room",
   "amount_text": "Rs 55,00,670 + taxes (Rs 64.9 lakh incl GST in bank report)",
   "quote_date_text": "30 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Confirm the agreement is signed and the payment schedule",
   "owner_username": "kaushal",
   "follow_up": "2026-12-24",
   "notes": "In the bank report (3 Dec). AMC Rs 2,000 per visit, quarterly.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H123",
   "parent_key": "H111",
   "vendor": "MS B-class (Vinod garu, Ongole)",
   "title": "Fire protection, earlier offer",
   "amount_text": "Rs 59,50,555",
   "quote_date_text": "8 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 5950555,
   "gst_included": null
  },
  {
   "key": "H124",
   "parent_key": "H111",
   "vendor": "Mahesh anna",
   "title": "Complete Fire for Bank (Excel)",
   "amount_text": "not read",
   "quote_date_text": "3 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Check whether this changes the Super Technologies numbers",
   "owner_username": "deepika_m",
   "follow_up": "2026-12-24",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H139",
   "parent_key": "H128",
   "vendor": "KONE Elevator India",
   "title": "6 MRL passenger lifts (2x13, 2x15, 2x8 persons)",
   "amount_text": "Rs 1,37,99,996 incl GST",
   "quote_date_text": "9 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Ask to add a bed lift; confirm shaft and pit sizes",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-17",
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 13799996,
   "gst_included": true
  },
  {
   "key": "H140",
   "parent_key": "H128",
   "vendor": "Otis (Vijayawada)",
   "title": "Passenger + bed lifts",
   "amount_text": null,
   "quote_date_text": null,
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Ask for a quote",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-17",
   "notes": "Promised or to be asked.",
   "source": "Trade order plan 17 Dec"
  },
  {
   "key": "H141",
   "parent_key": "H128",
   "vendor": "Johnson Lifts (Chennai)",
   "title": "Hospital bed lift",
   "amount_text": null,
   "quote_date_text": null,
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Ask for a quote",
   "owner_username": "vamsi_krishna",
   "follow_up": "2027-01-17",
   "notes": "Promised or to be asked.",
   "source": "Trade order plan 17 Dec"
  },
  {
   "key": "H154",
   "parent_key": "H143",
   "vendor": "MS Medical Technologies",
   "title": "Modular OT 17x21 (AP-397)",
   "amount_text": "Rs 8,25,280 incl GST",
   "quote_date_text": "24 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Requote after the OT decision",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Valid 30 days: expired.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 825280,
   "gst_included": true
  },
  {
   "key": "H155",
   "parent_key": "H143",
   "vendor": "MS Medical Technologies",
   "title": "Modular OT 17x28 (AP-398)",
   "amount_text": "Rs 9,99,779 incl GST",
   "quote_date_text": "24 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Requote after the OT decision",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Valid 30 days: expired.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 999779,
   "gst_included": true
  },
  {
   "key": "H156",
   "parent_key": "H143",
   "vendor": "MS Medical Technologies",
   "title": "Laminar OT 22x28 (AP-399)",
   "amount_text": "Rs 34,48,456 incl GST",
   "quote_date_text": "24 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Requote after the OT decision",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Valid 30 days: expired.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3448456,
   "gst_included": true
  },
  {
   "key": "H157",
   "parent_key": "H143",
   "vendor": "MS Medical Technologies",
   "title": "Laminar OT 20x28 (AP-400)",
   "amount_text": "Rs 33,86,600 incl GST",
   "quote_date_text": "24 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Requote after the OT decision",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Valid 30 days: expired.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3386600,
   "gst_included": true
  },
  {
   "key": "H158",
   "parent_key": "H143",
   "vendor": "Life Infra and Developers",
   "title": "Laminar OT interior (EST-40)",
   "amount_text": "Rs 23,10,966",
   "quote_date_text": "6 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 2310966,
   "gst_included": null
  },
  {
   "key": "H159",
   "parent_key": "H143",
   "vendor": "Life Infra and Developers",
   "title": "Modular OT 2 interior (EST-42)",
   "amount_text": "Rs 8,69,478",
   "quote_date_text": "7 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 869478,
   "gst_included": null
  },
  {
   "key": "H160",
   "parent_key": "H143",
   "vendor": "Life Infra and Developers",
   "title": "Modular OT 3 interior (EST-43)",
   "amount_text": "Rs 8,69,478",
   "quote_date_text": "7 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 869478,
   "gst_included": null
  },
  {
   "key": "H161",
   "parent_key": "H143",
   "vendor": "Kiran (Kamala Hassan sir reference)",
   "title": "OT quote",
   "amount_text": null,
   "quote_date_text": "promised 4 Dec",
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Check if it came; follow up",
   "owner_username": "kaushal",
   "follow_up": "2026-12-24",
   "notes": "Promised or to be asked.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H179",
   "parent_key": "H177",
   "vendor": "Srinu (Madhu sir reference)",
   "title": "Networking and CCTV (VGRAND HEALTHCARE PVT LTD QUOTES.xlsx)",
   "amount_text": "not read",
   "quote_date_text": "27 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Move the Excel here and read it",
   "owner_username": "deepika_m",
   "follow_up": "2026-12-24",
   "notes": "Received.",
   "source": "WhatsApp quotations group (export to 5 Dec)"
  },
  {
   "key": "H207",
   "parent_key": "H197",
   "vendor": "Philips (BMEC)",
   "title": "Achieva 1.5T MRI (QUO-03175)",
   "amount_text": "Rs 3,67,50,000 incl GST",
   "quote_date_text": "10 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Ask: new or refurbished, and renew",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). New or used not stated.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 36750000,
   "gst_included": true
  },
  {
   "key": "H208",
   "parent_key": "H197",
   "vendor": "Philips (BMEC)",
   "title": "Ingenia 1.5T MRI (QUO-03174)",
   "amount_text": "Rs 5.25 crore",
   "quote_date_text": "10 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H209",
   "parent_key": "H197",
   "vendor": "United Imaging",
   "title": "uMR 580 1.5T MRI (01282)",
   "amount_text": "not read",
   "quote_date_text": "10 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H210",
   "parent_key": "H197",
   "vendor": "Philips (BMEC)",
   "title": "Ingenuity 128-slice CT (QUO-03173)",
   "amount_text": "Rs 2,20,50,000 incl GST",
   "quote_date_text": "10 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Get 2 more quotes",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 22050000,
   "gst_included": true
  },
  {
   "key": "H211",
   "parent_key": "H197",
   "vendor": "United Imaging",
   "title": "uCT 780 CT (01285)",
   "amount_text": "not read",
   "quote_date_text": "10 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H212",
   "parent_key": "H197",
   "vendor": "Allengers",
   "title": "MARS 30 fixed DR (QID-21047)",
   "amount_text": "Rs 20,36,000 incl GST",
   "quote_date_text": "23 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 2036000,
   "gst_included": true
  },
  {
   "key": "H213",
   "parent_key": "H197",
   "vendor": "Allengers",
   "title": "MARS-4.2 mobile DR (QID-21041)",
   "amount_text": "Rs 14,70,000 incl GST",
   "quote_date_text": "23 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 1470000,
   "gst_included": true
  },
  {
   "key": "H214",
   "parent_key": "H197",
   "vendor": "Allengers",
   "title": "Mam Venus Plus digital mammography (QID-21048)",
   "amount_text": "not read",
   "quote_date_text": "23 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H215",
   "parent_key": "H197",
   "vendor": "BET Medical",
   "title": "Lilyum analog mammography (AP-6075)",
   "amount_text": "Rs 54,00,000",
   "quote_date_text": "8 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report. Valid 30 days.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 5400000,
   "gst_included": null
  },
  {
   "key": "H216",
   "parent_key": "H197",
   "vendor": "Samsung",
   "title": "V8 radiology ultrasound x2",
   "amount_text": "Rs 1,17,00,000 incl GST",
   "quote_date_text": "21 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Confirm 1 or 2 units",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Two identical quotes; 3-yr warranty.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 11700000,
   "gst_included": true
  },
  {
   "key": "H217",
   "parent_key": "H197",
   "vendor": "Samsung",
   "title": "HM70 EVO portable ultrasound x2",
   "amount_text": "Rs 47,00,000 incl GST",
   "quote_date_text": "21 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Confirm 1 or 2 units",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Two identical quotes.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 4700000,
   "gst_included": true
  },
  {
   "key": "H218",
   "parent_key": "H197",
   "vendor": "Mevian Technology",
   "title": "Refurbished CT/MRI/cath lab (brochure notes)",
   "amount_text": "CT Rs 1.6 Cr; MRI Rs 3-4 Cr",
   "quote_date_text": "11 Dec",
   "status": "received",
   "in_bank_report": false,
   "next_step": "Ask for formal quotes",
   "owner_username": null,
   "follow_up": null,
   "notes": "Received. Handwritten notes, not formal quotes.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H232",
   "parent_key": "H222",
   "vendor": "Philips (BMEC)",
   "title": "Allura FD20 cath lab (QUO-03172)",
   "amount_text": "Rs 2,20,50,000 incl GST",
   "quote_date_text": "10 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Renew; check refurbished option",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 22050000,
   "gst_included": true
  },
  {
   "key": "H233",
   "parent_key": "H222",
   "vendor": "Samsung",
   "title": "CV8 2D echo",
   "amount_text": "Rs 48,25,000 incl GST",
   "quote_date_text": "22 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 4825000,
   "gst_included": true
  },
  {
   "key": "H234",
   "parent_key": "H222",
   "vendor": "Trinethra Medi Tech",
   "title": "BPL ECG x6, TMT, Holter (in TMTVJA-260)",
   "amount_text": "Rs 13,86,000 incl GST",
   "quote_date_text": "28 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Negotiate the ECG price",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Same BPL ECG seen at Rs 1.35 lakh vs Rs 2 lakh elsewhere.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 1386000,
   "gst_included": true
  },
  {
   "key": "H247",
   "parent_key": "H237",
   "vendor": "Trinethra Medi Tech",
   "title": "ICU, cardiology and OT equipment, 24 lines (TMTVJA-260)",
   "amount_text": "Rs 5,18,13,950 incl GST",
   "quote_date_text": "28 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Negotiate: no 100% advance, 3-yr warranty",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). 100% advance, valid 30 days, 1-yr warranty. Only some lines used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 51813950,
   "gst_included": true
  },
  {
   "key": "H248",
   "parent_key": "H237",
   "vendor": "Vinayaka Enterprises",
   "title": "Neonatal and critical care (Quotation 45)",
   "amount_text": "Rs 4,86,93,750 incl GST",
   "quote_date_text": "28 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). Only neonatal lines used.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 48693750,
   "gst_included": true
  },
  {
   "key": "H249",
   "parent_key": "H237",
   "vendor": "PH Med Solutions (Schiller)",
   "title": "Truscope III monitor",
   "amount_text": "Rs 2.5 lakh with CO2, 3-yr warranty",
   "quote_date_text": "7 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H250",
   "parent_key": "H237",
   "vendor": "PH Med Solutions (Schiller)",
   "title": "Defigard 400X defibrillator",
   "amount_text": "not read",
   "quote_date_text": "7 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H251",
   "parent_key": "H237",
   "vendor": "Mindray",
   "title": "Critical care package (target)",
   "amount_text": "target about Rs 69.1 lakh before GST",
   "quote_date_text": null,
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Send the specification sheet",
   "owner_username": null,
   "follow_up": null,
   "notes": "Promised or to be asked. No price list; online prices are dealer asks.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H252",
   "parent_key": "H237",
   "vendor": "Edan",
   "title": "Monitors",
   "amount_text": "Rs 80,000 to 95,000; with CO2 Rs 2.2-2.5 lakh",
   "quote_date_text": null,
   "status": "received",
   "in_bank_report": false,
   "next_step": "Get a written quote",
   "owner_username": null,
   "follow_up": null,
   "notes": "Received. From the expo/brochure notes.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H266",
   "parent_key": "H256",
   "vendor": "Vinayaka Enterprises",
   "title": "Zeal warmers x5, resuscitation x2, phototherapy x10",
   "amount_text": "Rs 18,11,250 incl GST",
   "quote_date_text": "28 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 1811250,
   "gst_included": true
  },
  {
   "key": "H279",
   "parent_key": "H269",
   "vendor": "Life Medical Systems",
   "title": "OT tables x4, lights x4, viewers (LM-Q723)",
   "amount_text": "Rs 23,41,100",
   "quote_date_text": "6 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 2341100,
   "gst_included": null
  },
  {
   "key": "H280",
   "parent_key": "H269",
   "vendor": "BET Medical",
   "title": "OT tables, lights, Doro (AP-6074), 7 options",
   "amount_text": "Rs 7.5 to 34.1 lakh per option",
   "quote_date_text": "8 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H281",
   "parent_key": "H269",
   "vendor": "Trinethra Medi Tech",
   "title": "Staan OT tables and Discover lights x5",
   "amount_text": "lights Rs 39,37,500",
   "quote_date_text": "28 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H282",
   "parent_key": "H269",
   "vendor": "Trinethra Medi Tech",
   "title": "Anaesthesia workstations BPL x4 + Penlon MRI-safe",
   "amount_text": "Rs 1,01,43,000 incl GST",
   "quote_date_text": "28 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Question the MRI-safe workstation",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). MRI-safe one is Rs 68.8 lakh: question it.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 10143000,
   "gst_included": true
  },
  {
   "key": "H283",
   "parent_key": "H269",
   "vendor": "PH Med Solutions (Schiller)",
   "title": "Anaesthesia S22 x3 + S23 x1",
   "amount_text": "Rs 30,45,000",
   "quote_date_text": "7 Oct",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3045000,
   "gst_included": null
  },
  {
   "key": "H284",
   "parent_key": "H269",
   "vendor": "Allengers",
   "title": "HF 59SR Plus C-arm (QID-21040)",
   "amount_text": "Rs 17,90,000 incl GST",
   "quote_date_text": "23 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 1790000,
   "gst_included": true
  },
  {
   "key": "H285",
   "parent_key": "H269",
   "vendor": "PH Med Solutions (Stryker)",
   "title": "1688 4K laparoscopy tower",
   "amount_text": "Rs 65,00,000 incl GST",
   "quote_date_text": "7 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Question the price; get 2 more quotes",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 6500000,
   "gst_included": true
  },
  {
   "key": "H286",
   "parent_key": "H269",
   "vendor": "Trinethra Medi Tech",
   "title": "Instrument sets + Staan drill and saw",
   "amount_text": "Rs 53,13,000 incl GST",
   "quote_date_text": "28 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Break the Rs 47 lakh instruments line into sets",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 5313000,
   "gst_included": true
  },
  {
   "key": "H303",
   "parent_key": "H293",
   "vendor": "Nihon Kohden",
   "title": "Digital video EEG",
   "amount_text": "Rs 20,34,900 incl GST",
   "quote_date_text": "25 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 2034900,
   "gst_included": true
  },
  {
   "key": "H304",
   "parent_key": "H293",
   "vendor": "Nihon Kohden",
   "title": "4-channel ENMG",
   "amount_text": "Rs 20,79,000 incl GST",
   "quote_date_text": "25 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 2079000,
   "gst_included": true
  },
  {
   "key": "H305",
   "parent_key": "H293",
   "vendor": "Nihon Kohden",
   "title": "Polysomnography level 1",
   "amount_text": "Rs 44,67,750 incl GST",
   "quote_date_text": "25 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Question whether needed on day 1",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 4467750,
   "gst_included": true
  },
  {
   "key": "H351",
   "parent_key": "H341",
   "vendor": "Fresenius",
   "title": "4008S HD machines x4",
   "amount_text": "Rs 37,67,400 incl GST",
   "quote_date_text": "25 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3767400,
   "gst_included": true
  },
  {
   "key": "H352",
   "parent_key": "H341",
   "vendor": "Fresenius",
   "title": "5008S online HDF",
   "amount_text": "Rs 18,53,250",
   "quote_date_text": "25 Nov",
   "status": "received",
   "in_bank_report": false,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "Received; not used in the bank report.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 1853250,
   "gst_included": null
  },
  {
   "key": "H365",
   "parent_key": "H355",
   "vendor": "Life Medical Systems",
   "title": "Beds and furniture, 24 items (LM-Q721)",
   "amount_text": "Rs 1,09,86,272",
   "quote_date_text": "6 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 10986272,
   "gst_included": null
  },
  {
   "key": "H366",
   "parent_key": "H355",
   "vendor": "Welcraft Healthcare",
   "title": "Hospital furniture",
   "amount_text": "Rs 76,08,640 incl GST",
   "quote_date_text": "27 Oct",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 7608640,
   "gst_included": true
  },
  {
   "key": "H367",
   "parent_key": "H355",
   "vendor": "Quali Surge / Paramount / Staan",
   "title": "Beds (brochures)",
   "amount_text": null,
   "quote_date_text": "11 Dec",
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Ask for written quotes",
   "owner_username": null,
   "follow_up": null,
   "notes": "Promised or to be asked.",
   "source": "Notion: Hospital Procurement"
  },
  {
   "key": "H382",
   "parent_key": "H372",
   "vendor": "Kishore S Medical Service",
   "title": "Steam 450 L, ETO 127 L, steam-cum-ETO 235 L (AP-Sales-169)",
   "amount_text": "Rs 38,00,000 incl GST",
   "quote_date_text": "28 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": "Negotiate stage payments",
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec). 100% advance with PO.",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3800000,
   "gst_included": true
  },
  {
   "key": "H435",
   "parent_key": "H425",
   "vendor": "Suvarna Technosoft",
   "title": "HIMS and EMR (STPL/HIMS/112026/SM013)",
   "amount_text": "Rs 35,40,000 incl GST",
   "quote_date_text": "23 Nov",
   "status": "received",
   "in_bank_report": true,
   "next_step": null,
   "owner_username": null,
   "follow_up": null,
   "notes": "In the bank report (3 Dec).",
   "source": "Notion: Hospital Procurement",
   "amount_rupees": 3540000,
   "gst_included": true
  },
  {
   "key": "H436",
   "parent_key": "H425",
   "vendor": "AmbalSoft / Shivam Medisoft",
   "title": "Software (brochures)",
   "amount_text": null,
   "quote_date_text": "11 Dec",
   "status": "awaited",
   "in_bank_report": false,
   "next_step": "Ask for written quotes",
   "owner_username": null,
   "follow_up": null,
   "notes": "Promised or to be asked.",
   "source": "Notion: Hospital Procurement"
  }
 ],
 "existing": [
  {
   "todo_id": 179,
   "department": "Approvals & Licences"
  },
  {
   "todo_id": 189,
   "department": "Approvals & Licences"
  },
  {
   "todo_id": 739,
   "department": "Approvals & Licences"
  },
  {
   "todo_id": 190,
   "department": "Approvals & Licences"
  },
  {
   "todo_id": 57,
   "department": "Finance & Loan"
  },
  {
   "todo_id": 180,
   "department": "Finance & Loan"
  },
  {
   "todo_id": 741,
   "department": "Finance & Loan"
  },
  {
   "todo_id": 267,
   "department": "Finance & Loan"
  },
  {
   "todo_id": 131,
   "department": "Finance & Loan"
  },
  {
   "todo_id": 72,
   "department": "Construction & MEP"
  },
  {
   "todo_id": 128,
   "department": "Construction & MEP"
  }
 ]
}$data$;
  biz INT;
  board INT;
  owner_user INT;
  depts JSONB := '{}';   -- department name -> id
  made JSONB := '{}';    -- item key -> todo id (new, or the one already there)
  sellers JSONB := '{}'; -- vendor name (lower) -> vendor id
  people JSONB := '{}';  -- username (lower) -> user id or null
  x JSONB;
  w JSONB;
  uname TEXT;
  who INT;
  vname TEXT;
  vid INT;
  parent_new INT;
  dept_id INT;
  found_id INT;
  new_id INT;
  n_items INT := 0;
  n_quotes INT := 0;
  n_existing INT := 0;
BEGIN
  SELECT id INTO biz FROM businesses WHERE name ILIKE '%health%care%' AND archived_at IS NULL ORDER BY id LIMIT 1;
  IF biz IS NULL THEN
    RAISE NOTICE 'No hospital business found: nothing loaded';
    RETURN;
  END IF;
  SELECT id INTO owner_user FROM users WHERE status = 'active' AND (LOWER(username) = 'owner' OR role = 'super_admin')
    ORDER BY (LOWER(username) = 'owner') DESC NULLS LAST, id LIMIT 1;
  IF owner_user IS NULL THEN
    SELECT id INTO owner_user FROM users WHERE status = 'active' ORDER BY id LIMIT 1;
  END IF;
  SELECT id INTO board FROM boards WHERE business_id = biz AND is_default ORDER BY id LIMIT 1;

  FOR x IN SELECT * FROM jsonb_array_elements(data->'departments') LOOP
    SELECT id INTO dept_id FROM departments
      WHERE business_id = biz AND LOWER(name) = LOWER(x #>> '{}') AND archived_at IS NULL ORDER BY id LIMIT 1;
    IF dept_id IS NULL THEN
      INSERT INTO departments (business_id, name, sort_order, created_by)
      VALUES (biz, x #>> '{}', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM departments WHERE business_id = biz), owner_user)
      RETURNING id INTO dept_id;
    END IF;
    depts := depts || jsonb_build_object(x #>> '{}', dept_id);
  END LOOP;

  -- People by username. Not found = unassigned, with a notice.
  FOR uname IN SELECT DISTINCT u FROM (
      SELECT i->>'owner_username' AS u FROM jsonb_array_elements(data->'items') i
      UNION SELECT q->>'owner_username' FROM jsonb_array_elements(data->'quotes') q) s WHERE u IS NOT NULL LOOP
    SELECT id INTO who FROM users WHERE LOWER(username) = LOWER(uname) ORDER BY id LIMIT 1;
    IF who IS NULL THEN RAISE NOTICE 'User % not found: their items are left unassigned', uname; END IF;
    people := people || jsonb_build_object(LOWER(uname), who);
  END LOOP;

  -- Vendors: reused by name in this business, else made.
  FOR vname IN SELECT DISTINCT TRIM(v) FROM (
      SELECT i->'workflow'->>'vendor' AS v FROM jsonb_array_elements(data->'items') i
      UNION SELECT q->>'vendor' FROM jsonb_array_elements(data->'quotes') q) s WHERE COALESCE(TRIM(v), '') <> '' LOOP
    SELECT id INTO vid FROM vendors WHERE business_id = biz AND LOWER(name) = LOWER(vname) AND archived_at IS NULL ORDER BY id LIMIT 1;
    IF vid IS NULL THEN
      INSERT INTO vendors (business_id, name, kind, created_by) VALUES (biz, vname, 'vendor', owner_user) RETURNING id INTO vid;
    END IF;
    sellers := sellers || jsonb_build_object(LOWER(vname), vid);
  END LOOP;

  -- Items, in order: a work category comes before its tasks.
  FOR x IN SELECT * FROM jsonb_array_elements(data->'items') LOOP
    dept_id := (depts->>(x->>'department'))::int;
    who := (people->>LOWER(COALESCE(x->>'owner_username', '')))::int;
    parent_new := NULL;
    IF x->>'parent_key' IS NOT NULL THEN
      parent_new := (made->>(x->>'parent_key'))::int;
      CONTINUE WHEN parent_new IS NULL;
    END IF;

    IF parent_new IS NULL THEN
      SELECT o.id INTO found_id FROM todos o JOIN task_classifications c ON c.todo_id = o.id
       WHERE c.department_id = dept_id AND o.parent_id IS NULL AND o.business_id = biz AND LOWER(o.title) = LOWER(x->>'title') ORDER BY o.id LIMIT 1;
    ELSE
      SELECT o.id INTO found_id FROM todos o
       WHERE o.parent_id = parent_new AND LOWER(o.title) = LOWER(x->>'title') ORDER BY o.id LIMIT 1;
    END IF;
    IF found_id IS NOT NULL THEN
      made := made || jsonb_build_object(x->>'key', found_id);
      CONTINUE;
    END IF;

    w := COALESCE(x->'workflow', '{}'::jsonb);
    vname := TRIM(COALESCE(w->>'vendor', ''));
    IF vname <> '' THEN w := w || jsonb_build_object('vendor_id', sellers->LOWER(vname)); END IF;

    INSERT INTO todos (created_by, title, notes, parent_id, business_id, board_id, labels, status, priority, is_done, due_date,
      assignee_id, assigned_at, review_state, item_type, workflow)
    VALUES (owner_user, x->>'title', COALESCE(x->>'notes', ''), parent_new, biz, board, ARRAY['Hospital'], 'todo',
      COALESCE((x->>'priority')::int, 3), FALSE, (x->>'due_date')::date, who, CASE WHEN who IS NULL THEN NULL ELSE NOW() END,
      'accepted', 'task', w)
    RETURNING id INTO new_id;
    made := made || jsonb_build_object(x->>'key', new_id);
    n_items := n_items + 1;

    IF who IS NOT NULL THEN
      INSERT INTO todo_members (todo_id, user_id, added_by, is_owner) VALUES (new_id, who, owner_user, TRUE) ON CONFLICT DO NOTHING;
    END IF;
    IF parent_new IS NULL THEN
      INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at)
      VALUES (new_id, dept_id, owner_user, NOW())
      ON CONFLICT (todo_id) DO UPDATE SET department_id = EXCLUDED.department_id, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = NOW();
    END IF;
  END LOOP;

  -- Quotes on their work category (or task). Received or Awaited, never Selected.
  FOR x IN SELECT * FROM jsonb_array_elements(data->'quotes') LOOP
    new_id := (made->>(x->>'parent_key'))::int;
    CONTINUE WHEN new_id IS NULL;
    vname := TRIM(COALESCE(x->>'vendor', ''));
    CONTINUE WHEN EXISTS (SELECT 1 FROM task_quotes q WHERE q.todo_id = new_id AND LOWER(q.vendor_name) = LOWER(vname)
                            AND LOWER(q.title) = LOWER(COALESCE(x->>'title', '')));
    who := (people->>LOWER(COALESCE(x->>'owner_username', '')))::int;
    INSERT INTO task_quotes (todo_id, vendor_id, vendor_name, title, amount_text, amount_rupees, gst_included, quote_date_text, status,
      in_bank_report, next_step, owner_id, follow_up, notes, source, created_by)
    VALUES (new_id, (sellers->>LOWER(vname))::int, vname, COALESCE(x->>'title', ''), NULLIF(x->>'amount_text', ''),
      (x->>'amount_rupees')::numeric, (x->>'gst_included')::boolean, NULLIF(x->>'quote_date_text', ''),
      CASE WHEN x->>'status' = 'awaited' THEN 'awaited' ELSE 'received' END, COALESCE((x->>'in_bank_report')::boolean, FALSE),
      NULLIF(x->>'next_step', ''), who, (x->>'follow_up')::date, NULLIF(x->>'notes', ''), NULLIF(x->>'source', ''), owner_user);
    n_quotes := n_quotes + 1;
  END LOOP;

  -- Existing TaskHub tasks: only their department changes.
  FOR x IN SELECT * FROM jsonb_array_elements(data->'existing') LOOP
    dept_id := (depts->>(x->>'department'))::int;
    IF EXISTS (SELECT 1 FROM todos WHERE id = (x->>'todo_id')::int AND business_id = biz) THEN
      INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at)
      VALUES ((x->>'todo_id')::int, dept_id, owner_user, NOW())
      ON CONFLICT (todo_id) DO UPDATE SET department_id = EXCLUDED.department_id, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = NOW();
      n_existing := n_existing + 1;
    ELSE
      RAISE NOTICE 'TaskHub task % is not in the hospital business here: not moved', x->>'todo_id';
    END IF;
  END LOOP;

  RAISE NOTICE 'Hospital data: % items, % quotes, % existing tasks classified', n_items, n_quotes, n_existing;
END
$seed$;
