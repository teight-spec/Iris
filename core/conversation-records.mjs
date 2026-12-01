import {connectionFloor} from './connection-scope.mjs';
import {firstFailureHint, firstFailureGuide} from './first-retry.mjs';
import {requestMeter} from './meter.mjs';
import {verifiedProfile} from './provider.mjs';
import {fail, hash, parse, text} from './util.mjs';
import {resolvePriceEvidence} from './price-evidence.mjs';
import {reportedCache} from './request-usage.mjs';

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
  const row = store.get(`SELECT m.*, s.body AS original, s.conversation_id AS originOwner, s.role AS sourceRole
    FROM memories m LEFT JOIN messages s ON s.id=m.source_id WHERE m.owner=? AND m.id=?`, owner, id);
  if (!row || row.state !== 'active') return {state: row?.state === 'deleted' ? 'withdrawn' : 'unknown'};
  if (row.originOwner !== owner || row.sourceRole !== 'user' || typeof row.original !== 'string' || hash(row.original) !== row.source_hash) {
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
  const editable = !!recorded && ['updated','current'].includes(state) && store.conversation(owner).kind === 'main';
  // Bind the local decision to the exact receipt and current source displayed in the review.
  const withdrawalFingerprint = editable ? hash(['memory.withdraw', owner, row.id, recordedRevision,
    current.id, current.revision, current.sourceId, current.source, current.body]) : null;
  return {kind:'memory', id:row.id, state, at:row.created_at, recorded, current, editable, withdrawalFingerprint};
}

// Immutable request attribution. Never substitute today's settings or another message in the run.
function requestProfile(request) {
  const p = unpack(request?.profile_snapshot);
  if (!p || typeof p.endpoint !== 'string' || typeof p.model !== 'string') return null;
  const {fingerprint,...details} = p;
  if (fingerprint !== request.profile_hash ||
      (hash(details) !== fingerprint && !verifiedProfile(p,{fixture:true}))) return null;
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
    contextRecorded:false, facts:[], restrictedCount:0, omitted:0, priceContext:store.conversation(owner).kind === 'price'};
  const cache = reportedCache(store,request);
  if (record.usage && cache) record.usage.cache=cache;
  if (record.priceContext) record.priceLookups=null;
  const origin=store.get('SELECT m.body,m.attachment FROM runs r JOIN messages m ON m.id=r.source_message AND m.conversation_id=r.conversation_id WHERE r.id=? AND r.conversation_id=?',row.run_id,owner);
  if(origin){const a=unpack(origin.attachment);const goal=(a?.type==='work_revision'?a.changes:a?.type==='delegated_task'?a.task:null)??origin.body;record.input=typeof goal==='string'?goal.slice(0,2000):null;record.inputTruncated=typeof goal==='string'&&goal.length>2000;}
  if (!request) return record;
  const event = store.get(`SELECT detail FROM audits WHERE run_id=? AND type='ContextAssembled'
    AND json_valid(detail) AND json_extract(detail,'$.requestId')=? LIMIT 1`, row.run_id, request.id);
  const detail = unpack(event?.detail);
  if (record.model && detail?.profileFingerprint === request.profile_hash && detail?.protocol === 'deepseek-flash') {
    record.model.protocol='deepseek-flash';
  }
  if (record.priceContext && record.model && detail?.profileFingerprint === request.profile_hash) {
    record.priceLookups=resolvePriceEvidence(store,detail.priceLookupEvidence,row);
  }
  if (record.model && detail?.profileFingerprint === request.profile_hash) {
    if (detail.historyLimited===true) record.historyLimited=true;
    if (Array.isArray(detail.handoffSources) && detail.handoffSources.length>0 && detail.handoffSources.length<=3) {
      const selection=unpack(store.get('SELECT value FROM meta WHERE key=?','context_handoff_run:'+row.run_id)?.value);
      if (selection?.runId===row.run_id && selection.owner===owner && selection.receiver?.fingerprint===request.profile_hash &&
          JSON.stringify(selection.refs)===JSON.stringify(detail.handoffSources)) record.handoffCount=selection.refs.length;
    }
  }
  const refs = detail?.memoryRefs;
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

const endedStates = new Set(['interrupted', 'cancelled', 'failed']);

