import React,{useState} from 'react';
import {Dialog,Icon} from './components';
import type {Row} from './api';
import './review-routes.css';

export type ReviewRoute={surfaceId:string;actionIds:string[]};
export type HistoryReturn={cursor:number;messageId:string;offset:number;epoch:number};
export type ReviewOrigin={cid:string;view:string;label:string;history?:HistoryReturn};
export type ReviewVisit=ReviewRoute & {origin:ReviewOrigin};
const surfaceName=(route:ReviewRoute,conversations:Row[])=>route.surfaceId==='iris'?'Iris 主会话':
  conversations.find(c=>c.id===route.surfaceId)?.name??'对话';

export function ReviewLocator({routes,conversations,visit}:{
  routes:ReviewRoute[];conversations:Row[];visit:(route:ReviewRoute)=>void;
}) {
  // Freeze identities at entry. A new proposal in the same conversation is
  // not one of the things selected with this click.
  const [choices,setChoices]=useState<{route:ReviewRoute;name:string}[]|null>(null);
  const count=routes.reduce((total,r)=>total+r.actionIds.length,0);
  const open=(route:ReviewRoute)=>{setChoices(null);visit(route);};
  return <>{count>0&&<button type="button" className="review-locator" aria-haspopup="dialog"
    aria-label={'待核对，'+count+' 项'} onClick={()=>{
      if(routes.length===1)open(routes[0]);
      else setChoices(routes.map(route=>({route,name:surfaceName(route,conversations)})));
    }}><Icon name="clock" size={15}/><span>待核对</span><strong>{count}</strong></button>}
    {choices&&<Dialog title="选择要核对的对话" close={()=>setChoices(null)} className="review-locations">
      {choices.map(({route,name})=><button type="button" key={route.surfaceId} onClick={()=>open(route)}>
        <Icon name="chat" size={17}/><span>{name}</span><small>{route.actionIds.length} 项</small><Icon name="chevron" size={14}/>
      </button>)}
    </Dialog>}
  </>;
}

export function LocatedReview({visit,name,loaded,actions,render,busy,close}:{
  visit:ReviewVisit;name:string;loaded:boolean;actions:Row[];render:(action:Row)=>React.ReactNode;busy:boolean;close:()=>void;
}) {
  const selected=loaded?actions.filter(a=>visit.actionIds.includes(a.id)):[];
  const left=visit.origin.view!=='chat'||visit.origin.cid!==visit.surfaceId;
  return <Dialog title={name+' · 待核对'} className="located-review" close={close} busy={busy}>
    {!loaded?<p role="status">正在读取原提议…</p>:selected.length?selected.map(render):
      <p role="status">这次选的操作已处理或失效。</p>}
    <footer><button type="button" disabled={busy} onClick={close}>{left?'返回'+visit.origin.label:'回到对话'}</button></footer>
  </Dialog>;
}
