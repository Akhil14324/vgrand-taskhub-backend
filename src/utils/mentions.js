const db = require('../db');

// Usernames are letters, digits, dot, underscore and hyphen (see USERNAME_PATTERN).
const MENTION_REGEX = /(^|[^A-Za-z0-9_.-])@([A-Za-z0-9._-]{2,50})/g;
const USERNAME_PATTERN = /^[a-z0-9._-]{3,30}$/;
const USERNAME_RULE = 'Username must be lowercase letters, numbers, dot, dash or underscore (3–30 characters, no spaces)';

/** Usernames are always stored lowercase, so "Akhil" and "akhil" are the same name. */
function cleanUsername(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

/** A free, lowercase username derived from a person's name: "V Akhil" -> "vakhil", then "vakhil2", ... */
async function suggestUsername(name, exec = db) {
  let base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24);
  if (base.length < 3) base = (base + 'user').slice(0, 24);
  for (let i = 0; i < 200; i++) {
    const candidate = i === 0 ? base : `${base}${i + 1}`;
    const taken = await exec.query('SELECT 1 FROM users WHERE LOWER(username) = $1', [candidate]);
    if (taken.rows.length === 0) return candidate;
  }
  return `${base}${Date.now() % 100000}`;
}

/** Extract @usernames from free text (lower-cased, unique). */
function extractMentions(text) {
  if (!text) return [];
  const names = new Set();
  for (const match of String(text).matchAll(MENTION_REGEX)) {
    names.add(match[2].replace(/[.-]+$/, '').toLowerCase());
  }
  return [...names].filter(Boolean);
}

// Words after which a name is part of the sentence ("send it to @ravi"), so it is kept.
const LINKING_WORDS = /(^|\s)(to|with|for|from|by|of|and|ask|call|tell|meet)$/i;

/**
 * The title without the "@name" tags of the people who now own the to-do: the Owner column already shows them. Only
 * tags at the start or the end are removed; a name inside a sentence stays. A title that is nothing but tags is kept.
 *
 * @param {string} title
 * @param {{ username?: string, name?: string }[]} owners
 */
function stripOwnerMentions(title, owners = []) {
  const tags = new Set();
  for (const person of owners) {
    if (person.username) tags.add(String(person.username).toLowerCase());
    if (person.name) tags.add(String(person.name).split(' ')[0].toLowerCase());
  }
  const original = String(title || '');
  if (!tags.size) return original;
  const isOwner = (raw) => tags.has(raw.replace(/[.-]+$/, '').toLowerCase());

  let text = original.trim();
  for (;;) {
    const hit = text.match(/^@([A-Za-z0-9._-]{2,50})(?![A-Za-z0-9_'’])[\s,.:;-]*/);
    if (!hit || !isOwner(hit[1])) break;
    text = text.slice(hit[0].length);
  }
  for (;;) {
    const hit = text.match(/(^|[\s,])@([A-Za-z0-9._-]{2,50})[\s,;:]*$/);
    if (!hit || !isOwner(hit[2])) break;
    const before = text.slice(0, hit.index).replace(/[\s,;:-]+$/, '');
    if (LINKING_WORDS.test(before)) break;
    text = before;
  }
  return text.trim() || original;
}

/**
 * Resolve mentioned users from text and/or explicit ids chosen in the autocomplete.
 * Returns active user rows { id, name, username }.
 */
async function resolveMentions(text, explicitIds = []) {
  const names = extractMentions(text);
  const ids = (Array.isArray(explicitIds) ? explicitIds : []).map(Number).filter(Boolean);
  if (names.length === 0 && ids.length === 0) return [];
  const result = await db.query(
    `SELECT id, name, username FROM users
     WHERE status != 'inactive'
       AND (LOWER(username) = ANY($1::text[]) OR id = ANY($2::int[]))`,
    [names, ids]
  );
  const rows = result.rows;
  // A tag that is not a username ("@Varun" for "varunk") still reaches the person when it names exactly one
  // active person by first name.
  const known = new Set(rows.map((r) => String(r.username).toLowerCase()));
  for (const n of names.filter((x) => !known.has(x) && x !== 'me' && x !== 'claude')) {
    const hit = await db.query(
      `SELECT id, name, username FROM users
       WHERE status != 'inactive' AND LOWER(split_part(name, ' ', 1)) = $1`,
      [n]
    );
    if (hit.rows.length === 1 && !rows.some((r) => r.id === hit.rows[0].id)) rows.push(hit.rows[0]);
  }
  return rows;
}

module.exports = { extractMentions, resolveMentions, stripOwnerMentions, USERNAME_PATTERN, USERNAME_RULE, cleanUsername, suggestUsername };
