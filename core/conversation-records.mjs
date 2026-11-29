import {fail, hash, parse, text} from './util.mjs';

const version = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const unpack = raw => { try { return JSON.parse(raw); } catch { return null; } };

function receiptVersion(store, row, attachment) {
  if (version(attachment.revision)) return attachment.revision;
  // Older receipts did not carry a version. Resolve it only from the matching committed action.
  if (!row.run_id) return null;
  const actions = store.all(`SELECT a.type, a.result, a.args FROM actions a JOIN runs r ON r.id=a.run_id
    WHERE r.id=? AND r.conversation_id=? AND r.source_message=? AND a.state='approved'
    AND a.type IN ('remember','correct_memory') LIMIT 16`, row.run_id, row.conversation_id, attachment.sourceId);
  for (const action of actions) {
    const result = unpack(action.result);
    if (result?.memoryId === attachment.memoryId && unpack(action.args)?.body === attachment.body) {
      return action.type === 'remember' ? 1 : version(result.revision);
    }
  }
  return null;
}

function activeMemory(store, owner, id) {
  const row = store.get(`SELECT m.*, s.body AS original, s.conversation_id AS originOwner
    FROM memories m LEFT JOIN messages s ON s.id=m.source_id WHERE m.owner=? AND m.id=?`, owner, id);
  if (!row || row.state !== 'active') return {state: row?.state === 'deleted' ? 'withdrawn' : 'unknown'};
  if (row.originOwner !== owner || typeof row.original !== 'string' || hash(row.original) !== row.source_hash) {
    return {state: 'unknown'};
  }
  return {state: 'active', id:row.id, body:row.body, revision:row.revision, sourceId:row.source_id,
    source:row.original, at:row.created_at};
}

function memoryRecord(store, row, attachment) {
  const owner = row.conversation_id;
  const current = activeMemory(store, owner, attachment.memoryId);
  const recordedRevision = receiptVersion(store, row, attachment);
  const original = store.get('SELECT body,created_at FROM messages WHERE id=? AND conversation_id=? AND role=?',
    attachment.sourceId, owner, 'user');
  const verified = !!original && original.body === attachment.source && !!recordedRevision;
  const state = current.state !== 'active' ? current.state : !verified ? 'unknown' :
    current.revision === recordedRevision && current.sourceId === attachment.sourceId &&
    current.body === attachment.body ? 'current' : current.revision > recordedRevision ? 'updated' : 'unknown';
  const recorded = verified && current.state !== 'withdrawn'
    ? {body:attachment.body, source:original.body, revision:recordedRevision, at:original.created_at} : null;
  return {kind:'memory', id:row.id, state, at:row.created_at, recorded, current,
    editable:!!recorded && ['updated','current'].includes(state) && store.conversation(owner).kind === 'main'};
}

// Immutable request attribution. Never substitute today's settings or another message in the run.
function requestProfile(request) {
  const p = unpack(request?.profile_snapshot);
  if (!p || typeof p.endpoint !== 'string' || typeof p.model !== 'string') return null;
  const {fingerprint,...details} = p;
  if (fingerprint !== request.profile_hash || hash(details) !== fingerprint) return null;
  try { return {model:p.model, host:new URL(p.endpoint).host}; } catch { return null; }
}

function historicalFact(store, owner, ref, before) {
  if (!ref || typeof ref.id !== 'string' || !version(ref.revision)) return {state:'unknown'};
  const current = activeMemory(store, owner, ref.id);
  if (current.state !== 'active') return {state:current.state, revision:ref.revision};
  const records = store.all(`SELECT * FROM messages WHERE conversation_id=? AND role='system'
    AND rowid<? AND json_valid(attachment) AND json_extract(attachment,'$.type')='memory'
    AND json_extract(attachment,'$.memoryId')=? ORDER BY rowid DESC LIMIT 48`, owner, before, ref.id);
  for (const row of records) {
    const a = parse(row.attachment);
    if (receiptVersion(store,row,a) !== ref.revision) continue;
    const record = memoryRecord(store,row,a);
    if (!record.recorded || record.state === 'unknown') continue;
    return {state:record.state, revision:ref.revision, body:record.recorded.body, receiptId:row.id,
      currentRevision:current.revision, currentBody:record.state==='updated' ? current.body : undefined};
  }
  return {state:'unknown', revision:ref.revision};
}

