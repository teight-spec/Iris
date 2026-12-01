import {usageCount,measuredNumber,RequestMeterDetails} from './usage-view';
import React, {useEffect, useLayoutEffect, useState, useRef} from 'react';
import {api, command, Row, stateName} from './api';
import {Dialog, ErrorText, Icon} from './components';

export type RecordSelection = {kind:'reply'|'memory'|'task'; id:string; cid:string};
const when = (value?:string) => value ? new Date(value).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
const timeOnly = (value:string) => new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
const states: Record<string,string> = {current:'当前记录',updated:'已有更正',withdrawn:'已撤回，仍可查',unknown:'版本待核实'};
const operations: Record<string,string> = {pending:'等待确认', approved:'已执行', denied:'已拒绝',
  revoked:'授权失效 · 未执行', approved_remote:'已批准 · 等待发送', remote_preparing:'正在连接 · 工具调用尚未发出', remote_not_sent:'已批准 · 未发送',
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

type RecordProps = {selection:RecordSelection; revision?:string; close:()=>void; changed:()=>Promise<void>};

export function ConversationRecord({selection,revision,close,changed}:RecordProps) {
  const [receipt,setReceipt]=useState<string|null>(null),[busy,setBusy]=useState(false);
  const originIndex=useRef<number|null>(null);
  const active:RecordSelection=receipt ? {cid:selection.cid,kind:'memory',id:receipt} : selection;
  const title=active.kind==='task'?'执行记录':active.kind==='memory'?'记忆记录':'回复依据';
  const back=()=>setReceipt(null);
  return <Dialog title={title} close={receipt?back:close} busy={busy} className="record-dialog">
    <RecordContents key={active.id} selection={active} revision={revision} changed={changed}
      busy={busy} setBusy={setBusy} back={receipt?back:undefined} originIndex={originIndex.current}
      inspect={(id,index)=>{originIndex.current=index;setReceipt(id);}}/>
  </Dialog>;
}

type ReviewProps = Omit<RecordProps,'close'> & {busy:boolean;setBusy:(value:boolean)=>void;
  back?:()=>void; originIndex:number|null; inspect:(receiptId:string,index:number)=>void};

function RecordContents({selection,revision,changed,busy,setBusy,back,originIndex,inspect}:ReviewProps) {
  const [record,setRecord]=useState<Row|null>(null),[error,setError]=useState('');
  const [withdrawal,setWithdrawal]=useState<{body:string;revision:number;fingerprint:string}|null>(null);
  const firstFocus=useRef(false),backControl=useRef<HTMLButtonElement>(null),factOrigin=useRef<HTMLDivElement>(null);
  const withdrawControl=useRef<HTMLButtonElement>(null), resultNotice=useRef<HTMLParagraphElement>(null);
  const [editing,setEditing]=useState<{body:string;revision:number}|null>(null),[notice,setNotice]=useState('');
  const [reload,setReload]=useState(0),[ledgerNotice,setLedgerNotice]=useState('');
  const commandKey=useRef({signature:'',id:''});
  useEffect(()=>{
    let active=true;
    const load= selection.kind==='task'
      ? api('task.record',{conversationId:selection.cid,runId:selection.id})
      : api('message.record',{conversationId:selection.cid,messageId:selection.id});
    void load.then(value=>{if(active) setRecord(value);}).catch(e=>{if(active){setRecord(null);setError(e.message);}});
    return ()=>{active=false;};
  },[selection.id,selection.cid,selection.kind,revision,reload]);
  useLayoutEffect(()=>{
    if(!record || firstFocus.current)return;
    firstFocus.current=true;
    if(back)backControl.current?.focus();
    else if(originIndex!==null){
      const origin=factOrigin.current;
      (origin?.querySelector('button')??origin)?.focus();
    }
  },[record,back,originIndex]);
  useEffect(()=>{if(notice)resultNotice.current?.focus();},[notice]);
  const withdrawalStale=!!withdrawal && withdrawal.fingerprint!==record?.withdrawalFingerprint;
  const beginWithdrawal=()=>{
    if(!record?.editable || !record.withdrawalFingerprint)return;
    setError('');setNotice('');
    setWithdrawal({body:record.current.body,revision:record.current.revision,fingerprint:record.withdrawalFingerprint});
  };
  const cancelWithdrawal=()=>{
    setWithdrawal(null);setError('');
    requestAnimationFrame(()=>withdrawControl.current?.focus());
  };
  const confirmWithdrawal=async()=>{
    if(!withdrawal || withdrawalStale || busy || !record?.editable)return;
    const payload={conversationId:selection.cid,receiptId:selection.id,expectedRevision:withdrawal.revision,reviewFingerprint:withdrawal.fingerprint};
    const signature=JSON.stringify(payload);
    if(commandKey.current.signature!==signature)commandKey.current={signature,id:crypto.randomUUID()};
    setBusy(true);setError('');
    try{
      await command('memory.withdraw',payload,commandKey.current.id);
      setWithdrawal(null);setRecord(null);setNotice('记忆已撤回');
      await changed();setReload(v=>v+1);
    }catch(e){setError((e as Error).message);setReload(v=>v+1);}
    finally{setBusy(false);}
  };
  const priceContext=selection.cid==='prices'&&record?.priceContext===true;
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
  const exportLedger=async()=>{
    setBusy(true);setError('');setLedgerNotice('');
    try{
      const result=await api('ledger.save',{conversationId:selection.cid,runId:selection.id});
      setLedgerNotice(result.cancelled?'已取消保存':`已保存 ${result.filename} · ${result.requests} 次请求，其中 ${result.unknown} 项待核实`);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  };
  return <>
    {back&&<button type="button" className="record-back" ref={backControl} disabled={busy} onClick={back}>返回回复依据</button>}
    {record&&<div className="record-sheet">
      <div className="record-dateline"><span>{record.actor||'本机记录'}</span><time>{when(record.at)}</time></div>
      {record.kind==='reply'&&<>
        {priceContext&&<PriceLookupEvidence lookups={record.priceLookups}/>}
        {(record.handoffCount||record.historyLimited)&&<section aria-label="本次会话上下文">
          <h3>本次会话上下文</h3>
          {record.handoffCount>0&&<p>组装请求时带入了你选的 {record.handoffCount} 条原话。</p>}
          {record.historyLimited&&<p>输入预算有限，较早的部分对话已省略。</p>}
        </section>}
        <section>{priceContext?<details><summary>模型与用量</summary><ReplyModelDetails record={record}/></details>:<ReplyModelDetails record={record}/>}</section>
        {record.input&&<section><details><summary>本次任务原话</summary><blockquote>{record.input}{record.inputTruncated?'…':''}</blockquote></details></section>}
        {!priceContext&&<>
        <section><h3>这次请求关联的记忆</h3>
          {!record.contextRecorded?<p>没有可核验的上下文记录。</p>:<>
            {record.facts.length===0&&!record.restrictedCount&&<p>这次没有记录到记忆引用。</p>}
            {record.facts.map((fact:Row,i:number)=><div className={'record-fact '+fact.state} key={i}
              ref={i===originIndex?factOrigin:undefined} tabIndex={-1}>
              <small>{fact.revision?'当时第 '+fact.revision+' 版':'当时版本未知'} · {states[fact.state]}</small>
              {fact.body?<p>{fact.body}</p>:<p>{fact.state==='withdrawn'?'这条记忆已撤回，原聊天仍可查。':'当时的原文无法核验。'}</p>}
              {fact.state==='updated'&&<p className="record-current">现为第 {fact.currentRevision} 版 · {fact.currentBody}</p>}
              {selection.cid==='iris'&&fact.receiptId&&<button type="button" className="record-citation"
                aria-label={'核对记忆 · '+fact.body} onClick={()=>inspect(fact.receiptId,i)}>核对记忆<Icon name="chevron" size={13}/></button>}
            </div>)}
            {!!record.restrictedCount&&<p>接收了 {record.restrictedCount} 条记忆引用。获准共享的内容可在本次交办中查看。</p>}
            {!!record.omitted&&<small>另有 {record.omitted} 条引用。</small>}
          </>}</section>
        </>}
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
        </form>:withdrawal?<section className="withdraw-review" aria-label="撤回确认">
          <h3>撤回第 {withdrawal.revision} 版记忆？</h3><blockquote>{withdrawal.body}</blockquote>
          <p>本会话和引用过这条记忆的会话将停止未完成的工作，待批准操作会失效。原聊天和已交付文件仍可查看。</p>
          {withdrawalStale&&<p role="status">记录已有变化，请返回核对当前版本。</p>}
          <footer><button type="button" autoFocus disabled={busy} onClick={cancelWithdrawal}>取消撤回</button>
            <button type="button" className="primary" disabled={busy||withdrawalStale} onClick={()=>void confirmWithdrawal()}>确认撤回</button></footer>
        </section>:record.editable&&<footer className="memory-controls">
          <button type="button" ref={withdrawControl} disabled={busy} onClick={beginWithdrawal}>撤回这条记忆</button>
          <button type="button" className="record-edit" disabled={busy} onClick={edit}><Icon name="edit" size={15}/>更正这条记忆</button></footer>}
      </>}
      {record.kind==='task'&&<><section><h3>{stateName[record.state]??'状态待核实'}</h3><p className="task-record-goal">{record.goal}</p>
        {record.decisionNotes?.map((note:Row)=><p className="uncertain-effect" key={note.key}>{note.text}</p>)}</section>
        <section><h3>操作与授权</h3>{!record.actions.length&&<p>没有已登记的操作提议。</p>}
          {record.actions.map((a:Row,i:number)=><div className="record-action" key={i}><time>{timeOnly(a.at)}</time>
            <div><strong>{a.title}{a.tool?' · '+a.tool:''}</strong><span>{a.external&&a.state==='approved'?(a.remoteError?'远端已返回错误':'已收到远端回执'):operations[a.state]??'状态待核实'}</span>
            {a.state==='remote_unknown'&&<p className="uncertain-effect">本机没有收到完整回执。远端可能已经执行，请先核对远端记录。Iris 不会自动重发。</p>}</div></div>)}</section>
        <section><h3>模型请求</h3>{record.requests.map((q:Row,i:number)=><div className="record-request" key={i}><span>{q.model??'原模型未记录'}</span><div><small>{measuredNumber(q.tokens)?usageCount(q.tokens)+' token':requests[q.state]??'待核实'}</small><RequestMeterDetails meter={q.meter}/></div></div>)}
          {!record.requests.length&&<p>没有模型请求记录。</p>}{record.truncated&&<small>这里只显示最早的 64 条记录。</small>}</section>
        <footer className="record-ledger"><button type="button" disabled={busy} onClick={()=>void exportLedger()}><Icon name="file" size={15}/>导出任务账本</button><small>包含本任务及经核验委派的子任务请求，金额按请求保存的单价估算，不是实际账单。</small>
          <small>导出本会话操作、可见成果和记忆版本引用，不包含记忆正文。只写入你选择的文件。</small>
          {ledgerNotice&&<small role="status">{ledgerNotice}</small>}</footer></>}
    </div>}
    {!record&&!error&&<p role="status">正在读本机记录…</p>}
    <ErrorText>{error}</ErrorText>{notice&&<p role="status" tabIndex={-1} ref={resultNotice} className="record-notice">{notice}</p>}
  </>;
}

function ReplyModelDetails({record}:{record:Row}) {
  return <><h3>生成这条回复的模型</h3><p className="record-model">{record.model?.model??'原模型未记录'}</p>
    {record.model&&<small>{record.model.host}</small>}
    <p className="record-caption">{record.usage?'服务已报用量 · 输入 '+usageCount(record.usage.input)+' / 输出 '+usageCount(record.usage.output)+' token':'这次请求的实际用量未确认'}</p><CacheUsage cache={record.usage?.cache} show={record.model?.protocol==='deepseek-flash'||record.usage?.cache!=null}/></>;
}

type PriceEvidenceValue = {
  item?:string; brand?:string|null; spec?:string|null; amount_minor?:number; currency?:string;
  date?:string|null; quantity?:number|null; unit?:string|null; channel?:string|null; quantityKnown?:boolean;
};
type PriceEvidenceItem = {
  state:'current'|'updated'|'withdrawn'|'unknown'; revision:number;
  recorded?:PriceEvidenceValue; current?:PriceEvidenceValue;
};
type UnitComparison = {item:string;brand:string;spec:string;currency:string;unit:string;count:number;low:number;high:number};
type PriceLookupObservation = {items:PriceEvidenceItem[];hasMore:boolean;omittedAtLeast:number;comparisons?:UnitComparison[]};

function PriceLookupEvidence({lookups}:{lookups?:PriceLookupObservation[]|null}) {
  return <section className="price-lookup-evidence" aria-label="本次查价"><h3>本次查价</h3>
    {lookups==null?<p className="record-caption">这条历史回复没有可核验的查价记录。</p>
      :lookups.length===0?<p className="record-caption">这次回复前没有查价记录。</p>
      :lookups.map((lookup,index)=><div className="price-lookup-observation" key={index}>
        {lookups.length>1&&<h4>第 {index+1} 次查价</h4>}
        {lookup.items.length===0?<p className="record-caption">{lookup.hasMore||lookup.omittedAtLeast>0?'本次没有返回可展示的记录。':'已查价，未找到匹配记录。'}</p>
          :<ul className="price-evidence-list">{lookup.items.map((item,i)=><li key={i} className={'price-evidence-item '+item.state}>
            {item.state==='withdrawn'?<p className="price-evidence-unavailable">记录已撤回，明细不再显示。</p>
              :item.state==='unknown'?<p className="price-evidence-unavailable">这条价格记录待核实。</p>
              :item.state==='updated'?<>
                <p className="price-evidence-status">已有更正 · 当时第 {item.revision} 版</p>
                <div className="price-evidence-comparison">
                  <div><h5>当时查到</h5><PriceEvidenceDetails value={item.recorded}/></div>
                  <div><h5>当前记录</h5><PriceEvidenceDetails value={item.current}/></div>
                </div>
              </>:<><p className="price-evidence-status">当时第 {item.revision} 版 · 当前记录</p><PriceEvidenceDetails value={item.recorded??item.current}/></>}
          </li>)}</ul>}
        {lookup.comparisons?.map(group=><div className="price-unit-comparison" key={JSON.stringify([group.item,group.brand,group.spec,group.currency,group.unit])}>
          <h5>同款成交单位价 · {group.count} 笔</h5>
          <p>{group.brand} · {group.item} · {group.spec}</p>
          <strong>{group.currency} {group.low.toLocaleString('zh-CN',{maximumSignificantDigits:6})}
            {group.high!==group.low?' – '+group.high.toLocaleString('zh-CN',{maximumSignificantDigits:6}):''} / {group.unit}</strong>
        </div>)}
        {(lookup.hasMore||lookup.omittedAtLeast>0)&&<p className="price-evidence-coverage">本次只返回了部分匹配记录。{lookup.omittedAtLeast>0?'另有至少 '+lookup.omittedAtLeast+' 条未展示。':''}</p>}
      </div>)}
  </section>;
}

function PriceEvidenceDetails({value}:{value?:PriceEvidenceValue}) {
  if(!value)return <p className="price-evidence-unavailable">这份价格记录待核实。</p>;
  const validAmount=typeof value.amount_minor==='number'&&Number.isSafeInteger(value.amount_minor)&&value.amount_minor>=0&&typeof value.currency==='string'&&/^[A-Z]{3}$/.test(value.currency);
  const amount=validAmount?value.currency+' '+((value.amount_minor??0)/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'金额待核实';
  const quantityKnown=value.quantityKnown===true&&typeof value.quantity==='number'&&Number.isFinite(value.quantity)&&value.quantity>0;
  return <div className="price-evidence-details">
    <div className="price-evidence-heading"><strong>{value.item||'商品未记录'}</strong><span className="price-evidence-amount">{amount}</span></div>
    <p className="price-evidence-shop">{value.channel?'店铺 · '+value.channel:'店铺未记录'}</p>
    {(value.brand||value.spec)&&<p className="price-evidence-description">{[value.brand,value.spec].filter(Boolean).join(' · ')}</p>}
    <p className="price-evidence-description">{quantityKnown?'数量 '+value.quantity+(value.unit?' '+value.unit:''):'数量未记录'}{value.date?' · 购买日期 '+value.date:''}</p>
  </div>;
}

export function CacheUsage({cache,show}:{cache?:{hit?:number;miss?:number}|null;show:boolean}) {
  if(!show)return null;
  const count=(value?:number)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value.toLocaleString()+' token':'未报';
  const reported=cache&&(Number.isSafeInteger(cache.hit)&&Number(cache.hit)>=0||Number.isSafeInteger(cache.miss)&&Number(cache.miss)>=0);
  return <p className="record-caption cache-usage">{reported?'输入缓存 · 命中 '+count(cache?.hit)+' / 未命中 '+count(cache?.miss):'缓存明细未报'}</p>;
}
