import {isAbsolute} from 'node:path';
import {durableFile} from './secure-io.mjs';
import {object, text, time, fail} from './util.mjs';
import {exportLabel, exportReview, priorExport, receiptKey} from './export-receipts.mjs';

const activeSheets = new WeakSet();
const unconfirmed = () => fail('EXPORT_UNCONFIRMED', '这次写入未确认，请先核验所选位置的文件');
const changed = () => fail('EXPORT_CHANGED', '原件或其来源已变化，请重新打开预览再操作');

export async function handleArtifactCopy(kind, payload, {
  currentRuntime, available, saveDialog, openDialog, verify, canVerify = true, write = durableFile
}) {
  const saving = kind === 'artifact.save';
  if (!saving && kind !== 'artifact.verifyCopy') fail('METHOD_DENIED', '此能力未开放');
  if (!saving && !canVerify) fail('COPY_READER_UNAVAILABLE', '当前客户端无法核验外部文件');
  object(payload, ['artifactId','conversationId','reviewKey', ...(saving ? ['operationId'] : [])]);
  const runtime = currentRuntime();
  if (!runtime || runtime.closed || !available()) changed();
  const id = text(payload.artifactId, 100), owner = text(payload.conversationId, 100);
  const review = () => {
    if (currentRuntime() !== runtime || runtime.closed || !available()) changed();
    const a = runtime.artifact(id, owner);
    if (payload.reviewKey !== exportReview(a)) changed();
    return a;
  };
  const original = review();
  const store = runtime.store;
  const key = saving ? receiptKey(id, payload.operationId) : null;
  if (key) {
    const prior = priorExport(store, original, key);
    if (prior?.state === 'saved') return {saved:true, repeated:true, filename:prior.filename, at:prior.at};
    if (prior) unconfirmed();
  }
  if (activeSheets.has(runtime)) fail('COPY_BUSY', '请先完成已打开的文件选择');
  activeSheets.add(runtime);
  try {
    if (!saving) {
      let selection;
      try {
        selection = await openDialog({title:'选择要与 Iris 原件核验的本机文件', message:'仅读取这次选择的文件。Iris 不保存目录。',
          properties:['openFile','noResolveAliases','dontAddToRecent']});
      } catch { fail('COPY_PICKER', '文件选择框未能打开'); }
      if (selection.canceled) return {cancelled:true};
      const a = review(), path = selection.filePaths?.[0];
      if (typeof path !== 'string' || !isAbsolute(path) || selection.filePaths.length !== 1) fail('COPY_SELECTION','请选择一个本机文件');
      const outcome = await verify(path, Buffer.byteLength(a.body), a.sha256);
      review();
      return {state:outcome, filename:exportLabel(path), checkedAt:time()};
    }
    let selection;
    try {
      selection = await saveDialog({title:'另存 Iris 原件', defaultPath:original.filename, message:'导出回执保留文件名和时间，目录只用于这次保存。',
        properties:['dontAddToRecent'], filters:[{name:'文本文件', extensions:[original.filename.toLowerCase().endsWith('.md') ? 'md' : 'txt']}]});
    } catch { fail('COPY_PICKER', '保存选择框未能打开'); }
    if (selection.canceled) return {cancelled:true};
    const a = review(), path = selection.filePath;
    if (typeof path !== 'string' || !isAbsolute(path)) fail('COPY_SELECTION', '请选择一个新文件位置');
    const receipt = {artifactId:id, sha256:a.sha256, operationId:payload.operationId,
      filename:exportLabel(path), at:time(), state:'unconfirmed'};
    // A crash on either side of the filesystem commit leaves no authority to replay it.
    store.run('INSERT INTO meta(key,value) VALUES(?,?)', key, JSON.stringify(receipt));
    try {
      write(path, Buffer.from(a.body, 'utf8'));
    } catch (e) {
      if (['TARGET_EXISTS','EEXIST','UNSAFE_PATH'].includes(e.code)) {
        store.run('DELETE FROM meta WHERE key=?', key);
        if (e.code === 'UNSAFE_PATH') fail('COPY_DESTINATION', '请选择普通本机目录中的新文件名');
        fail('TARGET_EXISTS', '这个位置已有文件，请另选新文件名');
      }
      unconfirmed();
    }
    try {
      receipt.at = time();
      receipt.state = 'saved';
      const result = store.run('UPDATE meta SET value=? WHERE key=?', JSON.stringify(receipt), key);
      if (result.changes !== 1) unconfirmed();
    } catch { unconfirmed(); }
    return {saved:true, filename:receipt.filename, at:receipt.at};
  } finally { activeSheets.delete(runtime); }
}
