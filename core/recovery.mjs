import {DatabaseSync} from 'node:sqlite';
import {closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {createCipheriv, createDecipheriv, randomBytes, scryptSync} from 'node:crypto';
import {monthlyBudgetMicroCNY, validCount} from './meter.mjs';
import {validateHandoffMetadata} from './context-handoff.mjs';
import {schemaFor} from './topic-schema.mjs';
import {validateExportReceipts} from './export-receipts.mjs';
import {validateTopics} from './topics.mjs';
import {validateComposition} from './composition.mjs';
import {validateReplyDocumentMetadata} from './reply-document.mjs';
import {validateWorkMetadata} from './work-meta.mjs';
import {directory, durableFile, regular} from './secure-io.mjs';
import {fail, hash, id, isUuid} from './util.mjs';

const magic = Buffer.from('IRIS-BACKUP-1\n');
const limit = 64 * 1024 * 1024;

// A damaged prior ledger must not prevent reading one's backup or reopen paid budget.
export function chargeHoldForRestore(usage) {
  if (usage?.budgetBlocked === false && validCount(usage.committed)) {
    return usage.committed;
  }
  const known = validCount(usage?.knownCommitted) ? usage.knownCommitted : 0;
  return Math.max(monthlyBudgetMicroCNY, known);
}

function password(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 256) {
    fail('BACKUP_PASSWORD', '备份密码需要12至256个字符');
  }
}

function derive(value, salt) {
  return scryptSync(value, salt, 32, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
}

export function encryptBackup(bytes, pass) {
  password(pass);
  if (bytes.length > limit) {
    fail('BACKUP_LIMIT', '此版本备份上限64MB');
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = derive(pass, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(magic);
    const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([magic, salt, iv, cipher.getAuthTag(), body]);
  } finally {
    key.fill(0);
  }
}

export function decryptBackup(bytes, pass) {
  password(pass);
  if (bytes.length < magic.length + 45 || bytes.length > limit + 100 || !bytes.subarray(0, magic.length).equals(magic)) {
    fail('BACKUP_FORMAT', '备份格式不可用');
  }
  let offset = magic.length;
  const salt = bytes.subarray(offset, (offset += 16));
  const iv = bytes.subarray(offset, (offset += 12));
  const tag = bytes.subarray(offset, (offset += 16));
  const key = derive(pass, salt);
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(magic);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(bytes.subarray(offset)), cipher.final()]);
  } catch {
    fail('BACKUP_AUTH', '密码不符或备份已损坏；当前数据没有改变');
  } finally {
    key.fill(0);
  }
}

function layout(db) {
  return db
    .prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")
    .all()
    .map(r => ({...r, sql: r.sql?.replace(/\s+/g, ' ').trim()}));
}

// Older schema-3 snapshots can lack app-owned acceleration indexes. The backup is
// opened read-only. Each index present must still match our exact trusted definition.
const optionalIndexes = new Set([
  'runs_conversation_recent',
  'runs_source_owner',
  'audits_run_type',
  'runs_context_roots',
  'messages_assistant_turns',
  'requests_work_root',
  'runs_work_root',
  'actions_work_run',
  'artifacts_work_run',
  'messages_work_run',
  'audits_mcp_attempt',
  'artifacts_conversation_filename',
]);

function supportedLayout(db, expected) {
  const actual = layout(db);
  const names = new Set(actual.map(row => row.name));
  const required = layout(expected).filter(
    row => row.type !== 'index' || !optionalIndexes.has(row.name) || names.has(row.name),
  );
  return JSON.stringify(actual) === JSON.stringify(required);
}

// validateWorkMetadata has already verified each dedicated run's consent and source digest.
function verifiedReturnMessage(db, message) {
  if (message.role !== 'user' || message.conversation_id !== 'iris') {
    return false;
  }
  const owners = db.prepare(
    'SELECT count(*) AS n FROM runs WHERE conversation_id=? AND source_message=? AND parent_run IS NULL',
  );
  return owners.get(message.conversation_id, message.id).n === 1;
}

