'use strict';
// A department made after migration 115 still gets what the earlier ones got: a code letter (the first letter of its name,
// made unique in the business) and the six standard status columns. Safe to call twice; it only fills what is missing.
const db = require('../db');

const LABELS = [['Not started', 'grey', 'todo'], ['Working on it', 'amber', 'in_progress'], ['Waiting on vendor', 'red', 'blocked'],
  ['For approval', 'purple', 'in_review'], ['On hold', 'slate', 'on_hold'], ['Done', 'green', 'done']];

/** The letter for a name that no other active department of the business uses (pure helper, tested). */
function pickLetter(name, taken) {
  const first = (String(name || '').replace(/[^A-Za-z]/g, '')[0] || 'X').toUpperCase();
  const used = new Set([...taken].map((x) => String(x || '').toUpperCase()));
  for (let i = 0; i < 26; i++) {
    const c = String.fromCharCode(65 + ((first.charCodeAt(0) - 65 + i) % 26));
    if (!used.has(c)) return c;
  }
  return first;
}

async function ensureDepartmentDefaults(departmentId) {
  const d = (await db.query('SELECT id, business_id, name, code_letter FROM departments WHERE id = $1', [departmentId])).rows[0];
  if (!d) return;
  if (!d.code_letter) {
    const taken = (await db.query('SELECT code_letter FROM departments WHERE business_id = $1 AND archived_at IS NULL AND code_letter IS NOT NULL', [d.business_id])).rows.map((r) => r.code_letter);
    await db.query('UPDATE departments SET code_letter = $2 WHERE id = $1 AND code_letter IS NULL', [d.id, pickLetter(d.name, taken)]);
  }
  if (!(await db.query('SELECT 1 FROM department_status_labels WHERE department_id = $1 LIMIT 1', [d.id])).rowCount) {
    for (let i = 0; i < LABELS.length; i++) {
      await db.query('INSERT INTO department_status_labels (department_id, label, color, maps_to, sort_order) VALUES ($1, $2, $3, $4, $5)', [d.id, LABELS[i][0], LABELS[i][1], LABELS[i][2], i + 1]);
    }
  }
}

module.exports = { ensureDepartmentDefaults, pickLetter, LABELS };