export function messageRecord(store, {conversationId,messageId}) {
  const owner = text(conversationId,100);
  const row = store.get('SELECT rowid AS sequence,* FROM messages WHERE conversation_id=? AND id=?', owner, text(messageId,100));
  if (!row) fail('RECORD_SCOPE','这条记录不在当前会话内');
  const attachment = unpack(row.attachment);
  if (row.role === 'system' && attachment?.type === 'memory') return memoryRecord(store,row,attachment);
  if (row.role !== 'assistant') fail('RECORD_KIND','这条消息没有模型回复记录');
  const request = store.get(`SELECT q.* FROM requests q JOIN runs r ON r.id=q.run_id
    WHERE q.id=? AND r.id=? AND r.conversation_id=?`, row.request_id, row.run_id, owner);
  const record = {kind:'reply', at:row.created_at, actor:row.actor_name || null, model:requestProfile(request),
    status:row.status, usage:request?.state === 'settled' ? {input:request.input_tokens,output:request.output_tokens} : null,
    contextRecorded:false, facts:[], restrictedCount:0, omitted:0};
  const origin=store.get('SELECT m.body,m.attachment FROM runs r JOIN messages m ON m.id=r.source_message AND m.conversation_id=r.conversation_id WHERE r.id=? AND r.conversation_id=?',row.run_id,owner);
  if(origin){const a=unpack(origin.attachment);const goal=(a?.type==='work_revision'?a.changes:a?.type==='delegated_task'?a.task:null)??origin.body;record.input=typeof goal==='string'?goal.slice(0,2000):null;record.inputTruncated=typeof goal==='string'&&goal.length>2000;}
  if (!request) return record;
  const event = store.get(`SELECT detail FROM audits WHERE run_id=? AND type='ContextAssembled'
    AND json_valid(detail) AND json_extract(detail,'$.requestId')=? LIMIT 1`, row.run_id, request.id);
  const refs = unpack(event?.detail)?.memoryRefs;
  if (!Array.isArray(refs)) return record;
  record.contextRecorded=true;
  const seen = new Set();
  for (const ref of refs) {
    const key = JSON.stringify([ref?.id,ref?.revision]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > 12) {record.omitted++;continue;}
    // Role observers see what was shared in their handoff. No lookup of private facts in its parent.
    if (store.conversation(owner).kind === 'role') {record.restrictedCount++;continue;}
    record.facts.push(historicalFact(store,owner,ref,row.sequence));
  }
  return record;
}

export const interruptSentences = Object.freeze({
  unsent: '上次中断，未重发。这次请求没有发出。要按修正继续，还是先看执行记录？',
  approvedNotSent: '上次中断，未重发。远程调用当时已批准，但尚未发出，不能当成远端已经执行。要按修正继续，还是先看执行记录？',
  sentNoReceipt: '上次中断，未重发。请求已出门，本机未收到回执。远程可能已执行，也可能已计费，不能当成没发生或已撤销。要按修正继续，还是先看执行记录？',
  revoked: '上次中断，未重发。待你核对的操作已撤回，仍可在执行记录里查看，不是已删除。要按修正继续，还是先看执行记录？'
});

export const correctionWithdrawalSentence = '引用过这条记录的会话里，未结束的工作已停止，其他待核对操作已撤回、未执行。这不是按每条批准是否用到该事实来决定的。已发出的请求不保证远端没有发生，也不会自动重发。';
export const remoteNoReceiptSentence = '这次远程调用本机没有收到回执，可能已在远端执行，不会自动重发。';

const noticeRank = {correction: 5, sentNoReceipt: 4, remote: 4, approvedNotSent: 3, revoked: 2, unsent: 1};

/** Heaviest notice first. Does not change which approvals were withdrawn. */
export function decisionNoticesFor({state, reason, actions = [], requests = [], childActions = []} = {}) {
  const all = [...actions, ...childActions];
  const sentNoReceipt = all.some(a => a.state === 'remote_unknown') || requests.some(q => q.state === 'unknown');
  const approvedNotSent = all.some(a => a.state === 'remote_not_sent');
  const revoked = all.some(a => a.state === 'revoked');
  const notSent = requests.some(q => q.state === 'not_sent' || q.state === 'reserved');
  const correction = typeof reason === 'string' && reason.includes('来源已更正');
  const notes = [];
  if (correction && ['cancelled', 'interrupted', 'failed'].includes(state)) {
    notes.push({key: 'correction', text: correctionWithdrawalSentence});
  }
  if (state === 'interrupted') {
    if (sentNoReceipt) notes.push({key: 'sentNoReceipt', text: interruptSentences.sentNoReceipt});
    if (approvedNotSent) notes.push({key: 'approvedNotSent', text: interruptSentences.approvedNotSent});
    if (revoked && !correction) notes.push({key: 'revoked', text: interruptSentences.revoked});
    if (notSent || (!sentNoReceipt && !approvedNotSent && !revoked)) notes.push({key: 'unsent', text: interruptSentences.unsent});
  } else if (sentNoReceipt && !notes.some(n => n.key === 'sentNoReceipt')) {
    notes.push({key: 'remote', text: remoteNoReceiptSentence});
  }
  return notes.sort((a, b) => (noticeRank[b.key] ?? 0) - (noticeRank[a.key] ?? 0));
}

