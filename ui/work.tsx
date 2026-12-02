import React, {useEffect, useRef, useState} from 'react';
import {api, command, stateName} from './api';
import {Avatar, Dialog, ErrorText, Icon} from './components';
import {usageMoney} from './usage-view';
import './work.css';

export type WorkArtifact = {id: string; filename: string; current: boolean; reason?: string};
export type WorkParticipant = {name: string; avatar?: number};
export type WorkSummary = {
  runId: string;
  goal: string;
  state: string;
  revision: number;
  previousRunId?: string | null;
  artifacts: WorkArtifact[];
  participants: WorkParticipant[];
  needsRevision: boolean;
  unconfirmedRemote?: boolean;
  stagedRevision?:{changes:string;savedAt:string};
};
type MemoryPreview = {id: string; body?: string; revision?: number; previousRevision?: number; state: string; sourceId?: string};
type RecoveryReceipt={id:string;tool:string;state:'returned'|'error'|'unknown'|'not_sent'|'denied'|'unverified';host?:string;text?:string};
type RecoveryReview={complete:boolean;revoked:number;saved:number;settled:number;unknown:number;heldMicroYuan:number;notSent:number;remote:RecoveryReceipt[];omitted:number};
type RevisionPreview = {
  recovery?:RecoveryReview;
  originalAttachment?: {filename:string;text:string}|null;
  sourceIntegrity?:boolean;
  active?:boolean;
  pendingActions?:Array<{id:string;type:string}>;
  executionReady?:boolean;
  unconfirmedRemote?:boolean;
  connection?:{model:string;host:string}|null;
  draft?:{state:string;changes:string;sourceFingerprint:string};
  fingerprint: string;
  goal: string;
  previousRunId?: string | null;
  memories: MemoryPreview[];
  prices?:Array<{id:string;state:string;item?:string;amount?:number;currency?:string;revision?:number}>;
  artifacts: WorkArtifact[];
  reason?: string;
};
type Props = {
  work?: WorkSummary | null;
  onOpenArtifact: (id: string) => void;
  onOpenExecution: (id: string) => void;
  outcome?: {reason?: string; decisionNotes?: {text?: string}[]};
  onChanged: () => void | Promise<void>;
  onConfigure?:()=>void;
};

const terminalStates = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const droppedStates = new Set(['deleted', 'forgotten', 'revoked', 'suppressed', 'missing', 'dropped', 'removed']);
const updatedStates = new Set(['changed', 'corrected', 'updated']);
const currentStates = new Set(['active', 'current', 'retained', 'unchanged']);
function memoryDisposition(memory: MemoryPreview) {
  if (droppedStates.has(memory.state)) return 'dropped';
  if (updatedStates.has(memory.state)) return 'updated';
  if (currentStates.has(memory.state)) return 'current';
  return 'unverified';
}