export function decisionNoticesFor({state, reason, actions = [], requests = []}) {
  if (!endedStates.has(state)) return [];
  const notes = [];
  const hasAction = value => actions.some(action => action.state === value);
  const hasRequest = value => requests.some(request => request.state === value);
  if (typeof reason === 'string' && reason.includes('来源已更正')) {
    notes.push({key:'correction', text:'资料已更正或撤回。引用旧资料的会话已停止未完成的工作。'});
  }
  if (hasAction('remote_unknown') || hasAction('remote_claimed')) {
    notes.push({key:'remoteUnknown', text:'本机没有收到完整的工具回执。远端可能已经执行或计费，Iris 不会自动重发。'});
  }
  if (hasRequest('unknown') || hasRequest('claimed')) {
    notes.push({key:'usageUnknown', text:'有模型请求的用量待核实，可能已经计费。'});
  }
  if (hasAction('remote_not_sent') || hasAction('approved_remote') || hasAction('remote_preparing')) {
    notes.push({key:'approvedNotSent', text:'有一项远程工具调用已获批准，发送前已停止。'});
  }
  if (hasAction('revoked')) {
    notes.push({key:'revoked', text:'待核对的提议已撤回，仍可查看执行记录。'});
  }
  if (actions.some(action => action.type === 'mcp_call' && action.state === 'approved')) {
    notes.push({key:'remoteReceived', text:'远程工具已返回回执，恢复任务时不会自动重复调用。'});
  }
  if (state === 'interrupted') {
    if (hasRequest('settled')) notes.push({key:'settled', text:'已有模型请求返回用量。本机已记账，恢复时不会自动重发。'});
    if (hasRequest('not_sent') || hasRequest('reserved')) {
      notes.push({key:'notSent', text:'账本中有尚未发出的模型请求。'});
    }
    if (!notes.length) notes.push({key:'interrupted', text:'任务已中断。现有记录不足以确认请求的发送状态。'});
  }
  return notes;
}

// A page can contain many old tasks. Read distinct states once, including each task's direct handoffs.
export function withDecisionNotices(store, runs) {
  const ledgers = new Map(runs.filter(r => endedStates.has(r.state)).map(r => [r.id, {actions:[], requests:[]}]));
  if (!ledgers.size) return runs;
  const states = store.all(`WITH scope AS (
    SELECT v.value AS owner, r.id FROM json_each(?) v JOIN runs r ON r.id=v.value OR r.parent_run=v.value
  )
  SELECT DISTINCT s.owner, 'actions' AS ledger, a.state, a.type FROM scope s JOIN actions a ON a.run_id=s.id
  UNION ALL
  SELECT DISTINCT s.owner, 'requests' AS ledger, q.state, NULL AS type FROM scope s JOIN requests q ON q.run_id=s.id`,
    JSON.stringify([...ledgers.keys()]));
  for (const row of states) ledgers.get(row.owner)[row.ledger].push({state:row.state, type:row.type});
  return runs.map(run => ledgers.has(run.id)
    ? {...run, decisionNotes:decisionNoticesFor({...run, ...ledgers.get(run.id)})}
    : run);
}

