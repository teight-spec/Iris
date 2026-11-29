import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync, writeFileSync, lstatSync, existsSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../core/store.mjs';
import {Recovery, encryptBackup} from '../core/recovery.mjs';
import {hash} from '../core/util.mjs';

const pass = 'synthetic passphrase only';
const sentence = 'R7 使用单独的数据目录，不会自动读取或改写以往的 R5 数据。';

function temp(name) { return mkdtempSync(join(tmpdir(), name)); }
function checkpoint(store) { store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
function fileStamp(path) { const st = lstatSync(path); return {mtimeMs: st.mtimeMs, bytes: hash(readFileSync(path))}; }
function readOnly(path, sql) { const db = new DatabaseSync(path, {readOnly: true}); try { return db.prepare(sql).all(); } finally { db.close(); } }
function library() {
  const dir = temp('iris-r5-src-');
  const store = new Store(dir);
  const message = store.message('iris', 'user', '来自副本的句子', {attachment: {filename: 'note.txt', text: '副本附件'}});
  const now = new Date().toISOString();
  store.run('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)', 'mem-1', 'iris', '来自副本的记忆', message, hash('来自副本的句子'), '夹具', 1, 'active', now);
  store.run('INSERT INTO prices(id,item,amount_minor,currency,source_id,revision,state,created_at,field_sources) VALUES(?,?,?,?,?,?,?,?,?)', 'price-1', '夹具物品', 100, 'CNY', message, 1, 'active', now, '{}');
  store.run('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)', 'art-1', 'iris', 'run-1', '成果.md', '夹具成果', hash('夹具成果'), now);
  checkpoint(store);
  store.close();
  return {dir, path: join(dir, 'iris.sqlite')};
}
function currentRoot() {
  const root = temp('iris-r5-app-');
  const store = new Store(join(root, 'state'));
  store.message('iris', 'user', '迁入前的句子');
  checkpoint(store);
  store.close();
  return root;
}
function restoreCount(root) {
  const base = join(root, 'restores');
  return existsSync(base) ? readdirSync(base).filter(name => /^[a-f0-9-]{36}$/.test(name)).length : 0;
}

test('r5 import copies a selected library, keeps the previous store reachable, and leaves the source untouched', () => {
  const source = library();
  const root = currentRoot();
  const before = fileStamp(source.path);
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  const recovery = new Recovery(root);
  const staged = recovery.stageImport(source.path);
  const activated = recovery.importActivate(staged.restoreId);
  assert.equal(activated.transfers, 0);
  assert.equal(JSON.stringify(activated).includes(source.dir), false);
  assert.equal(activated.receipt.sourceName, 'iris.sqlite');
  assert.equal(activated.receipt.schema, 3);
  assert.equal(activated.receipt.counts.messages, 1);
  assert.equal(activated.receipt.counts.memories, 1);
  assert.equal(activated.receipt.counts.prices, 1);
  assert.equal(activated.receipt.counts.attachments, 1);
  assert.equal(activated.receipt.counts.artifacts, 1);
  assert.equal(readOnly(join(recovery.storePath(), 'iris.sqlite'), "SELECT body FROM messages").some(row => row.body === '来自副本的句子'), true);
  assert.equal(readOnly(join(recovery.storePath(), 'iris.sqlite'), 'SELECT body FROM memories')[0].body, '来自副本的记忆');
  assert.deepEqual(fileStamp(source.path), before);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  recovery.revertImport();
  assert.equal(recovery.selected(), 'state');
  assert.equal(readOnly(join(root, 'state', 'iris.sqlite'), "SELECT body FROM messages")[0].body, '迁入前的句子');
  assert.equal(existsSync(join(root, 'restores', staged.restoreId, 'iris.sqlite')), true);
  assert.equal(readOnly(join(root, 'restores', staged.restoreId, 'iris.sqlite'), "SELECT body FROM messages").some(row => row.body === '来自副本的句子'), true);
  assert.deepEqual(fileStamp(source.path), before);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import stops on a schema it cannot understand and does not replace the current store', () => {
  const sourceDir = temp('iris-r5-bad-schema-');
  const source = join(sourceDir, 'foreign.sqlite');
  const db = new DatabaseSync(source);
  db.exec('CREATE TABLE evil(x); PRAGMA user_version=3;');
  db.close();
  const root = currentRoot();
  const before = fileStamp(source);
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  const recovery = new Recovery(root);
  assert.throws(() => recovery.stageImport(source), {code: 'RESTORE_SCHEMA'});
  assert.equal(recovery.selected(), 'state');
  assert.equal(existsSync(recovery.pointer), false);
  assert.deepEqual(fileStamp(source), before);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  assert.equal(readOnly(join(root, 'state', 'iris.sqlite'), "SELECT body FROM messages")[0].body, '迁入前的句子');
  rmSync(sourceDir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import stops on failed integrity and discards the copy', () => {
  const source = library();
  const db = new DatabaseSync(source.path);
  db.exec("PRAGMA foreign_keys=OFF; DELETE FROM conversations WHERE id='iris'; PRAGMA wal_checkpoint(TRUNCATE);");
  db.close();
  const root = currentRoot();
  const before = fileStamp(source.path);
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  const recovery = new Recovery(root);
  assert.throws(() => recovery.stageImport(source.path), {code: 'RESTORE_INTEGRITY'});
  assert.equal(recovery.selected(), 'state');
  assert.equal(restoreCount(root), 0);
  assert.deepEqual(fileStamp(source.path), before);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import interrupted before the pointer switch leaves the current store byte-for-byte', () => {
  const source = library();
  const root = currentRoot();
  const before = fileStamp(source.path);
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  const recovery = new Recovery(root);
  const staged = recovery.stageImport(source.path);
  const child = spawnSync(process.execPath, [new URL('./fixtures/import-crash.mjs', import.meta.url).pathname, root, staged.restoreId, 'before_pointer']);
  assert.equal(child.signal, 'SIGKILL');
  assert.equal(recovery.selected(), 'state');
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  assert.deepEqual(fileStamp(source.path), before);
  assert.equal(readOnly(join(root, 'state', 'iris.sqlite'), "SELECT body FROM messages")[0].body, '迁入前的句子');
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

const sidecarSentence = '这份库旁边还有未合并的 -wal 或 -shm，可能仍被打开。请先关掉原来的应用，再选一份已经复制出来的副本。';

test('r5 import stops before copying when the selected sqlite has an empty wal sidecar', () => {
  const source = library();
  writeFileSync(source.path + '-wal', Buffer.alloc(0));
  const root = currentRoot();
  const before = fileStamp(source.path);
  const sourceSize = lstatSync(source.path).size;
  const wal = fileStamp(source.path + '-wal');
  const walSize = lstatSync(source.path + '-wal').size;
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  assert.throws(() => new Recovery(root).stageImport(source.path), {message: sidecarSentence});
  assert.equal(restoreCount(root), 0);
  assert.equal(new Recovery(root).selected(), 'state');
  assert.deepEqual(fileStamp(source.path), before);
  assert.equal(lstatSync(source.path).size, sourceSize);
  assert.deepEqual(fileStamp(source.path + '-wal'), wal);
  assert.equal(lstatSync(source.path + '-wal').size, walSize);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import stops for a shm sidecar, a wal with contents, and an irisbackup sidecar', () => {
  const source = library();
  writeFileSync(source.path + '-shm', Buffer.from('shm-bytes'));
  writeFileSync(source.path + '-wal', Buffer.from('wal-bytes'));
  const root = currentRoot();
  const before = fileStamp(source.path);
  const sourceSize = lstatSync(source.path).size;
  const shm = fileStamp(source.path + '-shm');
  const shmSize = lstatSync(source.path + '-shm').size;
  const wal = fileStamp(source.path + '-wal');
  const walSize = lstatSync(source.path + '-wal').size;
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  assert.throws(() => new Recovery(root).stageImport(source.path), {message: sidecarSentence});
  assert.equal(restoreCount(root), 0);
  assert.deepEqual(fileStamp(source.path), before);
  assert.equal(lstatSync(source.path).size, sourceSize);
  assert.deepEqual(fileStamp(source.path + '-shm'), shm);
  assert.equal(lstatSync(source.path + '-shm').size, shmSize);
  assert.deepEqual(fileStamp(source.path + '-wal'), wal);
  assert.equal(lstatSync(source.path + '-wal').size, walSize);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  const backupDir = temp('iris-r5-bak-side-');
  const backup = join(backupDir, 'copy.irisbackup');
  writeFileSync(backup, Buffer.from('IRIS-BACKUP-1\nnot-opened'));
  writeFileSync(backup + '-shm', Buffer.alloc(0));
  const backupStamp = fileStamp(backup);
  const backupSize = lstatSync(backup).size;
  const shmStamp = fileStamp(backup + '-shm');
  const backupShmSize = lstatSync(backup + '-shm').size;
  assert.throws(() => new Recovery(root).stageImport(backup, pass), {message: sidecarSentence});
  assert.equal(restoreCount(root), 0);
  assert.equal(new Recovery(root).selected(), 'state');
  assert.deepEqual(fileStamp(backup), backupStamp);
  assert.equal(lstatSync(backup).size, backupSize);
  assert.deepEqual(fileStamp(backup + '-shm'), shmStamp);
  assert.equal(lstatSync(backup + '-shm').size, backupShmSize);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(backupDir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import still stages a clean sqlite that has no wal or shm sidecar', () => {
  const source = library();
  const root = currentRoot();
  const before = fileStamp(source.path);
  const staged = new Recovery(root).stageImport(source.path);
  assert.equal(staged.repeated, false);
  assert.equal(staged.alreadyStaged, false);
  assert.equal(restoreCount(root), 1);
  assert.equal(existsSync(source.path + '-wal'), false);
  assert.equal(existsSync(source.path + '-shm'), false);
  assert.equal(new Recovery(root).selected(), 'state');
  assert.deepEqual(fileStamp(source.path), before);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import after revert returns the existing restore without copying again', () => {
  const source = library();
  const root = currentRoot();
  const before = fileStamp(source.path);
  const sourceSize = lstatSync(source.path).size;
  const recovery = new Recovery(root);
  const staged = recovery.stageImport(source.path);
  recovery.importActivate(staged.restoreId);
  const copies = restoreCount(root);
  recovery.revertImport();
  const again = recovery.stageImport(source.path);
  assert.equal(restoreCount(root), copies);
  assert.deepEqual(fileStamp(source.path), before);
  assert.equal(lstatSync(source.path).size, sourceSize);
  assert.equal(again.alreadyStaged, true);
  assert.equal(again.repeated, false);
  assert.equal(again.restoreId, staged.restoreId);
  recovery.importActivate(again.restoreId);
  assert.equal(recovery.selected(), 'restores/' + staged.restoreId);
  assert.equal(readOnly(join(recovery.storePath(), 'iris.sqlite'), "SELECT body FROM messages").some(row => row.body === '来自副本的句子'), true);
  assert.deepEqual(fileStamp(source.path), before);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import of the same completed source does not copy again or delete the source', () => {
  const source = library();
  const root = currentRoot();
  const before = fileStamp(source.path);
  const recovery = new Recovery(root);
  const staged = recovery.stageImport(source.path);
  recovery.importActivate(staged.restoreId);
  const copies = restoreCount(root);
  const again = recovery.stageImport(source.path);
  assert.equal(again.repeated, true);
  assert.equal(again.transfers, 0);
  assert.equal(recovery.importActivate(staged.restoreId).repeated, true);
  assert.equal(restoreCount(root), copies);
  assert.equal(existsSync(source.path), true);
  assert.deepEqual(fileStamp(source.path), before);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});

test('r5 import makes no network transfer and does not default to a home or production directory', () => {
  const source = library();
  const backupDir = temp('iris-r5-backup-');
  const backup = join(backupDir, 'copy.irisbackup');
  writeFileSync(backup, encryptBackup(readFileSync(source.path), pass));
  const backupStamp = fileStamp(backup);
  const root = currentRoot();
  const previous = fileStamp(join(root, 'state', 'iris.sqlite'));
  let transfers = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (...args) => { transfers += 1; return original(...args); };
  try {
    const staged = new Recovery(root).stageImport(backup, pass);
    assert.equal(staged.transfers, 0);
    assert.equal(staged.receipt.counts.memories, 1);
    assert.equal(JSON.stringify(staged).includes(backupDir), false);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(transfers, 0);
  assert.equal(new Recovery(root).selected(), 'state');
  assert.deepEqual(fileStamp(backup), backupStamp);
  assert.deepEqual(fileStamp(join(root, 'state', 'iris.sqlite')), previous);
  for (const file of ['../core/recovery.mjs', '../electron/main.cjs', '../electron/preload.cjs', '../ui/settings.tsx', '../ui/main.tsx']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.equal(text.includes('homedir'), false);
    assert.equal(text.includes('IrisContinuityR5Data'), false);
  }
  const screen = readFileSync(new URL('../ui/main.tsx', import.meta.url), 'utf8');
  assert.equal(screen.includes(sentence), true);
  assert.equal(screen.includes('选择副本并核验'), false);
  const entry = readFileSync(new URL('../ui/settings.tsx', import.meta.url), 'utf8');
  const section = entry.slice(entry.indexOf('从副本迁入'));
  assert.equal(/已删除|已试通|已自动继续/.test(section), false);
  rmSync(source.dir, {recursive: true, force: true});
  rmSync(backupDir, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
});
