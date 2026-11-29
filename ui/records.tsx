import React, {useEffect, useState, useRef} from 'react';
import {api, command, Row, stateName} from './api';
import {Dialog, ErrorText, Icon} from './components';

export type RecordSelection = {kind:'reply'|'memory'|'task'; id:string; cid:string};
const when = (value?:string) => value ? new Date(value).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
const timeOnly = (value:string) => new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
const states: Record<string,string> = {current:'当前记录',updated:'已有更正',withdrawn:'已撤回，仍可查',unknown:'版本待核实'};
const operations: Record<string,string> = {pending:'等待确认', approved:'已执行', denied:'已拒绝',
  revoked:'授权失效 · 未执行', approved_remote:'已批准 · 等待发送', remote_not_sent:'已批准 · 未发送',
  remote_claimed:'已发起 · 等待回执', remote_unknown:'结果未知'};
const requests: Record<string,string> = {claimed:'等待回执',reserved:'已预留',not_sent:'未发送',unknown:'用量未知'};

export function MemorySlip({message,onOpen}:{message:Row;onOpen:()=>void}) {
  const state = message.memoryState ?? 'unknown';
  return <button type="button" className={'memory-slip '+state} onClick={onOpen}
    aria-label={'查看记忆记录 · '+(state==='withdrawn'?'已撤回，仍可查':message.attachment.body)}>
    <span className="slip-mark"><Icon name="memory" size={17}/></span>
    <span className="slip-content"><small>{states[state]}{message.recordedRevision?' · 第 '+message.recordedRevision+' 版':''}</small>
      <strong>{state==='withdrawn'?'这条记忆已撤回，原聊天仍可查':message.attachment.body}</strong></span>
    <Icon name="chevron" size={14}/>
  </button>;
}