export function presentMessages(store, rows) {
  // One lookup per visible page links old failures to their actual initiating message.
  const sources=rows.filter(row=>row.role==='user').map(row=>row.id);
  const outcomes=new Map();
  if(sources.length){
    const runs=store.all(`SELECT id,source_message,state,reason FROM runs
      WHERE conversation_id=? AND state IN('failed','cancelled','interrupted')
      AND source_message IN(SELECT value FROM json_each(?)) ORDER BY rowid`,rows[0].conversation_id,JSON.stringify(sources));
    for(const run of withDecisionNotices(store,runs)) outcomes.set(run.source_message,run);
  }
  const plainReplies=rows.filter(row=>row.role==='assistant' &&
    row.status==='complete' && row.body && !row.attachment).map(row=>row.id);
  // The page projection is only a hint. Preview and save verify the immutable completion receipt.
  const documentIds=new Map(plainReplies.length?store.all(`SELECT m.id,a.id AS saved FROM json_each(?) page
    JOIN messages m ON m.id=page.value JOIN runs r ON r.id=m.run_id AND r.conversation_id=m.conversation_id
    JOIN conversations c ON c.id=r.conversation_id
    LEFT JOIN meta pointer ON pointer.key='reply_document_message:'||m.id
    LEFT JOIN artifacts a ON a.id=json_extract(CASE WHEN json_valid(pointer.value) THEN pointer.value END,'$.artifactId')
      AND a.run_id=r.id AND a.conversation_id=m.conversation_id
    WHERE c.kind IN('main','topic') AND (a.id IS NOT NULL OR (
      pointer.key IS NULL AND r.parent_run IS NULL AND r.state='completed' AND r.step=1 AND r.tool_count=0
      AND r.epoch=c.epoch AND r.segment>=?
      AND NOT EXISTS(SELECT 1 FROM suppressed WHERE source_id=r.source_message)
      AND NOT EXISTS(SELECT 1 FROM meta WHERE key='work_superseded:'||r.id)
      AND EXISTS(SELECT 1 FROM audits event WHERE event.run_id=r.id AND event.type='ResponseCompleted'
        AND json_extract(CASE WHEN json_valid(event.detail) THEN event.detail END,'$.messageId')=m.id)))`,
    JSON.stringify(plainReplies),connectionFloor(store,rows[0].conversation_id)).map(row=>[row.id,row.saved]):[]);
  for(const outcome of outcomes.values()){
    if(rows[0] && ['main','topic'].includes(store.conversation(rows[0].conversation_id).kind) && outcome.state==='failed' &&
       !store.get('SELECT 1 FROM meta WHERE key=?','work_superseded:'+outcome.id)){
      const failure=firstFailureHint(store,outcome.id);
      if(failure)outcome.firstFailure={category:failure.category,guide:firstFailureGuide(failure.code)};
    }
  }
  const attachments = rows.map(row => unpack(row.attachment));
  const receiptIds = attachments.filter(a=>a?.type==='price_receipt' && typeof a.record?.id==='string').map(a=>a.record.id);
  const ledger = receiptIds.length ? store.all('SELECT id,state,revision FROM prices WHERE id IN (SELECT value FROM json_each(?))',
    JSON.stringify(receiptIds)) : [];
  const priceVersions = new Map(ledger.map(price=>[price.id,price]));
  return rows.map((row,index) => {
    const attachment = attachments[index];
    const item = {...row, memory_refs:unpack(row.memory_refs)??[], price_refs:unpack(row.price_refs)??[],
      attachment, provider:unpack(row.profile_snapshot), outcome:outcomes.get(row.id), canReviewDocument:documentIds.has(row.id)&&!documentIds.get(row.id), savedReplyDocument:documentIds.get(row.id)??null};
    if (row.role === 'system' && attachment?.type === 'memory') {
      const record=memoryRecord(store,row,attachment);
      item.memoryState=record.state;
      item.recordedRevision=record.recorded?.revision ?? null;
    }
    if (row.role === 'system' && attachment?.type === 'price_receipt') {
      const committed = attachment.record;
      const latest = priceVersions.get(committed?.id);
      item.priceState = latest?.state === 'deleted' ? 'withdrawn' :
        latest?.state !== 'active' || !version(committed?.revision) ? 'unknown' :
        latest.revision === committed.revision ? 'current' : latest.revision > committed.revision ? 'updated' : 'unknown';
      if (item.priceState === 'withdrawn' || item.priceState === 'unknown') item.attachment = {type:'price_receipt'};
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
    decisionNotes:withDecisionNotices(store,[run])[0].decisionNotes ?? [],
    truncated:actions.length>64 || requests.length>64,
    actions:actions.slice(0,64).map(a=>{
      const args=unpack(a.args), external=a.type==='mcp_call';
      return {title:Object.hasOwn(actionTitles,a.type) ? actionTitles[a.type] : '未识别的操作', state:a.state,
        external, tool:external && typeof args?.toolName==='string'?args.toolName:null,
        remoteError:external && unpack(a.result)?.isError===true, at:a.created_at};
    }),
    requests:requests.slice(0,64).map(q=>{const meter=requestMeter(q);return {model:requestProfile(q)?.model ?? null,state:q.state,
      tokens:meter.input!==null&&meter.output!==null?meter.input+meter.output:null,at:q.created_at,
      meter:{estimate:meter.estimate,held:meter.held,commitment:meter.commitment,priceSource:meter.priceSource,
        priceBasis:meter.priceBasis,measurementUnknown:meter.measurementUnknown,invalid:meter.invalid,
        budgetBlocked:meter.budgetBlocked,notSent:meter.notSent}};})};
}
