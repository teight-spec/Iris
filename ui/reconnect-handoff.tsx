import React, {useEffect, useRef, useState} from 'react';
import {api} from './api';
import {Dialog, ErrorText} from './components';

export type ReconnectTarget = {
  conversationId:string;
  selectionId:string;
  expectedEpoch:number;
  expectedDraftRevision:number;
  receiver:string;
  model:string;
  endpoint:string;
  count:number;
};

export function ReconnectHandoff({target, close, connected}:{
  target:ReconnectTarget;
  close:()=>void;
  connected:()=>void;
}) {
  const [consent,setConsent]=useState(false);
  const [apiKey,setApiKey]=useState('');
  const [hasSaved,setHasSaved]=useState(false);
  const [useSaved,setUseSaved]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const operation=useRef<string|null>(null);
  const active=useRef(true);

  useEffect(()=>{
    active.current=true;
    // Status is local metadata; only an explicit submit can ask the OS to read a key.
    void api('vault.status').then(status=>{
      if(active.current)setHasSaved(status.saved===true);
    }).catch(()=>{});
    return ()=>{
      active.current=false;
      if(operation.current)void api('connect.resumeHandoff.cancel',{operationId:operation.current}).catch(()=>{});
    };
  },[]);

  const cancel=async()=>{
    const operationId=operation.current;
    if(!operationId){close();return;}
    try {
      const result=await api('connect.resumeHandoff.cancel',{operationId});
      if(result.cancelled&&active.current&&operation.current===operationId){
        operation.current=null;
        close();
      }
    } catch(e){if(active.current)setError((e as Error).message);}
  };

  const submit=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(!consent||operation.current)return;
    const operationId=crypto.randomUUID();
    operation.current=operationId;
    setBusy(true);
    setError('');
    try {
      const {conversationId,selectionId,expectedEpoch,expectedDraftRevision,receiver}=target;
      await api('connect.resumeHandoff',{conversationId,selectionId,expectedEpoch,expectedDraftRevision,
        receiver,operationId,consent:true,apiKey:useSaved?'':apiKey,useSavedKey:useSaved});
      if(active.current&&operation.current===operationId){operation.current=null;connected();}
    } catch(e) {
      if(active.current&&operation.current===operationId)setError((e as Error).message);
    } finally {
      if(operation.current===operationId)operation.current=null;
      if(active.current)setBusy(false);
    }
  };

  return <Dialog title="接回这份草稿" close={()=>void cancel()} className="reconnect-dialog">
    <form onSubmit={event=>void submit(event)}>
      <div className="reconnect-recipient">
        <span>原接收方</span><strong>{target.model}</strong><code>{target.endpoint}</code>
      </div>
      <p className="reconnect-note">已保留 {target.count} 条所选原话。连接后可在草稿中核对，再决定是否发送。</p>
      {hasSaved&&<label className="check"><input type="checkbox" checked={useSaved} disabled={busy}
        onChange={e=>{setUseSaved(e.target.checked);setApiKey('');}}/>使用为此连接保存的密钥</label>}
      {!useSaved&&<label className="reconnect-key">本次密钥 <small>服务需要时填写</small>
        <input type="password" autoComplete="off" maxLength={16384} value={apiKey} disabled={busy}
          onChange={e=>setApiKey(e.target.value)}/>
      </label>}
      <div className="reconnect-scope">
        <label className="check"><input type="checkbox" checked={consent} disabled={busy}
          onChange={e=>setConsent(e.target.checked)}/>继续此会话已有的资料授权</label>
        <small>此会话原已授权的记忆和成果仍可使用。其他会话从新段开始，草稿保留。</small>
      </div>
      <ErrorText>{error}</ErrorText>
      <footer><button type="button" onClick={()=>void cancel()}>取消</button>
        <button type="submit" className="primary" disabled={!consent||busy}>{busy?'正在核对…':'连接并返回草稿'}</button></footer>
    </form>
  </Dialog>;
}
