import {DatabaseSync} from 'node:sqlite';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {join, resolve} from 'node:path';
import {initializeTopicSchema, schemaVersion} from './topic-schema.mjs';
import {meterUsage} from './meter.mjs';
import {draftSummaries, readDraft} from './composition.mjs';
import {presentMessages, withDecisionNotices} from './conversation-records.mjs';
import {fail, hash, id, json, parse, time} from './util.mjs';

export class Store {
  constructor(directory) {
    this.directory = resolve(directory);
    mkdirSync(this.directory, {recursive: true, mode: 0o700});
    if (lstatSync(this.directory).isSymbolicLink()) {
      fail('DATA_PATH_INVALID', '数据目录不可用');
    }

    const database = join(this.directory, 'iris.sqlite');
    const marker = join(this.directory, '.iris-store');
    if (existsSync(marker) && !existsSync(database)) {
      fail('DATABASE_MISSING', '已有数据的数据库缺失，未创建空库替代');
    }

    this.lock = join(this.directory, 'writer.lock');
    try {
      this.lockFd = openSync(this.lock, 'wx', 0o600);
      writeFileSync(this.lockFd, json({pid: process.pid}));
    } catch {
      if (existsSync(this.lock)) {
        let owner;
        try {
          owner = parse(readFileSync(this.lock));
        } catch {
          fail('DATA_LOCKED', '数据写锁待核实，未接管');
        }
        try {
          process.kill(owner.pid, 0);
          fail('DATA_LOCKED', '另一个 Iris 正在使用此目录');
        } catch (e) {
          if (e.code !== 'ESRCH') throw e;
        }
        unlinkSync(this.lock);
        this.lockFd = openSync(this.lock, 'wx', 0o600);
        writeFileSync(this.lockFd, json({pid: process.pid}));
      } else {
        fail('DATA_LOCKED', '无法建立数据写锁');
      }
    }

    try {
      const path = join(this.directory, 'iris.sqlite');
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        if (existsSync(path + suffix) && (!lstatSync(path + suffix).isFile() || lstatSync(path + suffix).isSymbolicLink())) {
          fail('DATA_PATH_INVALID', '数据库路径不可用');
        }
      }

      if (existsSync(path)) {
        const probe = new DatabaseSync(path, {readOnly: true});
        try {
          if (probe.prepare('PRAGMA user_version').get().user_version > schemaVersion) {
            fail('SCHEMA_TOO_NEW', '请使用兼容版本，未降级数据');
          }
          if (probe.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
            fail('DATA_INTEGRITY', '数据完整性需要核验');
          }
        } finally {
          probe.close();
        }
      }

      this.db = new DatabaseSync(path);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
      if (this.get('PRAGMA user_version').user_version > schemaVersion) {
        fail('SCHEMA_TOO_NEW', '请使用兼容版本，未降级数据');
      }

      initializeTopicSchema(this.db);
      if (!this.all('PRAGMA table_info(prices)').some(x => x.name === 'field_sources')) {
        this.db.exec("ALTER TABLE prices ADD COLUMN field_sources TEXT NOT NULL DEFAULT '{}'");
      }
      for (const [table, name, definition] of [
        ['messages', 'request_id', 'TEXT'],
        ['messages', 'actor_name', 'TEXT'],
        ['requests', 'profile_snapshot', "TEXT NOT NULL DEFAULT '{}'"],
      ]) {
        if (!this.all('PRAGMA table_info(' + table + ')').some(x => x.name === name)) {
          this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + definition);
        }
      }

      this.db.exec('PRAGMA user_version=' + schemaVersion);
      if (this.get('PRAGMA quick_check').quick_check !== 'ok') {
        fail('DATA_INTEGRITY', '本地数据需要恢复核验');
      }

      this.tx(() => {
        this.run("INSERT OR IGNORE INTO meta VALUES('revision','0')");
        const defaultConversations = [
          ['iris', 'Iris', 'main', '个人助理，负责与用户交流、协调角色和交付成果', 0],
          ['prices', '价格记录', 'price', '仅记录、查询、更正用户明确报告的价格；未知数量留空，保留来源', 4],
        ];
        for (const c of defaultConversations) {
          this.run(
            'INSERT OR IGNORE INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,?,?,?,?)',
            ...c,
            time(),
          );
          this.run('INSERT OR IGNORE INTO drafts(conversation_id,body) VALUES(?,?)', c[0], '');
        }
        this.run("UPDATE requests SET state='not_sent' WHERE state='reserved'");
        this.run("UPDATE requests SET state='unknown' WHERE state='claimed'");
        this.run(
          "UPDATE runs SET state='interrupted',reason='应用曾中断；没有自动重发，已发送请求的费用可能未知',updated_at=? WHERE state IN('queued','running','waiting_approval','waiting_child','room_running','room_paused')",
          time(),
        );
        this.run("UPDATE messages SET status='partial' WHERE status='streaming'");
        this.run("UPDATE actions SET state='remote_unknown' WHERE state='remote_claimed'");
        this.run("UPDATE actions SET state='revoked' WHERE state='pending'");
        this.run("UPDATE actions SET state='remote_not_sent' WHERE state IN('approved_remote','remote_preparing')");
      });