export function inspectDatabase(path) {
  regular(path);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (existsSync(path + suffix)) regular(path + suffix);
  }
  if (lstatSync(path).size > limit) {
    fail('BACKUP_LIMIT', '此版本恢复上限64MB');
  }

  const db = new DatabaseSync(path, {readOnly: true});
  const expected = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    expected.exec(schemaFor(version));
    if (!supportedLayout(db, expected)) {
      fail('RESTORE_SCHEMA', '备份不是此版本支持的 Iris 数据结构；没有执行其中的扩展');
    }

    validateWorkMetadata(db);
    validateReplyDocumentMetadata(db);
    validateComposition(db);
    validateTopics(db);
    validateExportReceipts(db);
    validateHandoffMetadata(db);

    if (
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').all().length
    ) {
      fail('RESTORE_INTEGRITY', '备份的数据完整性未通过');
    }

    for (const q of db.prepare('SELECT * FROM requests').iterate()) {
      for (const name of ['input_bound', 'output_bound', 'upper_cost', 'input_tokens', 'output_tokens', 'cost']) {
        if (q[name] !== null && (!Number.isSafeInteger(q[name]) || q[name] < 0)) {
          fail('RESTORE_LEDGER', '备份用量记录无效');
        }
      }
      if (!['reserved', 'claimed', 'settled', 'unknown', 'not_sent'].includes(q.state)) {
        fail('RESTORE_LEDGER', '备份请求状态无效');
      }
    }

    const voiceClaims = new Map();
    for (const a of db
      .prepare("SELECT * FROM audits WHERE type IN('DictationClaimed','DictationCompleted','DictationUncertain')")
      .iterate()) {
      let d;
      try {
        d = JSON.parse(a.detail);
      } catch {
        fail('RESTORE_LEDGER', '听写账本格式损坏');
      }
      if (
        !d ||
        !isUuid(d.requestId) ||
        !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d.period) ||
        !Number.isSafeInteger(d.upperCost) ||
        d.upperCost < 1 ||
        d.upperCost > 50000000
      ) {
        fail('RESTORE_LEDGER', '听写账本数值无效');
      }
      if (a.type === 'DictationClaimed') {
        if (voiceClaims.has(d.requestId)) {
          fail('RESTORE_LEDGER', '听写请求不能重复计入');
        }
        voiceClaims.set(d.requestId, d);
      }
    }

    for (const a of db
      .prepare("SELECT * FROM audits WHERE type IN('DictationCompleted','DictationUncertain')")
      .iterate()) {
      const d = JSON.parse(a.detail);
      const claim = voiceClaims.get(d.requestId);
      if (!claim || claim.period !== d.period || claim.upperCost !== d.upperCost) {
        fail('RESTORE_LEDGER', '听写结果缺少一致的请求认领');
      }
    }

    const completedVoice = new Set();
    for (const a of db
      .prepare("SELECT detail FROM audits WHERE type IN('DictationCompleted','DictationUncertain')")
      .iterate()) {
      const d = JSON.parse(a.detail);
      if (completedVoice.has(d.requestId)) {
        fail('RESTORE_LEDGER', '听写结果重复');
      }
      completedVoice.add(d.requestId);
    }

    for (const m of db.prepare('SELECT * FROM messages').iterate()) {
      if (m.body.length > 1000000 || !['user', 'assistant', 'system'].includes(m.role)) {
        fail('RESTORE_CONTENT', '备份消息格式不符');
      }
      for (const key of ['memory_refs', 'price_refs']) {
        let refs;
        try {
          refs = JSON.parse(m[key]);
        } catch {
          fail('RESTORE_CONTENT', '备份来源记录损坏');
        }
        if (
          !Array.isArray(refs) ||
          refs.length > 10000 ||
          refs.some(
            x =>
              typeof x !== 'string' &&
              (!x ||
                typeof x !== 'object' ||
                typeof x.id !== 'string' ||
                (x.revision !== undefined && !Number.isSafeInteger(x.revision))),
          )
        ) {
          fail('RESTORE_CONTENT', '备份来源记录格式不符');
        }
      }

      if (m.attachment) {
        let a;
        try {
          a = JSON.parse(m.attachment);
        } catch {
          fail('RESTORE_CONTENT', '备份附件记录损坏');
        }
        const str = (...keys) => keys.every(k => typeof a?.[k] === 'string');
        let valid = false;
        if (a && !a.type) {
          valid = str('filename', 'text') && a.text.length <= 128000;
        } else if (a?.type === 'artifact') {
          valid = str('artifactId', 'filename') && Number.isSafeInteger(a.bytes) && a.bytes >= 0;
        } else if (a?.type === 'role_created') {
          valid = str('roleId', 'name', 'purpose');
        } else if (a?.type === 'delegated_task') {
          valid = str('from', 'parentRun');
        } else if (a?.type === 'role_return_finish') {
          valid = verifiedReturnMessage(db, m);
        } else if (a?.type === 'work_revision') {
          valid = str('fromRun') && Number.isSafeInteger(a.revision) && a.revision >= 2;
        } else if (a?.type === 'delegation') {
          valid = str('roleId', 'roleName', 'runId', 'task');
        } else if (a?.type === 'memory') {
          valid = str('memoryId', 'body', 'sourceId', 'source');
        } else if (a?.type === 'role_result') {
          valid =
            str('roleId', 'roleName', 'body') &&
            typeof a.complete === 'boolean' &&
            Array.isArray(a.artifacts) &&
            a.artifacts.length <= 40 &&
            a.artifacts.every(x => x && typeof x.id === 'string' && typeof x.filename === 'string');
        } else if (a?.type === 'mcp_result') {
          valid =
            str('endpoint', 'tool', 'text') &&
            Buffer.byteLength(a.text) <= 16000 &&
            typeof a.isError === 'boolean' &&
            a.untrusted === true;
        } else if (a?.type === 'price_receipt') {
          valid =
            a.record &&
            typeof a.record.item === 'string' &&
            /^[A-Z]{3}$/.test(a.record.currency) &&
            Number.isSafeInteger(a.record.amount_minor) &&
            a.record.amount_minor >= 0 &&
            typeof a.record.field_sources === 'string';
        }
        if (!valid || Buffer.byteLength(JSON.stringify(a)) > 250000) {
          fail('RESTORE_CONTENT', '备份附件记录格式不符');
        }
      }
    }

    if (db.prepare("SELECT count(*) n FROM conversations WHERE kind='role' AND id NOT LIKE 'room:%'").get().n > 12) {
      fail('RESTORE_CONTENT', '备份角色数超出此版本容量');
    }

    const savedRooms = db.prepare("SELECT value FROM meta WHERE key='rooms'").get();
    if (savedRooms) {
      let rooms;
      try {
        rooms = JSON.parse(savedRooms.value);
      } catch {
        fail('RESTORE_ROOMS', '房间记录损坏');
      }
      if (!Array.isArray(rooms) || rooms.length > 20) {
        fail('RESTORE_ROOMS', '房间数量格式不符');
      }
      for (const r of rooms) {
        if (
          !r ||
          typeof r.id !== 'string' ||
          typeof r.name !== 'string' ||
          r.name.length > 50 ||
          typeof r.topic !== 'string' ||
          r.topic.length > 2000 ||
          typeof r.localOnly !== 'boolean' ||
          typeof r.inviteIris !== 'boolean' ||
          !Number.isSafeInteger(r.rounds) ||
          r.rounds < 1 ||
          r.rounds > 3 ||
          !Array.isArray(r.participants) ||
          !r.participants.length ||
          r.participants.length > 3 ||
          r.participants.length * r.rounds > 6 ||
          !Number.isSafeInteger(r.cursor) ||
          r.cursor < 0 ||
          r.cursor > 6 ||
          !['ready', 'running', 'pausing', 'paused', 'interrupted', 'failed', 'stopped', 'completed'].includes(
            r.state,
          ) ||
          !Array.isArray(r.transcript) ||
          r.transcript.length > 6
        ) {
          fail('RESTORE_ROOMS', '房间格式不符');
        }
        for (const p of r.participants) {
          if (
            !p ||
            typeof p.id !== 'string' ||
            typeof p.name !== 'string' ||
            typeof p.purpose !== 'string' ||
            p.purpose.length > 4000 ||
            !Number.isSafeInteger(p.avatar) ||
            p.avatar < 0 ||
            p.avatar > 6 ||
            !['api_role', 'future_local', 'iris'].includes(p.kind) ||
            (p.id === 'iris' && !r.inviteIris)
          ) {
            fail('RESTORE_ROOMS', '房间参与者不符');
          }
        }
        if (
          new Set(r.participants.map(p => p.id)).size !== r.participants.length ||
          r.participants.some(p => p.id === 'iris') !== r.inviteIris ||
          r.cursor > r.participants.length * r.rounds ||
          r.transcript.length > r.cursor
        ) {
          fail('RESTORE_ROOMS', '房间轮次或身份不符');
        }
        for (const t of r.transcript) {
          if (
            !t ||
            typeof t.actor !== 'string' ||
            typeof t.body !== 'string' ||
            Buffer.byteLength(t.body) > 8000 ||
            typeof t.complete !== 'boolean' ||
            !r.participants.some(p => p.id === t.participantId)
          ) {
            fail('RESTORE_ROOMS', '房间发言记录不符');
          }
        }
      }
    }

    for (const a of db.prepare('SELECT body,sha256 FROM artifacts').iterate()) {
      if (hash(a.body) !== a.sha256) {
        fail('RESTORE_ARTIFACT', '附件校验未通过');
      }
    }

    if (
      !db.prepare("SELECT id FROM conversations WHERE id='iris' AND kind='main'").get() ||
      !db.prepare("SELECT id FROM conversations WHERE id='prices' AND kind='price'").get()
    ) {
      fail('RESTORE_INTEGRITY', '必要会话缺失');
    }

    return {
      schemaVersion: version,
      messages: db.prepare('SELECT count(*) n FROM messages').get().n,
      roles: db.prepare("SELECT count(*) n FROM conversations WHERE kind='role' AND id NOT LIKE 'room:%'").get().n,
      artifacts: db.prepare('SELECT count(*) n FROM artifacts').get().n,
      sha256: hash(readFileSync(path)),
    };
  } finally {
    db.close();
    expected.close();
  }
}

