const test = require('node:test');
const assert = require('node:assert');
const { statusAfter, statusOnDay } = require('./statusOnDay');

const END = new Date('2026-12-10T18:30:00Z');
const made = { created_at: '2026-12-01T05:00:00Z' };

test('a task with no event yet is still in its first status', () => {
  assert.strictEqual(statusOnDay(made, undefined, END), 'todo');
});

test('a task made after the day did not exist', () => {
  assert.strictEqual(statusOnDay({ created_at: '2026-12-10T18:30:00Z' }, undefined, END), null);
});

test('status, submitted and reopened events leave the status they moved to', () => {
  assert.strictEqual(statusAfter({ kind: 'status', to_value: 'in_progress' }), 'in_progress');
  assert.strictEqual(statusAfter({ kind: 'submitted', to_value: 'in_review' }), 'in_review');
  assert.strictEqual(statusAfter({ kind: 'reopened', to_value: 'todo' }), 'todo');
});

test('finishing is done, but a repeating task is open again', () => {
  assert.strictEqual(statusAfter({ kind: 'completed', meta: {} }), 'done');
  assert.strictEqual(statusAfter({ kind: 'completed', meta: { recurring: true } }), 'todo');
});

test('a task entered a week earlier and finished that day shows as done', () => {
  const t = { created_at: '2026-12-03T05:00:00Z' };
  assert.strictEqual(statusOnDay(t, { kind: 'completed', meta: {} }, END), 'done');
});
