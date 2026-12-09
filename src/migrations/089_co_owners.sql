-- Migration: 089_co_owners.sql
-- A business task keeps ONE accountable person (todos.assignee_id: permissions, review, status and notifications all
-- follow them). Others can own it alongside: a todo_members row flagged is_owner. A to-do's `owners` are the
-- accountable person first, then the co-owners.
ALTER TABLE todo_members ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_todo_members_owner ON todo_members(todo_id) WHERE is_owner;
