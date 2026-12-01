import React from 'react';
import {Dialog,Icon} from './components';
import type {TextFile} from './draft-book';

export const writeName=(cid:string)=>cid==='prices'?'价格记录':'Iris 主会话';
export function FileSlip({file,origin,preview,remove,disabled}:{file:TextFile;origin?:string;preview:()=>void;remove:()=>void;disabled:boolean}){
  const lines=file.text.split(/\r\n|\r|\n/).length;
  return <div className="file-slip"><button className="file-preview" type="button" onClick={preview} aria-label={'查看草稿附件 '+file.filename}>
    <span className="paper-corner"><Icon name="file" size={17}/></span><span><strong>{file.filename}</strong><small>{origin?'来自 '+origin:'文本副本'} · {lines} 行</small></span></button>
    <button type="button" className="icon" disabled={disabled} aria-label="移除附件" onClick={remove}><Icon name="close" size={14}/></button></div>;
}
export function DraftDifference({label,body,attachment}:{label:string;body:string;attachment:TextFile|null}){
  return <section className="draft-version"><h3>{label}</h3><pre className="file-body">{body||'（没有正文）'}</pre>
    {attachment&&<details><summary>{attachment.filename}</summary><pre className="file-body">{attachment.text}</pre></details>}</section>;
}
export function RouteDraft({from,filename,close,visit}:{from:string;filename?:string;close:()=>void;visit:()=>void}){
  const target=from==='iris'?'prices':'iris';
  return <Dialog title="目标会话已有草稿" close={close} className="route-dialog"><div className="route-current"><span>当前会话</span><strong>{writeName(from)}</strong>{filename&&<small><Icon name="file" size={14}/>{filename}</small>}</div>
    <div className="route-destination"><span>目标会话</span><strong>{writeName(target)}</strong><small>{target==='prices'?'记录购买、查询和更正历史价格':'提问、处理文件、交办角色'}</small></div>
    <p className="route-note">两份草稿都留在原会话。可以先处理目标草稿，再回来移动。</p>
    <footer><button type="button" onClick={close}>留在这里</button><button type="button" className="primary" onClick={visit}>查看目标草稿</button></footer></Dialog>;
}
