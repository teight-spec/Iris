import React, {useEffect, useRef, useState} from 'react';
import {api, type Row} from './api';
import {ErrorText, Icon} from './components';
import './file-copies.css';

type Receipt = {filename:string; at:string; state:'saved'|'unconfirmed'};
type Page = {items:Receipt[]; next:number|null};
type Check = {state:'matched'|'different'|'missing'|'unavailable'; filename:string; checkedAt:string};
const checkedLabels = {matched:'核验时内容与原件一致', different:'所选文件内容与原件不同',
  missing:'所选位置已没有文件', unavailable:'无法读取或确认所选文件'};
const stamp = (at:string) => new Date(at).toLocaleString('zh-CN', {
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false
});

function ReceiptLine({entry}:{entry:Receipt}) {
  return <span className="copy-entry"><span>{entry.state === 'saved' ? '已导出' : '当次写入未确认'} · {entry.filename}</span>
    <time dateTime={entry.at}>{stamp(entry.at)}</time></span>;
}

export function FileCopies({artifact,busy,setBusy}:{artifact:Row;busy:boolean;setBusy:(value:boolean)=>void}) {
  const {id,conversation_id:owner,exportReview:reviewKey} = artifact;
  const [items,setItems] = useState<Receipt[]>([]);
  const [next,setNext] = useState<number|null>(null);
  const [before,setBefore] = useState<number|null>(null);
  const [generation,reload] = useState(0);
  const [loading,setLoading] = useState(true);
  const [readError,setReadError] = useState(false);
  const [check,setCheck] = useState<Check|null>(null);
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const lock = useRef(false), alive = useRef(true);

  useEffect(() => {alive.current=true; return () => {alive.current=false;};}, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setReadError(false);
    void api<Page>('artifact.exportHistory',{artifactId:id,conversationId:owner,before}).then(page => {
      if (!active) return;
      setItems(old => before === null ? page.items : [...old,...page.items]);
      setNext(page.next);
    }).catch(() => {if (active) setReadError(true);}).finally(() => {if (active) setLoading(false);});
    return () => {active=false;};
  },[id,owner,before,generation]);

  function firstPage() {setBefore(null); reload(n => n+1);}
  async function choose(saving:boolean) {
    if (busy || lock.current) return;
    lock.current=true; setBusy(true); setNotice(''); setError('');
    if (!saving) setCheck(null);
    try {
      const ref={artifactId:id,conversationId:owner,reviewKey};
      const result = saving
        ? await api('artifact.save',{...ref,operationId:crypto.randomUUID()})
        : await api('artifact.verifyCopy',ref);
      if (!alive.current) return;
      if (result.cancelled) setNotice(saving ? '已取消另存' : '已取消核验');
      else if (saving) {setCheck(null); setNotice('已导出 · '+result.filename); firstPage();}
      else setCheck(result as Check);
    } catch (e) {
      if (alive.current) {setError((e as Error).message); if (saving) firstPage();}
    } finally {lock.current=false; setBusy(false);}
  }

  return <section className="copy-records" aria-label="外部文件与导出记录">
    <div className="copy-record">
      <span className="copy-label">历史导出</span>
      <div>{items[0] ? <ReceiptLine entry={items[0]}/> : <span>{loading?'正在读取…':readError?'回执暂不可读':'没有导出回执'}</span>}
        {(items.length>1 || next!==null) && <details><summary>较早的记录</summary>
          <ul>{items.slice(1).map((e,i) => <li key={i}><ReceiptLine entry={e}/></li>)}</ul>
          {next!==null && <button type="button" disabled={loading} onClick={()=>setBefore(next)}>更多记录</button>}
        </details>}
        {readError && <button type="button" onClick={firstPage}>重新读取回执</button>}
      </div>
      <button className="primary" type="button" disabled={busy} onClick={()=>void choose(true)}>{artifact.current?'另存副本':'另存历史副本'}</button>
    </div>
    <div className="copy-record">
      <span className="copy-label">外部副本</span>
      <div role="status">{check ? <><strong>{checkedLabels[check.state]}</strong><small>{check.filename} · {stamp(check.checkedAt)}</small></> : artifact.copyVerificationAvailable ? '本次尚未核验' : '当前客户端无法核验外部文件'}</div>
      <button type="button" disabled={busy || !artifact.copyVerificationAvailable} onClick={()=>void choose(false)}><Icon name="file" size={14}/>选择副本核验</button>
    </div>
    {notice && <p className="copy-notice" role="status">{notice}</p>}
    <ErrorText>{error}</ErrorText>
  </section>;
}
