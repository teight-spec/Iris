import {basename} from 'node:path';
import {hash, fail, object} from './util.mjs';

const namespace = 'export-receipt:';
const pageSize = 5;
const operationPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const prefix = artifactId => namespace + hash(artifactId) + ':';

export function exportLabel(path) {
  const name = basename(path);
  return name && name !== '.' && name !== '..' && name.length <= 255 && !/[\\/\p{Cc}\p{Cf}]/u.test(name) ? name : '所选文件';
}

export function exportReview(artifact) {
  return hash([artifact.id, artifact.conversation_id, artifact.sha256, artifact.filename,
    artifact.current, artifact.tracked, artifact.reason, artifact.dependencies]);
}

export function receiptKey(artifactId, operationId) {
  if (typeof operationId !== 'string' || !operationPattern.test(operationId)) fail('EXPORT_OPERATION', '请从已打开的原件重新选择另存');
  return prefix(artifactId) + operationId;
}

function checked(row, artifact) {
  const invalid = () => fail('EXPORT_HISTORY', '导出回执需要核对');
  try {
    const v = JSON.parse(row.value);
    object(v, ['artifactId','sha256','operationId','filename','at','state']);
    if (!artifact || v.artifactId !== artifact.id || v.sha256 !== artifact.sha256 ||
        typeof v.operationId !== 'string' || row.key !== receiptKey(artifact.id, v.operationId) ||
        typeof v.filename !== 'string' || exportLabel(v.filename) !== v.filename ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v.at) ||
        new Date(v.at).toISOString() !== v.at ||
        !['saved','unconfirmed'].includes(v.state)) invalid();
    return {filename:v.filename, at:v.at, state:v.state};
  } catch { return invalid(); }
}

export function exportHistory(store, artifact, before = null) {
  if (before !== null && (!Number.isSafeInteger(before) || before < 1)) fail('EXPORT_CURSOR', '导出回执的分页位置无效');
  const start = prefix(artifact.id);
  const rows = store.all('SELECT rowid AS seq,key,value FROM meta WHERE key>=? AND key<? AND rowid<? ORDER BY rowid DESC LIMIT ?',
    start, start + 'g', before ?? Number.MAX_SAFE_INTEGER, pageSize + 1);
  return {items: rows.slice(0, pageSize).map(row => checked(row, artifact)), next:rows.length > pageSize ? rows[pageSize - 1].seq : null};
}

export function priorExport(store, artifact, key) {
  const row = store.get('SELECT key,value FROM meta WHERE key=?', key);
  return row ? checked(row, artifact) : null;
}

export function validateExportReceipts(db) {
  const lookup = db.prepare('SELECT id,sha256 FROM artifacts WHERE id=?');
  for (const row of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'export-receipt:*'").iterate()) {
    let artifact;
    try { artifact = lookup.get(JSON.parse(row.value).artifactId); } catch { /* checked rejects invalid rows */ }
    checked(row, artifact);
  }
}