/** One conversation-bound work thread. This component never starts or resumes work by observation. */
export function WorkContinuity({work, onOpenArtifact, onOpenExecution, outcome, onChanged,onConfigure}: Props) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const [notice, setNotice] = useState('');
  // Keep the command identity across closing/reopening the review after an uncertain IPC response.
  const submissionIds = useRef(new Map<string, string>());
  useEffect(() => {setReviewOpen(false); setNotice('');}, [work?.runId]);
  if (!work) return null;
  const artifacts = work.artifacts ?? [];
  const staleCount = artifacts.filter(a => !a.current).length;
  const status = work.state==='completed'&&work.needsRevision ? '资料已变化' : stateName[work.state] ?? '状态待核对';
  return <section className="work-continuity" aria-label="当前任务">
    <header className="work-thread-heading">
      <div className="work-thread-meta">
        <span className={'work-state' + (work.needsRevision ? ' needs-review' : '')}>{status}</span>
        <span>第 {work.revision} 版</span>
        {work.previousRunId && <span>接续修订</span>}
      </div>
      <button type="button" className="work-revise" onClick={() => {setNotice(''); setReviewOpen(true);}}>{work.stagedRevision?'继续已存修订':terminalStates.has(work.state)?'按修正继续':'调整这次任务'}<Icon name="arrow" size={15}/></button>
    </header>
    {work.stagedRevision&&<p className="local-revision" role="status">修订已存本机 · 尚未开始<span>{work.stagedRevision.changes}</span></p>}<h2 className="work-goal">{work.goal}</h2>
    {outcome && <div className="outcome work-outcome"><span>{outcome.decisionNotes?.[0]?.text || (work.unconfirmedRemote ? '上次远程调用缺少完整回执，可能已经执行。' : outcome.reason || '这次工作已结束。')}</span><button type="button" className="record-link" onClick={() => onOpenExecution(work.runId)}>执行记录<Icon name="chevron" size={13}/></button></div>}
    {!!work.participants?.length && <ul className="work-participants" aria-label="参与者">
      {work.participants.map((person, index) => <li key={person.name + ':' + index}>
        <Avatar name={person.name} seed={person.avatar ?? (person.name === 'Iris' ? 0 : 1)} size={21}/>
        <span>{person.name}</span>
      </li>)}
    </ul>}
    {work.needsRevision && <p className="work-change-note">本次任务使用的资料有了变化。{staleCount ? '下列旧成果已标明，仍可查看。' : '继续前请核对最新资料。'}</p>}
    {!!artifacts.length && <ul className="work-artifacts" aria-label="任务成果">
      {artifacts.map(artifact => <li key={artifact.id} className={artifact.current ? 'is-current' : 'is-outdated'}>
        <button type="button" onClick={() => onOpenArtifact(artifact.id)} aria-label={(artifact.current ? '打开成果：' : '查看旧成果：') + artifact.filename}>
          <Icon name="file" size={19}/>
          <span className="work-artifact-copy"><strong>{artifact.filename}</strong>
            <small>{artifact.current ? '当前成果' : '旧版本 · ' + (artifact.reason || '所依据的资料已变化')}</small>
          </span>
          <Icon name="chevron" size={15}/>
        </button>
      </li>)}
    </ul>}
    {notice && <p className="work-notice" role="status">{notice}</p>}
    {reviewOpen && <RevisionReview key={work.runId} work={work} submissionIds={submissionIds.current}
      close={() => setReviewOpen(false)}
      configure={onConfigure}
      submitted={staged => {
        setReviewOpen(false);
        setNotice(staged?'修订已保存在本机，连接模型后仍需核对并主动开始。':'已建立新的执行版本，旧请求没有重发。');
        void Promise.resolve().then(onChanged).catch(() => setNotice('新的执行版本已建立，界面尚未刷新。请稍后重新查看任务。'));
      }}/>}
  </section>;
}