export function decisionNotices(store, run) {
  if (!run?.id) return [];
  return decisionNoticesFor({
    state: run.state,
    reason: run.reason,
    actions: store.all('SELECT state,type FROM actions WHERE run_id=?', run.id),
    requests: store.all('SELECT state FROM requests WHERE run_id=?', run.id),
    childActions: store.all('SELECT a.state AS state FROM actions a JOIN runs r ON r.id=a.run_id WHERE r.parent_run=?', run.id)
  });
}

export function presentMessages(store, rows) {
  // One lookup per visible page links old failures to their actual initiating message.
  const sources=rows.filter(row=>row.role==='user').map(row=>row.id);
  const outcomes=new Map();
  if(sources.length){
    const runs=store.all(`SELECT id,source_message,state,reason FROM runs
      WHERE conversation_id=? AND state IN('failed','cancelled','interrupted')
      AND source_message IN(SELECT value FROM json_each(?)) ORDER BY rowid`,rows[0].conversation_id,JSON.stringify(sources));
    for(const run of runs) outcomes.set(run.source_message,{...run,decisionNotes:decisionNotices(store,run)});
  }
  return rows.map(row => {
    const attachment = unpack(row.attachment);
    const item = {...row, memory_refs:unpack(row.memory_refs)??[], price_refs:unpack(row.price_refs)??[],
      attachment, provider:unpack(row.profile_snapshot), outcome:outcomes.get(row.id)};
    if (row.role === 'system' && attachment?.type === 'memory') {
      const record=memoryRecord(store,row,attachment);
      item.memoryState=record.state;
      item.recordedRevision=record.recorded?.revision ?? null;
    }
    return item;
  });
}

export const actionTitles = Object.freeze({
  create_role:'创建角色', delegate:'交办角色', create_artifact:'保存附件', remember:'保存记忆',
  correct_memory:'更正记忆', forget:'撤回记忆', record_price:'记录价格', correct_price:'更正价格',
  delete_price:'撤回价格', mcp_call:'远程工具'
});

export function taskRecord(store,{conversationId,runId}) {
  const run=store.get('SELECT * FROM runs WHERE id=? AND conversation_id=?',text(runId,100),text(conversationId,100));
  if (!run) fail('RECORD_SCOPE','这次工作不在当前会话内');
  const source=store.get('SELECT body FROM messages WHERE id=? AND conversation_id=?',run.source_message,run.conversation_id);
  const actions=store.all(`SELECT a.type,a.state,a.args,a.result,a.created_at FROM actions a JOIN runs r ON r.id=a.run_id
    WHERE r.id=? OR r.parent_run=? ORDER BY a.rowid LIMIT 65`,run.id,run.id);
  const requests=store.all(`SELECT q.* FROM requests q JOIN runs r ON r.id=q.run_id
    WHERE r.id=? OR r.parent_run=? ORDER BY q.rowid LIMIT 65`,run.id,run.id);
  return {kind:'task',state:run.state,reason:run.reason,at:run.created_at,goal:source?.body.slice(0,500),
    decisionNotes:decisionNotices(store,run),
    truncated:actions.length>64 || requests.length>64,
    actions:actions.slice(0,64).map(a=>{
      const args=unpack(a.args), external=a.type==='mcp_call';
      return {title:Object.hasOwn(actionTitles,a.type) ? actionTitles[a.type] : '未识别的操作', state:a.state,
        external, tool:external && typeof args?.toolName==='string'?args.toolName:null,
        remoteError:external && unpack(a.result)?.isError===true, at:a.created_at};
    }),
    requests:requests.slice(0,64).map(q=>({model:requestProfile(q)?.model ?? null,state:q.state,
      tokens:q.state==='settled'?q.input_tokens+q.output_tokens:null,at:q.created_at}))};
}
