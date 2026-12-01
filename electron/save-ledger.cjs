'use strict';
const {basename} = require('node:path');

function reject(code, message) {
  throw Object.assign(new Error(message), {code});
}

exports.saveLedger = async function saveLedger({kind, payload, currentRuntime, available, choose, ops, write}) {
  const task = kind === 'ledger.save';
  const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 100;
  if ((!task && kind !== 'ledger.saveMonth') || !payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !task || !['conversationId', 'runId'].includes(key)) ||
      (task && (!validId(payload.runId) || !validId(payload.conversationId)))) {
    reject('INVALID_INPUT', '请选择当前任务或本月用量');
  }
  const runtime = currentRuntime();
  if (!runtime || runtime.closed || !available()) reject('DATA_UNAVAILABLE', '当前资料尚不可用');
  const db = runtime.store;
  const {conversationId, runId} = payload;
  if (task && !db.get('SELECT 1 FROM runs WHERE id=? AND conversation_id=?', runId, conversationId)) {
    reject('RECORD_SCOPE', '本次工作不在当前会话内');
  }
  const epoch = task ? db.conversation(conversationId).epoch : null;
  const date = new Date();
  const month = date.toISOString().slice(0, 7);
  const chosen = await choose({
    title: task ? '保存任务账本' : '保存本月账本',
    defaultPath: task ? 'Iris任务账本-' + date.toISOString().slice(0, 10) + '.md' : 'Iris月账-' + month + '.md',
    filters: [{name: 'Markdown', extensions: ['md']}],
  });
  if (chosen.canceled) return {cancelled: true};
  if (!chosen.filePath || currentRuntime() !== runtime || runtime.closed || !available() ||
      (task && db.conversation(conversationId).epoch !== epoch) ||
      (!task && new Date().toISOString().slice(0, 7) !== month)) {
    reject('LEDGER_CHANGED', '资料范围已改变，请重新核对后导出');
  }
  // Generate after the native sheet returns so a concurrent correction or withdrawal is respected.
  const ledger = task ? ops.buildRunLedger(db, {conversationId, runId}) : ops.buildPeriodLedger(db, {now: date});
  write(chosen.filePath, Buffer.from(ledger.markdown, 'utf8'));
  return {saved: true, filename: basename(chosen.filePath), requests: ledger.counts.requests, unknown: ledger.counts.unknown};
};