function RevisionReview({work, close, submitted, submissionIds,configure}: {
  work: WorkSummary;
  close: () => void;
  submitted: (staged?:boolean) => void;
  configure?:()=>void;
  submissionIds: Map<string, string>;
}) {
  const [preview, setPreview] = useState<RevisionPreview | null>(null);
  const [changes, setChanges] = useState('');
  const [receiptIds,setReceiptIds]=useState<string[]>([]);
  const submitLock=useRef(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true), sequence = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null),edited=useRef(false);
  const load = async () => {
    const seq = ++sequence.current;
    setLoading(true); setError(''); setPreview(null);setReceiptIds([]);
    try {
      const next = await api<RevisionPreview>('work.preview', {runId: work.runId});
      if (mounted.current && seq === sequence.current) {
        if (!next || typeof next.fingerprint !== 'string' || !next.fingerprint || !Array.isArray(next.memories) || !Array.isArray(next.artifacts)) {
          throw new Error('任务资料尚未核验，请刷新后重试。');
        }
        setPreview(next);if(!edited.current&&next.draft?.state==='active')setChanges(next.draft.changes);
      }
    } catch (e) {
      if (mounted.current && seq === sequence.current) setError((e as Error).message || '无法核对这次任务。');
    } finally {
      if (mounted.current && seq === sequence.current) setLoading(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    input.current?.focus();
    void load();
    return () => {mounted.current = false; sequence.current++;};
  }, [work.runId]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!preview || loading || submitting || submitLock.current || !changes.trim()) {input.current?.focus(); return;}
    const eligible=new Set((preview.recovery?.remote??[]).filter(r=>['returned','error'].includes(r.state)&&typeof r.text==='string').map(r=>r.id));
    const selected=[...new Set(receiptIds)].filter(id=>eligible.has(id)).sort();
    const payload = {runId: work.runId, changes: changes.trim(), previewFingerprint: preview.fingerprint,...(preview.executionReady&&selected.length?{receiptIds:selected}:{})};
    const signature = JSON.stringify(payload);
    let commandId = submissionIds.get(signature);
    if (!commandId) {commandId = crypto.randomUUID(); submissionIds.set(signature, commandId);}
    submitLock.current=true;setSubmitting(true); setError('');
    try {
      await command(preview.executionReady?'work.revise':'work.stage', payload, (preview.executionReady?'execute:':'stage:')+commandId);
      if (mounted.current) submitted(!preview.executionReady);
    } catch (e) {
      if (mounted.current){setReceiptIds([]);setError((e as Error).message || '尚未确认新的执行版本；修正内容仍保留。');if((e as any).code==='CONNECTION_REQUIRED')setPreview(current=>current?{...current,executionReady:false}:current);}
    } finally {
      submitLock.current=false;
      if (mounted.current) setSubmitting(false);
    }
  };
  const memories = preview?.memories ?? [];
  const visibleMemories = memories.filter(memory => memoryDisposition(memory) !== 'dropped');
  const droppedCount = memories.length - visibleMemories.length;
  return <Dialog title="按修正继续" close={close} busy={submitting} className="work-review-dialog">
    <form onSubmit={event => void submit(event)}>
      <div className="work-review-original"><span>原任务 · 第 {work.revision} 版</span><p>{preview?.goal || work.goal}</p></div>
      <label className="work-changes-label" htmlFor="work-revision-changes">本次修正</label>
      <textarea ref={input} id="work-revision-changes" rows={4} maxLength={2000} value={changes}
        disabled={submitting} onChange={event => {edited.current=true;setChanges(event.target.value);}} placeholder="调整目标、条件或交付内容…" required/>
      {preview?.originalAttachment&&<details className="work-original-attachment" open><summary>继续使用的原始文本 · {preview.originalAttachment.filename}</summary><pre>{preview.originalAttachment.text}</pre></details>}{preview?.sourceIntegrity===false&&<ErrorText>原始资料已改变，请重新选择资料开启任务。</ErrorText>}<div className="work-review-evidence-heading"><h3>继续前核对</h3>
        <button type="button" disabled={loading || submitting} onClick={() => void load()}>刷新资料</button>
      </div>
      {loading && <p role="status" className="work-preview-status">正在核对最新资料…</p>}
      {preview?.executionReady&&preview.connection&&<p className="revision-target">本次接收模型 <strong>{preview.connection.model}</strong><span>{preview.connection.host}</span></p>}{preview?.executionReady===false&&<p className="local-revision">模型未连接。可以先保存修订；保存和设置连接都不会启动模型请求。</p>}{preview?.draft&&preview.draft.sourceFingerprint!==preview.fingerprint&&<p className="work-review-reason">保存后资料或连接已变化，请核对本次范围。</p>}{preview && <div className="work-review-evidence">
        {preview.unconfirmedRemote ? <p className="uncertain-effect">上次远程调用可能已执行，也可能已计费。请先核对远端记录，再决定是否开始新版本。</p> : preview.reason && <p className="work-review-reason">{preview.reason}</p>}
        {preview.recovery&&<RecoveryCheck recovery={preview.recovery} selected={receiptIds} disabled={submitting||!preview.executionReady} toggle={id=>setReceiptIds(ids=>ids.includes(id)?ids.filter(x=>x!==id):ids.length<3?[...ids,id]:ids)}/>}
        {!!visibleMemories.length && <ul className="work-memory-list" aria-label="这次可用的记忆">
          {visibleMemories.map(memory => {
            const disposition = memoryDisposition(memory);
            return <li key={memory.id}>
              <span className={'work-memory-state ' + disposition}>{disposition === 'updated' ? '已更新' : disposition === 'current' ? '当前记录' : '待核验'}</span>
              <p>{memory.body || '记录内容暂不可用'}</p>
              {typeof memory.revision === 'number' && <small>{disposition === 'updated' && typeof memory.previousRevision === 'number' ? '原第 ' + memory.previousRevision + ' 版 → ' : ''}第 {memory.revision} 版</small>}
            </li>;
          })}
        </ul>}
        {!!preview.prices?.length&&<ul className="work-memory-list" aria-label="这次使用的历史价格">{preview.prices.map(p=><li key={p.id}>{p.state==='deleted'?'已撤回，不再共享':<><span className="work-memory-state">历史价格 · 第 {p.revision} 版</span><p>{p.item} · {p.amount} {p.currency}</p></>}</li>)}</ul>}
        {droppedCount > 0 && <p className="work-dropped-note">{droppedCount} 条记忆已撤回或不可用，不再共享。</p>}
        {!memories.length && <p className="work-preview-status">这次没有可沿用的记忆记录。</p>}
        {!!preview.artifacts.length && <details className="work-previous-artifacts"><summary>已有成果 · {preview.artifacts.length} 份</summary>
          <ul>{preview.artifacts.map(artifact => <li key={artifact.id}><span>{artifact.filename}</span><small>{artifact.current ? '来源仍有效' : '待更新 · ' + (artifact.reason || '依据已变化')}</small></li>)}</ul>
        </details>}
      </div>}
      <ErrorText>{error}</ErrorText>
      <p className="work-revision-boundary">{preview?.executionReady===false?'仅保存本机修订，不建立新版本、不改变旧成果。连接后仍需再次核对并主动开始。':preview?.active?'确认后停止旧版剩余执行并撤销其待审批内容；已发送请求费用可能未知。随后建立新版本，旧成果保留为历史。':'确认后建立新的执行版本。旧请求不会自动重发，旧成果仍保留为历史。'}</p>
      <footer className="work-review-actions">{configure&&preview?.executionReady===false&&<button type="button" disabled={loading||submitting||!changes.trim()} onClick={async()=>{setSubmitting(true);setError('');try{await command('work.stage',{runId:work.runId,changes:changes.trim(),previewFingerprint:preview.fingerprint});submitted(true);configure();}catch(e){setError((e as Error).message);}finally{setSubmitting(false);}}}>保存并连接模型</button>}<button type="button" disabled={submitting} onClick={close}>暂不继续</button>
        <button type="submit" className="primary" disabled={!preview || loading || submitting || !changes.trim()}>{submitting ? '正在保存…' : preview?.executionReady===false?'仅保存修订':preview?.active?'停止旧版并继续':'确认并继续'}</button>
      </footer>
    </form>
  </Dialog>;
}