// An encrypted database may move to a different Mac. Its recorded local endpoints are not a network grant.
function clearLocalBindings(db) {
  db.prepare("DELETE FROM meta WHERE key='local_model_bindings'").run();
}

export class Recovery {
  constructor(root, {checkpoint = () => {}} = {}) {
    this.root = directory(root);
    this.checkpoint = checkpoint;
    this.pointer = join(this.root, 'current-store.json');
  }

  selected() {
    if (!existsSync(this.pointer)) return 'state';
    regular(this.pointer);
    let r;
    try {
      r = JSON.parse(readFileSync(this.pointer));
    } catch {
      fail('RECOVERY_POINTER', '恢复选择记录需要核验；没有回退到空库');
    }
    if (r.format !== 1 || typeof r.current !== 'string' || !r.current.startsWith('restores/') || !isUuid(r.current.slice('restores/'.length))) {
      fail('RECOVERY_POINTER', '恢复选择记录需要核验');
    }
    directory(join(this.root, r.current));
    if (!existsSync(join(this.root, r.current, '.iris-store'))) {
      fail('RECOVERY_POINTER', '恢复数据标记缺失');
    }
    return r.current;
  }

  storePath() {
    return join(this.root, this.selected());
  }

  export(store, target, pass) {
    password(pass);
    const staging = directory(join(this.root, 'backup-staging', id()));
    const path = join(staging, 'iris.sqlite');
    let result;
    let error;
    let cleanupError;
    try {
      store.db.exec("VACUUM INTO '" + path.replaceAll("'", "''") + "'");
      regular(path);
      const copy = new DatabaseSync(path);
      try {
        copy.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON');
        clearLocalBindings(copy);
      } finally {
        copy.close();
      }
      const fd = openSync(path, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const summary = inspectDatabase(path);
      this.checkpoint('snapshot_verified');
      const bytes = readFileSync(path);
      try {
        const encrypted = encryptBackup(bytes, pass);
        durableFile(target, encrypted, {checkpoint: this.checkpoint});
        result = {saved: true, summary, containsCredentials: false};
      } finally {
        bytes.fill(0);
      }
    } catch (cause) {
      error = cause;
    }

    try {
      this.checkpoint('backup_staging_cleanup');
      rmSync(staging, {recursive: true, force: true});
    } catch (cause) {
      cleanupError = cause;
    }

    if (cleanupError) {
      const warning =
        '本次临时明文快照未完成清理，仍可能保留在：' + staging + '。请保留此提示并核对清理；不要将此目录当作加密备份。';
      if (error) {
        // Preserve the operation's identity; cleanup failure must not replace its cause.
        error.cleanupPending = true;
        error.cleanupPath = staging;
        error.message += '；' + warning;
      } else {
        result = {...result, cleanupPending: true, cleanupPath: staging, cleanupMessage: warning};
      }
    }
    if (error) throw error;
    return result;
  }

  prepare(source, pass) {
    regular(source);
    if (lstatSync(source).size > limit + 100) {
      fail('BACKUP_LIMIT', '备份过大');
    }
    const bytes = decryptBackup(readFileSync(source), pass);
    const restoreId = id();
    const folder = directory(join(this.root, 'restores', restoreId));
    const path = join(folder, 'iris.sqlite');
    try {
      durableFile(path, bytes);
      const summary = inspectDatabase(path);
      durableFile(join(folder, '.iris-store'), JSON.stringify({format: 'iris-next-store', schema: summary.schemaVersion}));
      durableFile(join(folder, 'ready.json'), JSON.stringify({format: 1, summary}));
      this.checkpoint('candidate_verified');
      return {restoreId, summary};
    } finally {
      bytes.fill(0);
    }
  }

  activate(restoreId, {chargeHold = monthlyBudgetMicroCNY, period = new Date().toISOString().slice(0, 7)} = {}) {
    if (!isUuid(restoreId) || !Number.isSafeInteger(chargeHold) || chargeHold < 0 || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(period)) {
      fail('RESTORE_INVALID', '恢复确认无效');
    }
    const current = 'restores/' + restoreId;
    if (existsSync(this.pointer) && this.selected() === current) {
      return {activated: true, repeated: true};
    }

    const folder = directory(join(this.root, 'restores', restoreId));
    const ready = join(folder, 'ready.json');
    regular(ready);
    const r = JSON.parse(readFileSync(ready));
    const path = join(folder, 'iris.sqlite');
    const summary = inspectDatabase(path);
    if (r.format !== 1 || summary.sha256 !== r.summary.sha256) {
      fail('RESTORE_CHANGED', '待恢复内容已改变，请重新导入');
    }

    const previous = this.selected();
    const db = new DatabaseSync(path);
    try {
      db.exec('BEGIN IMMEDIATE');
      clearLocalBindings(db);
      db.prepare("DELETE FROM meta WHERE key GLOB 'context_handoff_pending:*'").run();
      db.prepare("INSERT INTO meta VALUES('recovery_charge_hold',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(
        JSON.stringify({period, amount: chargeHold, reason: '恢复前用量保守保留，避免旧备份降低费用边界'}),
      );
      db.exec('COMMIT');
    } finally {
      db.close();
    }

    this.checkpoint('before_pointer');
    try {
      durableFile(
        this.pointer,
        JSON.stringify({format: 1, current, previous, activatedAt: new Date().toISOString()}),
        {replace: existsSync(this.pointer), checkpoint: this.checkpoint},
      );
    } catch (e) {
      if (existsSync(this.pointer) && this.selected() === current) {
        return {activated: true, previousRetained: previous, requiresRestart: true, durabilityUncertain: true};
      }
      throw e;
    }
    this.checkpoint('after_pointer');
    return {activated: true, previousRetained: previous, requiresRestart: true};
  }
}
