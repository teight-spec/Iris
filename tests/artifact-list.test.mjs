import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {hash} from '../core/util.mjs';
import {listConversationArtifacts} from '../core/artifact-list.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'iris-file-list-'));
  const runtime = new Runtime(dir, {fixture: true});
  const store = runtime.store;
  t.after(async () => {await runtime.close(); rmSync(dir, {recursive: true, force: true});});
  const add = (id, owner, filename, time = '2026-03-05T10:00:00.000Z') =>
    store.run('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)',
      id, owner, 'synthetic-run', filename, 'private body', hash('private body'), time);
  const list = (query = '', cursor = null, conversationId = 'iris') =>
    listConversationArtifacts(store, {conversationId, query, cursor});
  return {runtime, store, add, list};
}

test('older files are reachable once across equal timestamps and an interleaved newer insertion', t => {
  const {add, list} = fixture(t);
  const ids = Array.from({length: 62}, (_, i) => 'doc-' + i.toString().padStart(3, '0'));
  for (const id of ids) add(id, 'iris', '文稿.md');
  add('elsewhere', 'prices', '文稿.md');
  let page = list('文稿');
  assert.equal(page.files.length, 20);
  assert.deepEqual(Object.keys(page.files[0]).sort(), ['created_at', 'filename', 'id']);
  const found = page.files.map(f => f.id);
  add('new', 'iris', '文稿.md', '2026-03-06T00:00:00.000Z');
  while (page.next) {
    page = list('文稿', page.next);
    assert.ok(page.files.length > 0 && page.files.length <= 20);
    found.push(...page.files.map(f => f.id));
  }
  assert.deepEqual(found, ids.reverse());
  assert.equal(list('文稿').files[0].id, 'new');
  assert.deepEqual(list('文稿', null, 'prices').files.map(f => f.id), ['elsewhere']);
});

test('filename lookup matches literal punctuation and never searches body or another conversation', t => {
  const {runtime, add, list} = fixture(t);
  add('a', 'iris', '报价 50%_Q1.md');
  add('b', 'iris', '报价 500Q1.md');
  add('c', 'prices', '报价 50%_Q1.md');
  assert.deepEqual(list('  %_q1  ').files.map(f => f.id), ['a']);
  assert.deepEqual(list('private body'), {files: [], next: null});
  assert.equal(runtime.artifact('a', 'iris').filename, '报价 50%_Q1.md');
  assert.throws(() => runtime.artifact('c', 'iris'), {code: 'ARTIFACT_CHANGED'});
  assert.equal(runtime.artifact('c').conversation_id, 'prices');
  assert.throws(() => list('文'.repeat(101)), {code: 'INVALID_INPUT'});
  assert.throws(() => list('', null, 'missing'), {code: 'NOT_FOUND'});
});

test('a stale or differently scoped page cursor cannot leak, duplicate or reopen results', t => {
  const {store, add, list} = fixture(t);
  for (let i=0; i<25; i++) add('r'+i, 'iris', '记录.txt');
  const cursor = list('记录').next;
  assert.ok(cursor);
  assert.throws(() => list('另一份', cursor), {code: 'FILE_LIST_CHANGED'});
  assert.throws(() => list('记录', cursor, 'prices'), {code: 'FILE_LIST_CHANGED'});
  add('p1','prices','记录.txt');
  assert.throws(() => list('记录', {...cursor, id:'p1'}), {code:'FILE_LIST_CHANGED'});
  add('other','iris','无关.txt');
  assert.throws(() => list('记录', {...cursor, id:'other'}), {code:'FILE_LIST_CHANGED'});
  store.run('DELETE FROM artifacts WHERE id=?', cursor.id);
  assert.throws(() => list('记录', cursor), {code: 'FILE_LIST_CHANGED'});
  assert.ok(list('记录').files.length);
});