export function ActiveWorkRevision({work,close,onChanged,onConfigure}:{work:WorkSummary;close:()=>void;onChanged:()=>void|Promise<void>;onConfigure?:()=>void}){const ids=useRef(new Map<string,string>());return <RevisionReview work={work} submissionIds={ids.current} configure={onConfigure} close={close} submitted={()=>{close();void onChanged();}}/>;}

function RecoveryCheck({recovery:r,selected,disabled,toggle}:{recovery:RecoveryReview;selected:string[];disabled:boolean;toggle:(id:string)=>void}) {
  const labels:Record<RecoveryReceipt['state'],string>={returned:'已返回',error:'返回错误',unknown:'结果未知',not_sent:'确认未发送',denied:'已拒绝',unverified:'待核实'};
  const heldEstimate = typeof r.heldMicroYuan === 'number' && Number.isFinite(r.heldMicroYuan) && r.heldMicroYuan >= 0
    ? usageMoney(Math.round(r.heldMicroYuan))
    : '待核实';
  return <section className="work-recovery" aria-label="恢复核对"><h3>恢复核对</h3>
    <p className="work-recovery-counts">已撤销批准 {r.revoked} 项 · 已存成果 {r.saved} 份 · 确认未发送 {r.notSent} 次</p>
    <p className="work-recovery-counts">模型请求：已报用量 {r.settled} 次 · 待核实 {r.unknown} 次 · 保守占额 {heldEstimate}</p>
    <p className="work-recovery-note">已返回和结果未知的旧工具调用都不会重发。本次最多可附上三份回执原文。</p>
    {(!r.complete||r.omitted>0)&&<p className="work-recovery-note">恢复记录未完整展示{r.omitted>0?' · 另有 '+r.omitted+' 项未展示':''}。</p>}
    {!!r.remote.length&&<ul className="work-recovery-receipts">{r.remote.map((receipt,index)=>{
      const selectable=['returned','error'].includes(receipt.state)&&typeof receipt.text==='string';
      return <li key={receipt.id+':'+index}><div className="work-recovery-receipt-heading"><strong>{receipt.tool}</strong><span>{labels[receipt.state]}</span></div>
        {receipt.host&&<small>{receipt.host}</small>}
        {typeof receipt.text==='string'&&<details><summary>查看历史回执原文</summary><pre>{receipt.text}</pre></details>}
        {selectable?<label className="work-receipt-choice"><input type="checkbox" checked={selected.includes(receipt.id)} disabled={disabled||(!selected.includes(receipt.id)&&selected.length>=3)} onChange={()=>toggle(receipt.id)}/>将此原文带入本次任务</label>:<p className="work-recovery-note">{receipt.state==='unknown'?'没有可核验回执，请先核对远端记录。':'此记录不能作为本次回执原文使用。'}</p>}
      </li>;
    })}</ul>}
  </section>;
}
