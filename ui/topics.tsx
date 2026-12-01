import React,{useRef,useState} from 'react';
import {command,Row,stateName} from './api';
import {Dialog,ErrorText,Icon} from './components';

export type TopicSummary={id:string;name:string;activity:string|null};
export function TopicList({topics,selected,go,add,hasDraft}:{
  topics:TopicSummary[]; selected:string|null; go:(id:string)=>void; add:()=>void; hasDraft:(id:string)=>boolean;
}){
  return <section className="topic-section" aria-label="我的对话">
    <div className="nav-label"><span>我的对话</span><button type="button" className="new-topic" aria-label="新建对话" onClick={add}><Icon name="plus" size={15}/>新建</button></div>
    {!!topics.length&&<nav aria-label="个人对话">{topics.map(t=>{
      const activity=t.activity??'',active=['running','queued','waiting_approval','waiting_child'].includes(activity);
      return <button type="button" key={t.id} className={'topic-link '+(selected===t.id?'selected':'')}
        aria-current={selected===t.id?'page':undefined} aria-label={t.name} title={t.name}
        aria-description={active?stateName[activity]:hasDraft(t.id)?'有本机草稿':undefined} onClick={()=>go(t.id)}>
        <Icon name="chat" size={16}/><span>{t.name}</span>{active?<small>{t.activity==='waiting_approval'?'待核对':'进行中'}</small>:hasDraft(t.id)?<small>草稿</small>:null}
      </button>;
    })}</nav>}
  </section>;
}

export function TopicEditor({topic,close,done}:{topic:Row|null;close:()=>void;done:(cid:string)=>void}){
  const [name,setName]=useState<string>(topic?.name??''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef(false),ticket=useRef({value:'',id:''});
  async function save(event:React.FormEvent){
    event.preventDefault();if(pending.current||!name.trim())return;
    pending.current=true;setBusy(true);setError('');
    if(ticket.current.value!==name)ticket.current={value:name,id:crypto.randomUUID()};
    try{
      const result=topic
        ?await command('topic.rename',{conversationId:topic.id,name,expectedRevision:topic.revision},ticket.current.id)
        :await command('topic.create',{name},ticket.current.id);
      done(result.conversationId);
    }catch(e){setError((e as Error).message);}finally{pending.current=false;setBusy(false);}
  }
  return <Dialog title={topic?'更改对话名称':'新建对话'} close={close} busy={busy} className="topic-editor">
    <form onSubmit={save}><label>对话名称<input autoFocus required maxLength={64} value={name} onChange={e=>setName(e.target.value)} autoComplete="off"/></label>
      <ErrorText>{error}</ErrorText><footer><button type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy||!name.trim()}>{topic?'保存名称':'创建对话'}</button></footer>
    </form></Dialog>;
}
