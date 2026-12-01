import {hash, fail, text, time} from './util.mjs';

const MAX_MESSAGES = 128;
const MAX_REFS = 128;
const READ_BYTES = 24000;
const keyFor = artifactId => 'artifact_provenance:' + text(artifactId, 100);
const decode = (value, fallback) => {
  if (value == null) return fallback;
  try { return typeof value === 'string' ? JSON.parse(value) : value; }
  catch { fail('ARTIFACT_PROVENANCE_INVALID', '产物的来源记录无法解析'); }
};
const sourceHash = row => hash({body: row.body, attachment: decode(row.attachment, null)});
const unique = values => {
  const result = [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
  if (result.length > MAX_REFS) fail('ARTIFACT_PROVENANCE_LIMIT', '产物依赖超过本次可核验上限');
  return result;
};
const array = value => {
  if (!Array.isArray(value) || value.length > MAX_REFS) fail('ARTIFACT_PROVENANCE_INVALID', '产物依赖格式或数量不符');
  return value;
};
function captureSource(store, sourceId, expectedHash) {
  const row = store.get('SELECT body,attachment FROM messages WHERE id=?', text(sourceId, 100));
  return {id: sourceId, hash: expectedHash ?? (row ? sourceHash(row) : null)};
}
function captureMemory(store, ref) {
  const value = typeof ref === 'string' ? {id: ref} : ref;
  if (!value || typeof value.id !== 'string') fail('ARTIFACT_PROVENANCE_INVALID', '记忆依赖格式不符');
  const row = store.get('SELECT * FROM memories WHERE id=?', text(value.id, 100));
  return {id: value.id, revision: Number.isSafeInteger(value.revision) && value.revision > 0 ? value.revision : null,
    sourceId: row?.source_id ?? null, sourceHash: row?.source_hash ?? null,
    bodyHash: row ? hash(row.body) : null};
}
function capturePrice(store, ref) {
  const value = typeof ref === 'string' ? {id: ref} : ref;
  if (!value || typeof value.id !== 'string') fail('ARTIFACT_PROVENANCE_INVALID', '价格依赖格式不符');
  const row = store.get('SELECT * FROM prices WHERE id=?', text(value.id, 100));
  const sourceIds = row ? [row.source_id, ...Object.values(decode(row.field_sources, {})).map(x => x?.sourceId).filter(x => typeof x === 'string')] : [];
  return {id: value.id, revision: Number.isSafeInteger(value.revision) && value.revision > 0 ? value.revision : null,
    recordHash: row ? hash(row) : null, sourceRefs: unique([...new Set(sourceIds)].map(sourceId => captureSource(store, sourceId)))};
}

/** App-owned provenance only. No model call, filesystem read, or artifact body mutation. */
export function runDependencies(store, runId) {
  const run = store.get('SELECT * FROM runs WHERE id=?', text(runId, 100));
  if (!run) fail('ARTIFACT_RUN_MISSING', '产物所属任务不存在');
  const source = store.get('SELECT * FROM messages WHERE id=? AND conversation_id=?', run.source_message, run.conversation_id);
  if (!source) fail('ARTIFACT_SOURCE_MISSING', '任务来源不存在');
  const messages = store.all('SELECT * FROM messages WHERE run_id=? ORDER BY rowid LIMIT ?', run.id, MAX_MESSAGES + 1);
  if (messages.length > MAX_MESSAGES) fail('ARTIFACT_PROVENANCE_LIMIT', '任务消息超过本次可核验上限');
  const inheritedRow=store.get('SELECT value FROM meta WHERE key=?','run_inputs:'+run.id),inherited=inheritedRow?decode(inheritedRow.value,{}):{};const sourceRefs = [captureSource(store, source.id),...array(inherited.sourceRefs??[])], memoryRefs = [...array(inherited.memoryRefs??[])], priceRefs = [...array(inherited.priceRefs??[])];
  for (const message of [source, ...messages]) {
    memoryRefs.push(...array(decode(message.memory_refs, [])));
    priceRefs.push(...array(decode(message.price_refs, [])));
    const attachment = decode(message.attachment, null);
    if (attachment?.type === 'role_result') {
      // Only app-attached child-result dependencies propagate; we do not follow arbitrary transcripts.
      const deps = attachment.dependencies ?? attachment;
      memoryRefs.push(...array(deps.memoryRefs ?? []));
      priceRefs.push(...array(deps.priceRefs ?? []));
      for (const ref of array(deps.sourceRefs ?? [])) {
        if (!ref || typeof ref.id !== 'string' || typeof ref.hash !== 'string') fail('ARTIFACT_PROVENANCE_INVALID', '角色结果来源格式不符');
        sourceRefs.push(captureSource(store, ref.id, ref.hash));
      }
    }
  }
  return {sourceRefs: unique(sourceRefs), memoryRefs: unique(unique(memoryRefs).map(ref => captureMemory(store, ref))), priceRefs: unique(unique(priceRefs).map(ref => capturePrice(store, ref)))};
}

export function recordArtifactProvenance(store, artifactId, run, {memoryRefs = [], priceRefs = []} = {}) {
  const artifact = store.get('SELECT * FROM artifacts WHERE id=?', text(artifactId, 100));
  if (!artifact || !run || artifact.run_id !== run.id || artifact.conversation_id !== run.conversation_id) fail('ARTIFACT_SCOPE', '产物与任务归属不一致');
  if (hash(artifact.body) !== artifact.sha256) fail('ARTIFACT_CHANGED', '产物内容不可核验');
  const prior = store.get('SELECT value FROM meta WHERE key=?', keyFor(artifactId));
  if (prior) {
    const saved = decode(prior.value, null);
    if (saved?.format !== 1 || saved.artifactId !== artifactId || saved.artifactHash !== artifact.sha256 || saved.runId !== run.id) fail('ARTIFACT_PROVENANCE_INVALID', '已有产物来源记录不可核验');
    return saved; // Provenance is immutable too: repeated calls cannot silently retag an old version.
  }
  const deps = runDependencies(store, run.id);
  deps.memoryRefs = unique([...deps.memoryRefs, ...array(memoryRefs).map(ref => captureMemory(store, ref))]);
  deps.priceRefs = unique([...deps.priceRefs, ...array(priceRefs).map(ref => capturePrice(store, ref))]);
  const record = {format: 1, artifactId, artifactHash: artifact.sha256, runId: run.id, conversationId: run.conversation_id,
    sourceId: run.source_message, sourceHash: deps.sourceRefs[0].hash, createdAt: time(), ...deps};
  store.run('INSERT INTO meta(key,value) VALUES(?,?)', keyFor(artifactId), JSON.stringify(record));
  store.bump();
  return record;
}

export function artifactStatus(store, artifactRow, {ignoreSuperseded=false} = {}) {
  const empty = {sourceRefs: [], memoryRefs: [], priceRefs: []};
  const status = (current, reason, dependencies = empty, tracked = true) => ({current, reason, dependencies, tracked});
  if (!artifactRow || typeof artifactRow.id !== 'string') return status(false, '产物不存在', empty, false);
  if (typeof artifactRow.body !== 'string' || hash(artifactRow.body) !== artifactRow.sha256) return status(false, '产物内容校验失败');
  let record;
  try { const row = store.get('SELECT value FROM meta WHERE key=?', keyFor(artifactRow.id)); record = row ? decode(row.value, null) : null; }
  catch { return status(false, '来源记录损坏'); }
  if (!record) return status(false, '来源版本未记录', empty, false);
  if (record.format !== 1 || record.artifactId !== artifactRow.id || record.artifactHash !== artifactRow.sha256 || record.runId !== artifactRow.run_id || record.conversationId !== artifactRow.conversation_id)
    return status(false, '来源记录与产物不一致');
  let dependencies;
  try { dependencies = {sourceRefs: array(record.sourceRefs), memoryRefs: array(record.memoryRefs), priceRefs: array(record.priceRefs)}; }
  catch { return status(false, '来源记录损坏'); }
  if (!dependencies.sourceRefs.length || dependencies.sourceRefs[0]?.id !== record.sourceId || dependencies.sourceRefs[0]?.hash !== record.sourceHash) return status(false, '任务来源版本未记录', dependencies);
  const validSource = ref => {
    if (!ref || typeof ref.id !== 'string' || typeof ref.hash !== 'string') return false;
    if (ref.kind==='context_quote' && store.get('SELECT 1 FROM suppressed WHERE source_id=?',ref.id)) return false;
    const row = store.get('SELECT body,attachment FROM messages WHERE id=?', ref.id);
    try { return !!row && sourceHash(row) === ref.hash; } catch { return false; }
  };
  for (const ref of dependencies.sourceRefs) if (!validSource(ref)) return status(false, '任务或角色来源已改变', dependencies);
  for (const ref of dependencies.memoryRefs) {
    const row = ref && typeof ref.id === 'string' ? store.get('SELECT * FROM memories WHERE id=?', ref.id) : null;
    if (!row || row.state !== 'active') return status(false, '使用的记忆已撤回或不可用', dependencies);
    if (!Number.isSafeInteger(ref.revision) || ref.revision < 1) return status(false, '记忆依赖版本未记录', dependencies);
    if (row.revision !== ref.revision || row.source_id !== ref.sourceId || row.source_hash !== ref.sourceHash || hash(row.body) !== ref.bodyHash)
      return status(false, '使用的记忆版本已改变', dependencies);
    const source = store.get('SELECT body,conversation_id FROM messages WHERE id=?', row.source_id);
    // A transcript may be suppressed because a sibling fact changed. The individual fact's own revision/hash remains authoritative.
    if (!source || source.conversation_id!==row.owner || hash(source.body) !== row.source_hash) return status(false, '记忆原话已改变或缺失', dependencies);
  }
  for (const ref of dependencies.priceRefs) {
    const row = ref && typeof ref.id === 'string' ? store.get('SELECT * FROM prices WHERE id=?', ref.id) : null;
    if (!row || row.state !== 'active') return status(false, '使用的价格已撤回或不可用', dependencies);
    if (!Number.isSafeInteger(ref.revision) || ref.revision < 1) return status(false, '价格依赖版本未记录', dependencies);
    if (row.revision !== ref.revision || hash(row) !== ref.recordHash) return status(false, '使用的价格版本已改变', dependencies);
    if (!Array.isArray(ref.sourceRefs) || !ref.sourceRefs.length || ref.sourceRefs.some(source => !validSource(source))) return status(false, '价格原话已改变或缺失', dependencies);
  }
  const owningRun=store.get('SELECT id,parent_run FROM runs WHERE id=?',artifactRow.run_id);if(!ignoreSuperseded&&owningRun&&store.get('SELECT key FROM meta WHERE key=?','work_superseded:'+(owningRun.parent_run??owningRun.id)))return status(false,'任务已修订，这份是历史版本',dependencies);
  return status(true, '', dependencies);
}

export function readWorkArtifact(store, artifactId, cid) {
  text(cid, 100);
  const artifact = store.get('SELECT * FROM artifacts WHERE id=? AND conversation_id=?', text(artifactId, 100), cid);
  if (!artifact) fail('ARTIFACT_SCOPE', '当前会话不能读取这份产物');
  if (hash(artifact.body) !== artifact.sha256) fail('ARTIFACT_CHANGED', '产物内容不可核验');
  if (Buffer.byteLength(artifact.body, 'utf8') > READ_BYTES) fail('ARTIFACT_READ_LIMIT', '产物超过24KB读取上限，请明确选择较小的文本版本');
  return {...artifact, ...artifactStatus(store, artifact), immutable: true, bodyBytes: Buffer.byteLength(artifact.body, 'utf8')};
}

export function inheritRunDependencies(store,runId,deps){const key='run_inputs:'+text(runId,100),row=store.get('SELECT value FROM meta WHERE key=?',key),old=row?decode(row.value,{}):{};const combined={sourceRefs:unique([...array(old.sourceRefs??[]),...array(deps.sourceRefs??[])]),memoryRefs:unique([...array(old.memoryRefs??[]),...array(deps.memoryRefs??[])]),priceRefs:unique([...array(old.priceRefs??[]),...array(deps.priceRefs??[])])};store.run('INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(combined));store.bump();}
