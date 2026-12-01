import {returnOriginForRun} from './file-delivery.mjs';
import {requestMeter,projectRequests} from './meter.mjs';
import {text,fail,parse,hash} from './util.mjs';
import {decisionNoticesFor,actionTitles} from './conversation-records.mjs';

import {connectionFloor} from './connection-scope.mjs';

// The ledger is the artifact behind the product's claim: every task can be
// checked afterwards by someone who was not sitting in front of the app.
// It is generated from the local database only; nothing is fetched.

const requestStates={
  reserved:'已预留 · 未确认是否发送',
  not_sent:'确认未发送',
  claimed:'已发送 · 等待回执',
  settled:'用量已报',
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

const count=value=>Number.isSafeInteger(value)&&value>=0;
const yuan=value=>count(value)?`¥${(value/1e6).toFixed(4)}`:'待核实';
const reportedSubtotal=p=>p.measuredRequestCount>0
  ? `已报小计输入 ${p.knownInputTokens??'待核实'} / 输出 ${p.knownOutputTokens??'待核实'} token`
  : '尚无可核验已报用量';
const knownEstimate=(p,rows)=>rows.some(row=>requestMeter(row).estimate!==null)
  ? yuan(p.knownMeasuredCostEstimate) : '尚无可核验估价';
const heldSummary=p=>p.held===null?`总额待核实（已知占额小计 ${yuan(p.knownHeld)}）`:yuan(p.held);
const decode=value=>{try{return parse(value);}catch{return null;}};
const limit=256;
const short=(value)=>String(value||'').slice(0,8);
const cell=(value)=>String(value??'').slice(0,512)
  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  .replace(/[\\[\]\x60*|!#]/g,'\\$&').replace(/\s+/g,' ').trim();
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
  if(typeof model!=='string')model=null;
  const tokens=settled?`${count(request.input_tokens)?request.input_tokens:'待核实'} / ${count(request.output_tokens)?request.output_tokens:'待核实'}`:'—';
  const meter=requestMeter(request);
  const source={direct:'官方域名标识·设置单价',custom:'自定义公网端点·设置单价',local:'回环端点·设置单价',unattributed:'旧记录价格来源待核实'}[meter.priceSource];
  const cost=meter.notSent?'未发送 · 不计入占额':meter.estimate!==null?yuan(meter.estimate):`待核实 · 占额 ${yuan(meter.commitment)}`;
  return `| ${index+1} | ${cell(at(request.created_at))} | ${cell(model||'未记录')} | ${cell(meter.invalid?'计量异常 · 待核实':requestStates[request.state]||request.state)} | ${tokens} | ${cost} | ${short(request.id)} · ${source} |`;
}

function actionRow(action){
  const result=actionStates[action.state]||'状态待核实';
  return `| ${cell(at(action.created_at))} | ${cell(action.title)} | ${cell(result)} | ${short(action.id)} |`;
}

function uncertaintyLines({requests,actions,decisions}){
  const lines=[];
  for(const [index,request]of requests.entries()){
    const meter=requestMeter(request);
    if(meter.notSent||!meter.unknownCost&&!meter.invalid&&!meter.measurementUnknown)continue;
    const status=request.state==='settled'
      ? '服务返回了用量，但估价或计量记录无法核验'
      : request.state==='unknown'?'未收到完整回执，是否执行或计费仍待核实'
      : request.state==='claimed'?'已发起请求，仍在等待回执'
      : request.state==='reserved'?'已预留额度，但无法确认是否发出':'请求状态无法核验';
    const hold=meter.held===null?'安全占额上界待核实':`保守占额 ${yuan(meter.held)}`;
    lines.push(`- 第 ${index+1} 次模型请求（${at(request.created_at)}）：${status}；${hold}。占额不代表实际费用，不会自动重发。`);
  }
  for(const action of actions){
    if(action.state==='remote_unknown'||action.state==='remote_claimed'){
      lines.push(`- 操作「${action.title}」（${at(action.created_at)}）：${actionStates[action.state]}。远端可能已经执行，请先核对远端记录。Iris 不会自动重发。`);
    }
  }
  for(const decision of decisions){
    if(decision?.text)lines.push(`- ${decision.text}`);
  }
  return lines;
}

// Memory text is not an accounting field. Export versioned references only; never
// substitute today's body for the historical value or disclose a parent's private fact.
function memoryLines(store,run) {
  const refs=new Map();let restricted=0,visited=0;
  const messages=store.all('SELECT memory_refs FROM messages WHERE run_id=? AND conversation_id=? LIMIT ?',run.id,run.conversation_id,limit);
  messagesLoop: for(const message of messages) {
    const parsed=decode(message.memory_refs);
    if(!Array.isArray(parsed))continue;
    for(const ref of parsed) {
      if(++visited>limit)break messagesLoop;
      if(!ref||typeof ref.id!=='string')continue;
      const row=store.get('SELECT owner,revision,state,source_id,source_hash FROM memories WHERE id=?',ref.id);
      if(!row||row.owner!==run.conversation_id){restricted++;continue;}
      const revision=count(ref.revision)&&ref.revision>0?ref.revision:null;
      const source=store.get("SELECT body,segment FROM messages WHERE id=? AND conversation_id=? AND role='user'",row.source_id,run.conversation_id);
      let verified=false;try{verified=!!source&&hash(source.body)===row.source_hash&&source.segment>=connectionFloor(store,run.conversation_id);}catch{}
      refs.set(JSON.stringify([ref.id,revision]),{id:ref.id,revision,current:row.revision,state:row.state,verified});
    }
  }
  const lines=['## 记忆','','正文不随账本导出；版本引用不等于当前事实或新的共享授权。','',
    '| 记忆引用 | 当时版本 | 当前状态 |','| --- | --- | --- |'];
  for(const ref of refs.values()) {
    const state=ref.state!=='active'?'已撤回或失效':!ref.verified?'来源无法核验':!ref.revision||!count(ref.current)?'无法核验历史版本':
      ref.current>ref.revision?`之后被更正，现为第 ${ref.current} 版`:ref.current===ref.revision?'版本一致':'无法核验历史版本';
    lines.push(`| ${cell(ref.id)} | ${ref.revision?`第 ${ref.revision} 版`:'未记录'} | ${state} |`);
  }
  if(visited>limit)lines.push('仅核验了前256条记忆引用。');
  if(!refs.size)lines.push('没有可核验的本会话记忆版本引用。');
  if(restricted)lines.push('另有跨会话或无法核验的引用，未导出其标识与正文。');
  lines.push('');return lines;
}

function authorizedChildren(store,run) {
  if(run.parent_run)return [];
  const children=[];
  for(const action of store.all("SELECT * FROM actions WHERE run_id=? AND conversation_id=? AND type='delegate' AND state='approved' LIMIT ?",run.id,run.conversation_id,limit)) {
    const args=decode(action.args),result=decode(action.result);
    if(!args||!result||hash({type:'delegate',args})!==action.signature)continue;
    const child=store.get('SELECT * FROM runs WHERE id=? AND parent_run=? AND root_id=?',result.runId,run.id,run.root_id);
    if(child&&args.recipient?.id===child.conversation_id)children.push(child);
  }
  return [...new Map(children.map(child=>[child.id,child])).values()];
}
function visibleArtifacts(store,run,children,inScope) {
  if(!inScope)return [];
  const own=store.all('SELECT id,run_id,filename,sha256,created_at FROM artifacts WHERE run_id=? AND conversation_id=? LIMIT ?',run.id,run.conversation_id,limit);
  if(!children.length||run.epoch!==store.conversation(run.conversation_id).epoch)return own;
  const notices=store.all("SELECT attachment FROM messages WHERE run_id=? AND conversation_id=? AND role='system' AND status='complete' LIMIT ?",run.id,run.conversation_id,limit);
  for(const child of children) {
    if(child.state!=='completed')continue;
    for(const notice of notices) {
      const data=decode(notice.attachment);
      if(data?.type!=='role_result'||data.roleId!==child.conversation_id||data.complete!==true||!Array.isArray(data.artifacts))continue;
      for(const ref of data.artifacts.slice(0,limit)) {
        const row=store.get('SELECT id,run_id,filename,sha256,created_at FROM artifacts WHERE id=? AND run_id=? AND conversation_id=?',ref.id,child.id,child.conversation_id);
        if(row&&row.filename===ref.filename)own.push(row);
      }
    }
  }
  return [...new Map(own.map(row=>[row.id,row])).values()].slice(0,limit);
}

export function buildRunLedger(store,{conversationId,runId,now=new Date(),appVersion=''}){
  const run=store.get('SELECT * FROM runs WHERE id=? AND conversation_id=?',text(runId,100),text(conversationId,100));
  if(!run)fail('RECORD_SCOPE','这次工作不在当前会话内');
  const conversation=store.conversation(conversationId);
  let inScope=false;
  try{inScope=run.segment>=connectionFloor(store,conversationId);}catch{}
  const source=inScope?store.get("SELECT id,body,attachment FROM messages WHERE id=? AND conversation_id=? AND role='user' AND segment=?",run.source_message,conversationId,run.segment):null;
  const sourceData=decode(source?.attachment);
  const suppressed=source&&store.get('SELECT 1 FROM suppressed WHERE source_id=?',source.id);
  const sourceGoal=sourceData?.type==='delegated_task'?sourceData.task:sourceData?.type==='work_revision'?sourceData.changes:source?.body;
  const goal=!suppressed&&typeof sourceGoal==='string'?sourceGoal.slice(0,500):'历史任务（原文范围待核验）';
  const children=authorizedChildren(store,run);
  const runs=[run,...children],runIds=runs.map(row=>row.id);
  const placeholders=runIds.map(()=>'?').join(',');
  const allRequests=store.all(`SELECT q.* FROM requests q JOIN runs r ON r.id=q.run_id
    WHERE r.id IN (${placeholders}) AND q.root_id=r.root_id ORDER BY q.rowid LIMIT ?`,...runIds,limit+1);
  const truncated=allRequests.length>limit;
  const requests=truncated?allRequests.slice(0,limit):allRequests;
  const actions=store.all('SELECT * FROM actions WHERE run_id=? AND conversation_id=? ORDER BY rowid LIMIT ?',run.id,conversationId,limit);
  const artifacts=visibleArtifacts(store,run,children,inScope);
  const decisions=decisionNoticesFor({state:run.state,reason:run.reason,actions,requests});
  const labelledActions=actions.map(action=>({...action,title:Object.hasOwn(actionTitles,action.type)?actionTitles[action.type]:'未识别的操作'}));

  const settled=requests.filter(request=>request.state==='settled');
  const projection=projectRequests(requests,{truncated});
  const totals={requests:projection.calls,settled:settled.length,unknown:projection.unknownCostCount,
    measuredCost:projection.measuredCostEstimate,upperCost:projection.held,
    inputTokens:projection.measuredInputTokens,outputTokens:projection.measuredOutputTokens,
    actions:labelledActions.length,artifacts:artifacts.length};

  const models=[...new Set(settled.map(request=>{try{return parse(request.profile_snapshot||'{}')?.model;}catch{return null;}}).filter(value=>typeof value==='string').map(value=>cell(value)))];
  const section=[];
  section.push(`# 任务账本 · ${cell(goal.split('\n')[0].slice(0,40))||'未命名任务'}`);
  section.push('');
  section.push(`- 会话：${cell(conversation.name)}（${cell(conversationId)}）`);
  section.push(`- 任务：${short(run.id)} · 根任务 ${short(run.root_id)}`);
  section.push(`- 状态：${states[run.state]||run.state}`);
  section.push(`- 开始：${at(run.created_at)} · 最后更新：${at(run.updated_at)}`);
  const returnOrigin=inScope?returnOriginForRun(store,run):null;
  if(returnOrigin?.verified){
    section.push(`- 定稿所用交件：${cell(returnOrigin.roleName)} · ${cell(returnOrigin.filename)} · SHA-256 ${returnOrigin.sha256}`);
  }else if(returnOrigin){
    section.push('- 定稿所用交件的来源记录当前无法核验。');
  }
  if(models.length)section.push(`- 使用过的模型：${models.join('、')}`);
  section.push(`- 导出于：${at(now.toISOString())}${appVersion?` · Iris ${appVersion}`:''}`);
  section.push('');
  section.push('本账本仅含当前任务及可核验授权的直接委派计量；不含其他会话私聊或正文。最多展示256条各类记录，达到上限时并非完整总账。');
  if(children.length)section.push('委派状态：'+children.map(child=>`${short(child.id)} ${states[child.state]??'待核实'}`).join('；'));
  section.push('## 结论');
  section.push('');
  section.push(`共 ${totals.requests} 次模型请求：${projection.measuredRequestCount} 次用量已报，${totals.unknown} 次估价待核实。`);
  section.push('');
  section.push(`${reportedSubtotal(projection)}；已报用量对应估算 ${knownEstimate(projection,requests)}；未核实部分的保守占额 ${heldSummary(projection)}。`);
  section.push('');
  section.push(`已知金额小计 ${knownEstimate(projection,requests)}；估价未知 ${projection.unknownCostCount} 项，异常 ${projection.invalidCount} 项。`);
  section.push(`另有 ${totals.actions} 条操作提议、${totals.artifacts} 份附件。`);
  section.push('');

  section.push('## 请求明细');
  section.push('');
  if(requests.length){
    section.push('| # | 时间 | 模型 | 状态 | 输入 / 输出 token | 估价 / 占额 | 请求 |');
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

  section.push(...(inScope?memoryLines(store,run):['## 记忆','','当前连接范围无法核验，未导出记忆引用。','']));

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
  section.push('这份账本由 Iris 从本机数据库生成，没有联网。费用是按你填写的单价估算的，不是账单；「用量已报」只表示收到用量记录，不等于服务商的最终计费。端点标识不证明账单账户或代理关系。');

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
    WHERE q.period=? ORDER BY q.rowid LIMIT 4097`,period);
  if(rows.length>4096)fail('LEDGER_LIMIT','本月超过4096条模型请求；未生成可能缺项的月账本，请缩小导出范围');
  const validAccounting=!totals.budgetBlocked;
  const pending=rows.filter(row=>requestMeter(row).unknownCost);
  const byConversation=new Map();
  for(const row of rows){
    const entry=byConversation.get(row.conversation_id)??{name:short(row.conversation_id),rows:[]};
    entry.rows.push(row);
    byConversation.set(row.conversation_id,entry);
  }
  const pendingProjection=projectRequests(pending);

  const lines=[];
  lines.push(`# 本月账本 · ${period}`);
  lines.push('');
  lines.push(`- 导出于：${at(now.toISOString())}${appVersion?` · Iris ${appVersion}`:''}`);
  lines.push(`- 模型请求：${totals.calls} 次 · 已报用量对应估算 ${knownEstimate(totals,rows)} · 保守占额 ${yuan(validAccounting?totals.committed:null)}`);
  if(totals.recoveryHold)lines.push(`- 恢复保守占额：${yuan(totals.recoveryHold)}；不是模型请求或已确认账单。`);
  if(totals.dictationCalls)lines.push(`- 听写：${totals.dictationCalls} 次 · 上限估算（含已完成，仍保守占额） ${yuan(totals.dictationCostEstimate)} · 待核实 ${totals.dictationUnknown} 次`);
  lines.push('');
  lines.push(`已知金额小计 ${knownEstimate(totals,rows)}；估价未知 ${totals.unknownCostCount} 项，异常 ${totals.invalidCount} 项。`);
  if(totals.budgetBlocked)lines.push('计量缺少安全上界，新的扣额请求已阻止；待核实不等于免费。');
  lines.push('## 结论');
  lines.push('');
  lines.push(`${reportedSubtotal(totals)}；已报用量对应估算小计 ${knownEstimate(totals,rows)}。`);
  lines.push('');
  lines.push(`仍有 ${pending.length} 项待核实（其中 ${rows.filter(row=>row.state==='unknown').length} 项结果完全未知），保守占额 ${heldSummary(pendingProjection)}；这部分不是账单，占额由同源计量规则核验或重建。`);
  lines.push('');

  lines.push('## 无法确认的请求');
  lines.push('');
  if(pending.length){
    lines.push('| 时间 | 会话 | 状态 | 上限 | 请求 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for(const row of pending){
      lines.push(`| ${cell(at(row.created_at))} | ${short(row.conversation_id)} | ${cell(requestMeter(row).invalid?'计量异常 · 待核实':requestStates[row.state]||row.state)} | ${requestMeter(row).held===null?'安全上界待核实':'≤ '+yuan(requestMeter(row).held)} | ${short(row.id)} |`);
    }
  }else{
    lines.push('本月没有等待回执的模型请求；已确认未发送不等于已收到回执。');
  }
  lines.push('');

  lines.push('## 按会话');
  lines.push('');
  if(byConversation.size){
    lines.push('| 会话 | 用量已报 | 估价待核实 | 已报用量对应估算小计 | 保守占额 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for(const entry of byConversation.values()){
      const projected=projectRequests(entry.rows);
      lines.push(`| ${cell(entry.name)} | ${projected.measuredRequestCount} | ${projected.unknownCostCount} | ${knownEstimate(projected,entry.rows)} | ${heldSummary(projected)} |`);
    }
  }else{
    lines.push('本月没有记录到任何请求。');
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('按月聚合的数字与设置里的「本月本机账本」同源，都来自本机数据库，没有联网。单价是你填写的估算，不代表服务商的最终计费。');

  return {markdown:`${lines.join('\n')}\n`,filename:`Iris月账-${period.replace('-','')}.md`,counts:{period,requests:totals.calls,unknown:pending.length,unresolved:totals.unknown,committed:validAccounting?totals.committed:null,measured:totals.measuredCostEstimate,knownMeasured:totals.knownMeasuredCostEstimate,unknownCostCount:totals.unknownCostCount,budgetBlocked:totals.budgetBlocked}};
}