      if (!existsSync(marker)) {
        const fd = openSync(marker, 'wx', 0o600);
        try {
          writeFileSync(fd, json({format: 'iris-next-store', schema: schemaVersion}));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      }
    } catch (e) {
      this.close();
      throw e;
    }
  }

  get(sql, ...args) {
    return this.db.prepare(sql).get(...args);
  }

  all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }

  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }

  readMeta(key) {
    const row = this.get('SELECT value FROM meta WHERE key=?', key);
    return row ? row.value : null;
  }

  writeMeta(key, val) {
    this.run(
      'INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      key,
      typeof val === 'string' ? val : json(val),
    );
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure to preserve the original error.
      }
      throw e;
    }
  }

  bump() {
    this.run("UPDATE meta SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) WHERE key='revision'");
  }

  audit(runId, type, detail = {}) {
    this.run('INSERT INTO audits VALUES(?,?,?,?,?)', id(), runId, type, json(detail), time());
    this.bump();
  }

  command(commandId, payload, fn) {
    const signature = hash(payload);
    const old = this.get('SELECT * FROM commands WHERE id=?', commandId);
    if (old) {
      if (old.signature !== signature) {
        fail('COMMAND_ID_REUSED', '同一请求不能更换内容');
      }
      return parse(old.result);
    }
    return this.tx(() => {
      const result = fn();
      this.run('INSERT INTO commands VALUES(?,?,?)', commandId, signature, json(result));
      this.bump();
      return result;
    });
  }

  conversation(cid) {
    const c = this.get('SELECT * FROM conversations WHERE id=?', cid);
    if (!c) fail('NOT_FOUND', '会话不存在');
    return c;
  }

  message(
    cid,
    role,
    body,
    {runId = null, status = 'complete', memoryRefs = [], priceRefs = [], attachment = null, requestId = null} = {},
  ) {
    const c = this.conversation(cid);
    const mid = id();
    const actorName = role === 'assistant' && ['price', 'topic'].includes(c.kind) ? 'Iris' : c.name;
    this.run(
      'INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      mid,
      cid,
      role,
      body,
      runId,
      status,
      c.segment,
      json(memoryRefs),
      json(priceRefs),
      attachment ? json(attachment) : null,
      time(),
      requestId,
      actorName,
    );
    this.bump();
    return mid;
  }

  usage(rootId, period = time().slice(0, 7)) {
    return meterUsage(this, {rootIds: rootId ? [rootId] : null, period});
  }

  snapshot(cid = 'iris', revision) {
    const version = this.readMeta('revision');
    if (revision === version) {
      return {unchanged: true, revision: version};
    }
    const c = this.conversation(cid);
    const recentMessages = this.all(
      'SELECT m.rowid AS sequence,m.*,q.profile_snapshot FROM messages m LEFT JOIN requests q ON q.id=m.request_id AND q.run_id=m.run_id WHERE m.conversation_id=? ORDER BY m.rowid DESC LIMIT 80',
      cid,
    ).reverse();
    const recentRuns = this.all(
      'SELECT r.*,substr(m.body,1,100) AS task_title FROM runs r JOIN messages m ON m.id=r.source_message WHERE r.conversation_id=? ORDER BY r.created_at DESC,r.rowid DESC LIMIT 30',
      cid,
    );
    const pendingActions = this.all(
      "SELECT a.*,m.body AS source_body FROM actions a JOIN runs r ON r.id=a.run_id JOIN messages m ON m.id=r.source_message WHERE (a.conversation_id=? OR r.parent_run IN(SELECT id FROM runs WHERE conversation_id=?)) AND a.state='pending' ORDER BY a.created_at",
      cid,
      cid,
    ).map(a => ({...a, args: parse(a.args)}));

    return {
      revision: version,
      conversation: c,
      conversations: this.all(
        "SELECT c.*,(SELECT state FROM runs WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) activity FROM conversations c WHERE c.id NOT LIKE 'room:%' ORDER BY created_at,c.id",
      ),
      messages: presentMessages(this, recentMessages),
      hasEarlier: !!this.get(
        'SELECT id FROM messages WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1 OFFSET 80',
        cid,
      ),
      runs: withDecisionNotices(this, recentRuns),
      actions: pendingActions,
      artifacts: this.all(
        'SELECT id,conversation_id,run_id,filename,sha256,created_at FROM artifacts WHERE conversation_id=? ORDER BY created_at DESC LIMIT 40',
        cid,
      ),
      draft: readDraft(this, cid),
      draftOrigin:
        cid === 'iris'
          ? (this.get(
              "SELECT c.id,c.name FROM meta m JOIN conversations c ON c.id=json_extract(m.value,'$.conversationId') AND c.kind='topic' WHERE m.key='topic_file_draft:iris'",
            ) ?? null)
          : null,
      draftSummaries: draftSummaries(this),
      activeRuns: this.all(
        "SELECT id,conversation_id,state,parent_run FROM runs WHERE state IN('queued','running','waiting_approval','waiting_child','room_running','room_paused')",
      ),
      usage: this.usage(null),
    };
  }

  history(cid, before) {
    this.conversation(cid);
    if (!Number.isSafeInteger(before) || before < 1) {
      fail('HISTORY_CURSOR', '历史位置无效');
    }
    const rows = this.all(
      'SELECT m.rowid AS sequence,m.*,q.profile_snapshot FROM messages m LEFT JOIN requests q ON q.id=m.request_id AND q.run_id=m.run_id WHERE m.conversation_id=? AND m.rowid<? ORDER BY m.rowid DESC LIMIT 80',
      cid,
      before,
    ).reverse();
    return {
      items: presentMessages(this, rows),
      hasEarlier:
        rows.length > 0 &&
        !!this.get('SELECT id FROM messages WHERE conversation_id=? AND rowid<? LIMIT 1', cid, rows[0].sequence),
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db?.close();
    } finally {
      if (this.lockFd !== undefined) {
        closeSync(this.lockFd);
        try {
          const owner = parse(readFileSync(this.lock));
          if (owner.pid === process.pid) {
            unlinkSync(this.lock);
          }
        } catch {
          // Ignore missing or concurrently removed lock file on close.
        }
      }
    }
  }
}
