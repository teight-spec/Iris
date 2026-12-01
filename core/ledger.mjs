import {text,fail,parse} from './util.mjs';
import {withDecisionNotices,actionTitles} from './conversation-records.mjs';

// The ledger is the artifact behind the product's claim: every task can be
// checked afterwards by someone who was not sitting in front of the app.
// It is generated from the local database only; nothing is fetched.

const requestStates={
  reserved:'已预留 · 未确认是否发送',
  not_sent:'确认未发送',
  claimed:'已发送 · 等待回执',
  settled:'已结算',
  unknown:'结果未知'
};

const actionStates={
  pending:'等待确认',
  approved:'已执行',
  denied:'已拒绝',
  revoked:'授权失效 · 未执行',
  approved_remote:'已批准 · 未发送',
  remote_not_sent:'已批准 · 未发送',
  remote_claimed:'已发起 · 等待回执',
  remote_unknown:'结果未知'
};

const states={
  queued:'等待执行位置',running:'正在处理',waiting_approval:'等待你核对',waiting_child:'角色正在处理',
  completed:'已完成',failed:'未完成',cancelled:'已停止本机后续',interrupted:'已中断，未自动重发',
  room_running:'讨论进行中',room_paused:'讨论已暂停'
};

const yuan=(micro)=>`¥${(Number(micro||0)/1e6).toFixed(4)}`;
const short=(value)=>String(value||'').slice(0,8);
const cell=(value)=>String(value??'').replace(/\|/g,'\\|').replace(/\s+/g,' ').trim();
const at=(value)=>{
  const time=Date.parse(value||'');
  if(Number.isNaN(time))return '未知时间';
  const date=new Date(time);
  const pad=(n)=>String(n).padStart(2,'0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const stamp=(value)=>{
  const date=value instanceof Date?value:new Date(value);
  const pad=(n)=>String(n).padStart(2,'0');
  return `${date.getFullYear()}${pad(date.getMonth()+1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
};

function requestRow(request,index){
  const settled=request.state==='settled';
  let model=null;
  try{model=parse(request.profile_snapshot||'{}')?.model??null;}catch{model=null;}
  const tokens=settled?`${request.input_tokens??0} / ${request.output_tokens??0}`:'—';
  const cost=settled?yuan(request.cost):`≤ ${yuan(request.upper_cost)}`;
  return `| ${index+1} | ${cell(at(request.created_at))} | ${cell(model||'未记录')} | ${cell(requestStates[request.state]||request.state)} | ${tokens} | ${cost} | ${short(request.id)} |`;
}

function actionRow(action){
  const result=actionStates[action.state]||'状态待核实';
  return `| ${cell(at(action.created_at))} | ${cell(action.title)} | ${cell(result)} | ${short(action.id)} |`;
}

function uncertaintyLines({requests,actions,decisions}){
  const lines=[];
  for(const [index,request]of requests.entries()){
    if(request.state==='settled'||request.state==='not_sent')continue;
    if(request.state==='unknown'){
      lines.push(`- 第 ${index+1} 次模型请求（${at(request.created_at)}）：已发出但未收到完整回执。费用按上限 ${yuan(request.upper_cost)} 计入月度估算，实际可能更低或为零。`);
    }else if(request.state==='claimed'){
      lines.push(`- 第 ${index+1} 次模型请求（${at(request.created_at)}）：已发送，仍在等待回执。费用按上限 ${yuan(request.upper_cost)} 计入。`);
    }else{
      lines.push(`- 第 ${index+1} 次模型请求（${at(request.created_at)}）：已预留额度，但无法确认是否发出。费用按上限 ${yuan(request.upper_cost)} 计入。`);
    }
  }
  for(const action of actions){
    if(action.state==='remote_unknown'||action.state==='remote_claimed'||action.state==='approved_remote'){
      lines.push(`- 操作「${action.title}」（${at(action.created_at)}）：${actionStates[action.state]}。远端可能已经执行，请先核对远端记录。Iris 不会自动重发。`);
    }
  }
  for(const decision of decisions){
    if(decision?.text)lines.push(`- ${decision.text}`);
  }
  return lines;
}

// Memory is the most consequential thing an assistant does, so a ledger that
// omits it is not really auditable. Both directions are recorded: what this task
// read, and what it wrote.
function memoryRows(store, runIds) {
  if (!runIds.length) return { used: [], created: [] };
  const placeholders = runIds.map(() => '?').join(',');
  const messages = store.all(
    `SELECT id, memory_refs FROM messages WHERE run_id IN (${placeholders}) AND memory_refs NOT IN ('[]','')`,
    ...runIds
  );
  const reference = new Map();
  for (const message of messages) {
    let refs = [];
    try { refs = parse(message.memory_refs) || []; } catch { refs = []; }
    if (!Array.isArray(refs)) continue;
    for (const ref of refs) {
      const id = typeof ref === 'string' ? ref : ref?.id;
      if (typeof id !== 'string' || !id) continue;
      const revision = typeof ref?.revision === 'number' && Number.isInteger(ref.revision) ? ref.revision : null;
      const previous = reference.get(id);
      if (!previous) reference.set(id, { id, revision });
      else if (revision !== null && (previous.revision === null || revision > previous.revision)) previous.revision = revision;
    }
  }

  const used = [...reference.values()].map((ref) => {
    const row = store.get('SELECT * FROM memories WHERE id=?', ref.id);
    return {
      id: ref.id,
      usedRevision: ref.revision,
      body: row?.body ?? null,
      revision: row?.revision ?? null,
      state: row?.state ?? null
    };
  });

  const created = store.all(
    `SELECT * FROM memories WHERE source_id IN (SELECT id FROM messages WHERE run_id IN (${placeholders}))`,
    ...runIds
  ).map((row) => ({ id: row.id, body: row.body, revision: row.revision, state: row.state }));
  return { used, created };
}

function memoryLabel(row) {
  if (!row.body) return '原始内容已不存在';
  return cell(row.body.length > 80 ? `${row.body.slice(0, 80)}…` : row.body);
}

function memoryNow(row) {
  if (row.state !== 'active') return '已撤回或失效，后续任务不再使用';
  if (row.usedRevision !== null && row.revision !== null && row.revision > row.usedRevision) {
    return `之后被更正，现为第 ${row.revision} 版`;
  }
  return row.revision !== null ? `第 ${row.revision} 版` : '版本未记录';
}

function memoryLines(store, runIds) {
  const { used, created } = memoryRows(store, runIds);
  const lines = [];
  lines.push('## 记忆');
  lines.push('');
  lines.push('### 这次用到的记忆');
  lines.push('');
  if (used.length) {
    lines.push('| 内容 | 当时版本 | 现在 |');
    lines.push('| --- | --- | --- |');
    for (const row of used) {
      lines.push(`| ${memoryLabel(row)} | ${row.usedRevision !== null ? `第 ${row.usedRevision} 版` : '未记录'} | ${cell(memoryNow(row))} |`);
    }
  } else {
    lines.push('这次任务没有读取已保存的记忆。');
  }
  lines.push('');
  lines.push('### 这次写入的记忆');
  lines.push('');
  if (created.length) {
    lines.push('| 内容 | 版本 | 状态 |');
    lines.push('| --- | --- | --- |');
    for (const row of created) {
      // The store keeps one row per memory with a revision counter, so the table
      // shows the current text. Saying "之后被更正" is the honest way to avoid
      // implying this is exactly what the task wrote at the time.
      const state = row.state !== 'active'
        ? '已撤回或失效'
        : row.revision > 1 ? '有效 · 之后被更正' : '有效';
      lines.push(`| ${memoryLabel(row)} | 第 ${row.revision} 版 | ${cell(state)} |`);
    }
  } else {
    lines.push('这次任务没有写入记忆。');
  }
  lines.push('');
  const corrected = used.filter((row) => row.state === 'active' && row.usedRevision !== null && row.revision !== null && row.revision > row.usedRevision);
  if (corrected.length) {
    lines.push(`> 有 ${corrected.length} 条记忆在这次任务之后被更正。账本保留当时使用的版本；当时的结论可能已经不再成立。`);
    lines.push('');
  }
  return lines;
}

export function buildRunLedger(store,{conversationId,runId,now=new Date(),appVersion=''}){
  const run=store.get('SELECT * FROM runs WHERE id=? AND conversation_id=?',text(runId,100),text(conversationId,100));
  if(!run)fail('RECORD_SCOPE','这次工作不在当前会话内');
  const conversation=store.conversation(conversationId);
  const source=store.get('SELECT body FROM messages WHERE id=?',run.source_message);
  const goal=String(source?.body||'').slice(0,500);

  // A task is a root plus everything it delegated. The ledger has to cover the
  // whole tree, otherwise a delegated child's spend is invisible.
  const runs=store.all('SELECT * FROM runs WHERE root_id=? OR id=? ORDER BY created_at,rowid',run.root_id,run.root_id);
  const runIds=runs.map(row=>row.id);
  const placeholders=runIds.map(()=>'?').join(',');
  const requests=store.all(`SELECT q.*,r.id AS run_id FROM requests q JOIN runs r ON r.id=q.run_id WHERE q.root_id=? OR q.run_id IN (${placeholders}) ORDER BY q.rowid`,run.root_id,...runIds);
  const actions=store.all(`SELECT a.*,r.id AS run_id FROM actions a JOIN runs r ON r.id=a.run_id WHERE r.id IN (${placeholders}) ORDER BY a.rowid`,...runIds);
  const artifacts=store.all(`SELECT id,run_id,filename,sha256,created_at FROM artifacts WHERE run_id IN (${placeholders}) ORDER BY created_at`,...runIds);
  const decisions=runs.flatMap(row=>withDecisionNotices(store,[row])[0]?.decisionNotes??[]);
  const labelledActions=actions.map(action=>({...action,title:Object.hasOwn(actionTitles,action.type)?actionTitles[action.type]:'未识别的操作'}));

  const settled=requests.filter(request=>request.state==='settled');
  const held=requests.filter(request=>['reserved','claimed','unknown'].includes(request.state));
  const totals={
    requests:requests.length,
    settled:settled.length,
    unknown:held.length,
    measuredCost:settled.reduce((sum,request)=>sum+Number(request.cost||0),0),
    upperCost:held.reduce((sum,request)=>sum+Number(request.upper_cost||0),0),
    inputTokens:settled.reduce((sum,request)=>sum+Number(request.input_tokens??0),0),
    outputTokens:settled.reduce((sum,request)=>sum+Number(request.output_tokens??0),0),
    actions:labelledActions.length,
    artifacts:artifacts.length
  };

  const models=[...new Set(settled.map(request=>{try{return parse(request.profile_snapshot||'{}')?.model;}catch{return null;}}).filter(Boolean))];
  const section=[];
  section.push(`# 任务账本 · ${goal.split('\n')[0].slice(0,40)||'未命名任务'}`);
  section.push('');
  section.push(`- 会话：${conversation.name}（${conversationId}）`);
  section.push(`- 任务：${short(run.id)} · 根任务 ${short(run.root_id)}`);
  section.push(`- 状态：${states[run.state]||run.state}`);
  section.push(`- 开始：${at(run.created_at)} · 最后更新：${at(run.updated_at)}`);
  if(models.length)section.push(`- 使用过的模型：${models.join('、')}`);
  section.push(`- 导出于：${at(now.toISOString())}${appVersion?` · Iris ${appVersion}`:''}`);
  section.push('');
  section.push('## 结论');
  section.push('');
  section.push(`共 ${totals.requests} 次模型请求：${totals.settled} 次已结算，${totals.unknown} 次无法核实。`);
  section.push('');
  section.push(`已确认费用 ${yuan(totals.measuredCost)}（输入 ${totals.inputTokens} / 输出 ${totals.outputTokens} token）；未确认部分按上限 ${yuan(totals.upperCost)} 计入月度估算。`);
  section.push('');
  section.push(`另有 ${totals.actions} 条操作提议、${totals.artifacts} 份附件。`);
  section.push('');

  section.push('## 请求明细');
  section.push('');
  if(requests.length){
    section.push('| # | 时间 | 模型 | 状态 | 输入 / 输出 token | 费用 | 请求 |');
    section.push('| --- | --- | --- | --- | --- | --- | --- |');
    requests.forEach((request,index)=>section.push(requestRow(request,index)));
  }else{
    section.push('这次任务没有留下模型请求记录。');
  }
  section.push('');

  section.push('## 操作与授权');
  section.push('');
  if(labelledActions.length){
    section.push('| 时间 | 操作 | 结果 | 操作 ID |');
    section.push('| --- | --- | --- | --- |');
    labelledActions.forEach(action=>section.push(actionRow(action)));
  }else{
    section.push('没有登记的操作提议。');
  }
  section.push('');

  section.push(...memoryLines(store,runIds));

  if(artifacts.length){
    section.push('## 附件');
    section.push('');
    section.push('| 文件 | SHA-256 | 生成时间 |');
    section.push('| --- | --- | --- |');
    for(const artifact of artifacts)section.push(`| ${cell(artifact.filename)} | ${cell(short(artifact.sha256))}… | ${cell(at(artifact.created_at))} |`);
    section.push('');
  }

  const unknownLines=uncertaintyLines({requests,actions:labelledActions,decisions});
  section.push('## 无法确认的部分');
  section.push('');
  section.push(unknownLines.length?unknownLines.join('\n'):'这次任务没有留下无法核实的记录。');
  section.push('');
  section.push('---');
  section.push('');
  section.push('这份账本由 Iris 从本机数据库生成，没有联网。费用是按你填写的单价估算的，不是账单；「已结算」表示服务返回了用量，仍不等于服务商的最终计费。');

  const filename=`Iris账本-${stamp(now)}-${short(run.id)}.md`;
  return {markdown:`${section.join('\n')}\n`,filename,counts:totals};
}

export function buildPeriodLedger(store,{now=new Date(),appVersion=''}){
  const period=now.toISOString().slice(0,7);
  // Reuse the same accounting the usage panel shows, scoped to one month, so the
  // exported numbers can never drift from the ones on screen.
  const totals=store.usage(null,period);
  const rows=store.all(`SELECT q.*,r.conversation_id,c.name AS conversation_name FROM requests q
    JOIN runs r ON r.id=q.run_id JOIN conversations c ON c.id=r.conversation_id
    WHERE q.period=? ORDER BY q.rowid`,period);
  const pending=rows.filter(row=>['reserved','claimed','unknown'].includes(row.state));
  const byConversation=new Map();
  for(const row of rows){
    const entry=byConversation.get(row.conversation_id)??{name:row.conversation_name,settled:0,pending:0,measured:0,upper:0};
    if(row.state==='settled'){entry.settled+=1;entry.measured+=Number(row.cost||0);}
    else if(['reserved','claimed','unknown'].includes(row.state)){entry.pending+=1;entry.upper+=Number(row.upper_cost||0);}
    byConversation.set(row.conversation_id,entry);
  }

  const lines=[];
  lines.push(`# 本月账本 · ${period}`);
  lines.push('');
  lines.push(`- 导出于：${at(now.toISOString())}${appVersion?` · Iris ${appVersion}`:''}`);
  lines.push(`- 模型请求：${totals.calls} 次 · 已确认费用 ${yuan(totals.measuredCostEstimate)} · 保守占额 ${yuan(totals.committed)}`);
  if(totals.dictationCalls)lines.push(`- 听写：${totals.dictationCalls} 次 · 估算 ${yuan(totals.dictationCostEstimate)} · 待核实 ${totals.dictationUnknown} 次`);
  lines.push('');
  lines.push('## 结论');
  lines.push('');
  lines.push(`服务已报用量 ${Number(totals.measuredInputTokens||0)+Number(totals.measuredOutputTokens||0)} token，对应费用估算 ${yuan(totals.measuredCostEstimate)}。`);
  lines.push('');
  lines.push(`仍有 ${pending.length} 项待核实（其中 ${totals.unknown} 项结果完全未知），按上限 ${yuan(totals.held)} 计入本月占额；这部分不是账单，是为了不让未知被当成零。`);
  lines.push('');

  lines.push('## 无法确认的请求');
  lines.push('');
  if(pending.length){
    lines.push('| 时间 | 会话 | 状态 | 上限 | 请求 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for(const row of pending){
      lines.push(`| ${cell(at(row.created_at))} | ${cell(row.conversation_name)} | ${cell(requestStates[row.state]||row.state)} | ≤ ${yuan(row.upper_cost)} | ${short(row.id)} |`);
    }
  }else{
    lines.push('本月的每一次请求都有回执。');
  }
  lines.push('');

  lines.push('## 按会话');
  lines.push('');
  if(byConversation.size){
    lines.push('| 会话 | 已结算 | 待核实 | 已确认费用 | 待核实用上限 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for(const entry of byConversation.values()){
      lines.push(`| ${cell(entry.name)} | ${entry.settled} | ${entry.pending} | ${yuan(entry.measured)} | ${yuan(entry.upper)} |`);
    }
  }else{
    lines.push('本月没有记录到任何请求。');
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('按月聚合的数字与设置里的「本月本机账本」同源，都来自本机数据库，没有联网。单价是你填写的估算，不代表服务商的最终计费。');

  return {markdown:`${lines.join('\n')}\n`,filename:`Iris月账-${period.replace('-','')}.md`,counts:{period,requests:totals.calls,unknown:pending.length,unresolved:totals.unknown,committed:totals.committed,measured:totals.measuredCostEstimate}};
}
