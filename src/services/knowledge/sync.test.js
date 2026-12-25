const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('./sync');
const { FOLDER } = require('../../utils/googleDrive');

const source = { id: 1, folder_id: 'ROOT', name: 'Hospital Related' };

// A tiny Drive: folder id -> { name, parents }.
function fakeDrive(folders) {
  const calls = [];
  return { calls, getFile: async (id) => { calls.push(id); if (!folders[id]) { const e = new Error('nope'); e.code = 'not_found'; throw e; } return { id, ...folders[id] }; } };
}

test('the version of a file changes with its modifiedTime or md5, and only then is it read again', () => {
  const f = { id: 'a', modifiedTime: '2026-11-01T10:00:00.000Z', md5Checksum: 'abc' };
  const existing = { status: 'indexed', md5_or_version: sync.versionOf(f) };
  assert.equal(sync.needsIndexing(null, f), true, 'a new id');
  assert.equal(sync.needsIndexing(existing, f), false, 'same id, same version: nothing to do');
  assert.equal(sync.needsIndexing(existing, { ...f, name: 'renamed.pdf' }), false, 'a rename alone does not re-read it');
  assert.equal(sync.needsIndexing(existing, { ...f, modifiedTime: '2026-11-02T10:00:00.000Z' }), true, 'modifiedTime changed');
  assert.equal(sync.needsIndexing(existing, { ...f, md5Checksum: 'def' }), true, 'md5 changed');
  assert.equal(sync.needsIndexing({ ...existing, status: 'deleted' }, f), true, 'came back after being deleted');
});

test('changes: trashed, removed and moved-out files are deleted; folders ask for a re-list; only files inside count', () => {
  const inside = { inside: true, path: 'Hospital Related / BOQ' };
  const outside = { inside: false, path: '' };
  assert.equal(sync.changeAction({ fileId: 'a', removed: true }, null), 'delete');
  assert.equal(sync.changeAction({ fileId: 'a', file: { id: 'a', trashed: true } }, inside), 'delete');
  assert.equal(sync.changeAction({ fileId: 'a', file: { id: 'a', mimeType: FOLDER } }, inside), 'folder');
  assert.equal(sync.changeAction({ fileId: 'a', file: { id: 'a', mimeType: 'application/pdf' } }, inside), 'upsert');
  assert.equal(sync.changeAction({ fileId: 'a', file: { id: 'a', mimeType: 'application/pdf' } }, outside), 'drop');
});

test('folder filtering: parents are walked up to the configured folder and paths are built from folder names', async () => {
  const drive = fakeDrive({
    BOQ: { name: 'BOQ', parents: ['ROOT'] },
    G8: { name: 'G8', parents: ['BOQ'] },
    OTHER: { name: 'Personal', parents: ['SOMEWHERE'] },
    SOMEWHERE: { name: 'My Drive stuff', parents: [] },
  });
  const where = sync.ancestry(drive, source, new Map());
  assert.deepEqual(await where({ parents: ['ROOT'] }), { inside: true, path: 'Hospital Related' });
  assert.deepEqual(await where({ parents: ['G8'] }), { inside: true, path: 'Hospital Related / BOQ / G8' });
  assert.equal((await where({ parents: ['OTHER'] })).inside, false);
  assert.equal((await where({ parents: ['UNKNOWN'] })).inside, false, 'a folder the account cannot read is outside');
  assert.equal((await where({ parents: [] })).inside, false);
});

test('ancestry is cached for the run: a folder is looked up once', async () => {
  const drive = fakeDrive({ BOQ: { name: 'BOQ', parents: ['ROOT'] } });
  const where = sync.ancestry(drive, source, new Map());
  await where({ parents: ['BOQ'] });
  await where({ parents: ['BOQ'] });
  assert.deepEqual(drive.calls, ['BOQ']);
});