export function ConversationRecord({selection,revision,close,changed}:{selection:RecordSelection;
  revision?:string;close:()=>void;changed:()=>Promise<void>}) {
  const [record,setRecord]=useState<Row|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [editing,setEditing]=useState<{body:string;revision:number}|null>(null),[notice,setNotice]=useState('');
  const [reload,setReload]=useState(0);
  const commandKey=useRef({signature:'',id:''});
  useEffect(()=>{
    let active=true;
    const load= selection.kind==='task'
      ? api('task.record',{conversationId:selection.cid,runId:selection.id})
      : api('message.record',{conversationId:selection.cid,messageId:selection.id});
    void load.then(value=>{if(active) setRecord(value);}).catch(e=>{if(active){setRecord(null);setError(e.message);}});
    return ()=>{active=false;};
  },[selection.id,selection.cid,selection.kind,revision,reload]);
  const title=selection.kind==='task'?'执行记录':selection.kind==='memory'?'记忆记录':'回复依据';
  const stale=!!editing && record?.current?.revision!==editing.revision;
  const edit=()=>{setError('');setNotice('');setEditing({body:record!.current.body,revision:record!.current.revision});};
  const save=async(event:React.FormEvent)=>{
    event.preventDefault();
    if (!record?.editable || !editing || busy || stale || !editing.body.trim()) return;
    const payload={conversationId:selection.cid,receiptId:selection.id,expectedRevision:editing.revision,body:editing.body.trim()};
    const signature=JSON.stringify(payload);
    if(commandKey.current.signature!==signature) commandKey.current={signature,id:crypto.randomUUID()};
    setBusy(true);setError('');
    try {
      const result=await command('memory.correct',payload,commandKey.current.id);
      setEditing(null);setNotice('更正已存本机 · 第 '+result.revision+' 版');
      await changed();setReload(v=>v+1);
    } catch(e){setError((e as Error).message);setReload(v=>v+1);}
    finally{setBusy(false);}
  };
  return <Dialog title={title} close={close} busy={busy} className="record-dialog">
    {record&&<div className="record-sheet">
      <div className="record-dateline"><span>{record.actor||'本机记录'}</span><time>{when(record.at)}</time></div>
      {record.kind==='reply'&&<>
        <section><h3>生成这条回复的模型</h3><p className="record-model">{record.model?.model??'原模型未记录'}</p>
          {record.model&&<small>{record.model.host}</small>}
          <p className="record-caption">{record.usage?'服务已报用量 · 输入 '+record.usage.input+' / 输出 '+record.usage.output+' token':'这次请求的实际用量未确认'}</p></section>
        {record.input&&<section><details><summary>本次任务原话</summary><blockquote>{record.input}{record.inputTruncated?'…':''}</blockquote></details></section>}
        <section><h3>这次请求关联的记忆</h3>
          {!record.contextRecorded?<p>没有可核验的上下文记录。</p>:<>
            {record.facts.length===0&&!record.restrictedCount&&<p>这次没有记录到记忆引用。</p>}
            {record.facts.map((fact:Row,i:number)=><div className={'record-fact '+fact.state} key={i}>
              <small>{fact.revision?'当时第 '+fact.revision+' 版':'当时版本未知'} · {states[fact.state]}</small>
              {fact.body?<p>{fact.body}</p>:<p>{fact.state==='withdrawn'?'这条记忆已撤回，原聊天仍可查。':'当时的原文无法核验。'}</p>}
              {fact.state==='updated'&&<p className="record-current">现为第 {fact.currentRevision} 版 · {fact.currentBody}</p>}
            </div>)}
            {!!record.restrictedCount&&<p>接收了 {record.restrictedCount} 条记忆引用。获准共享的内容可在本次交办中查看。</p>}
            {!!record.omitted&&<small>另有 {record.omitted} 条引用。</small>}
          </>}</section>
      </>}
      {record.kind==='memory'&&<>
        {record.state==='updated'&&record.recorded&&<section className="past-version"><h3>当时保存 · 第 {record.recorded.revision} 版</h3>
          <p>{record.recorded.body}</p><details><summary>当时的原话</summary><blockquote>{record.recorded.source}</blockquote></details></section>}
        <section><h3>{record.current.state==='active'?'当前记录 · 第 '+record.current.revision+' 版':states[record.state]}</h3>
          {record.current.state==='active'?<><p className="record-value">{record.current.body}</p>
            <details><summary>查看来源原话</summary><blockquote>{record.current.source}</blockquote><small>{when(record.current.at)}</small></details></>
            :<p>{record.state==='withdrawn'?'后续请求不再使用这条记忆。':'这条记忆的来源无法核验。'}</p>}
          {record.state==='unknown'&&record.current.state==='active'&&<p className="record-caption">本条历史回执与来源的对应关系无法核验。</p>}
        </section>
        {editing?<form className="memory-edit" onSubmit={save}>
          <label htmlFor="fact-edit">更正内容</label>
          <textarea id="fact-edit" autoFocus value={editing.body} maxLength={2000} rows={3} disabled={busy}
            onChange={e=>setEditing({...editing,body:e.target.value})}/>
          <p className="record-caption">保存后，使用旧记录的任务将停止，旧成果保留为历史。更正只写入本机。</p>
          {stale&&record.editable&&<button type="button" onClick={()=>setEditing({...editing,revision:record.current.revision})}>已核对第 {record.current.revision} 版，保留我的修改</button>}
          <footer><button type="button" disabled={busy} onClick={()=>setEditing(null)}>取消</button>
            <button type="submit" className="primary" disabled={!record.editable||busy||stale||!editing.body.trim()||editing.body.trim()===record.current.body}>保存更正</button></footer>
        </form>:record.editable&&<footer><button className="record-edit" onClick={edit}><Icon name="edit" size={15}/>更正这条记忆</button></footer>}
      </>}
      {record.kind==='task'&&<><section><h3>{stateName[record.state]??'状态待核实'}</h3><p className="task-record-goal">{record.goal}</p>
        {record.decisionNotes?.map((note:Row)=><p className="uncertain-effect" key={note.key}>{note.text}</p>)}</section>
        <section><h3>操作与授权</h3>{!record.actions.length&&<p>没有已登记的操作提议。</p>}
          {record.actions.map((a:Row,i:number)=><div className="record-action" key={i}><time>{timeOnly(a.at)}</time>
            <div><strong>{a.title}{a.tool?' · '+a.tool:''}</strong><span>{a.external&&a.state==='approved'?(a.remoteError?'远端已返回错误':'已收到远端回执'):operations[a.state]??'状态待核实'}</span>
            {a.state==='remote_unknown'&&<p className="uncertain-effect">本机没有收到完整回执。远端可能已经执行，请先核对远端记录。Iris 不会自动重发。</p>}</div></div>)}</section>
        <section><h3>模型请求</h3>{record.requests.map((q:Row,i:number)=><div className="record-request" key={i}><span>{q.model??'原模型未记录'}</span><small>{q.tokens!==null?q.tokens+' token':requests[q.state]??'待核实'}</small></div>)}
          {!record.requests.length&&<p>没有模型请求记录。</p>}{record.truncated&&<small>这里只显示最早的 64 条记录。</small>}</section></>}
    </div>}
    {!record&&!error&&<p role="status">正在读本机记录…</p>}
    <ErrorText>{error}</ErrorText>{notice&&<p role="status" className="record-notice">{notice}</p>}
  </Dialog>;
}
