import React,{useEffect,useRef,useState} from 'react';
import {api,type Row} from './api';
import {Dialog,ErrorText} from './components';
import {EDITORIAL_THEMES,type EditorialTheme} from './theme';
import {encodePoster,markdownToPosterSections,renderPosterToCanvas,type PosterPayload} from './poster-export';

export const BOARDROOM_TEMPLATES=[
  {id:'major-decision',title:'比较选项',defaultName:'选项讨论',recommendedRounds:2,prompt:'我在比较的选项是：\n截止时间：\n请分别梳理每个选项的收益、代价和仍需核实的问题。'},
  {id:'spending-cooldown',title:'购买决策',defaultName:'购买决策',recommendedRounds:1,prompt:'想购买的东西：\n预算和使用频率：\n请讨论购买、等待和替代方案各自的影响。'},
  {id:'weekly-focus',title:'每周复盘',defaultName:'每周复盘',recommendedRounds:1,prompt:'这周完成了什么：\n卡住的事情：\n请讨论下周的优先事项。'},
  {id:'eq-rehearsal',title:'沟通演练',defaultName:'沟通准备',recommendedRounds:2,prompt:'我想和对方讨论：\n希望达成：\n请从双方视角讨论开场和可能的回应。'},
  {id:'purchase-check',title:'方案评审',defaultName:'方案评审',recommendedRounds:2,prompt:'待评审的方案：\n约束条件：\n请指出证据、风险和最值得先试的一步。'},
  {id:'creative',title:'创意讨论',defaultName:'创意讨论',recommendedRounds:1,prompt:'我想解决的问题：\n已有想法：\n请给出几个不同方向及各自可行的验证办法。'},
] as const;

export type PosterSource={kind:'artifact';id:string;conversationId:string}|{kind:'room';id:string};

export function PosterExportDialog({source,initialTheme,close}:{source:PosterSource;initialTheme:EditorialTheme;close:()=>void}){
  const [theme,setTheme]=useState(initialTheme),[review,setReview]=useState<Row|null>(null);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [ready,setReady]=useState(false), canvas=useRef<HTMLCanvasElement>(null), locked=useRef(false);
  useEffect(()=>{
    let active=true;
    void api('poster.preview',source).then(r=>{if(active)setReview(r);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[source]);
  useEffect(()=>{
    if(!review||!canvas.current)return;
    setReady(false);setNotice('');
    const room=review.kind==='room';
    const payload:PosterPayload={kind:room?'boardroom':'artifact',kicker:room?'讨论节选':'文稿节选',title:review.title,
      sections:room?review.turns.map((turn:Row)=>({heading:turn.author,body:turn.body})):markdownToPosterSections(review.excerpt),
      footerNote:room?'已完成发言节选 · Iris':'文稿节选 · Iris'};
    try{renderPosterToCanvas(canvas.current,payload,theme);setError('');setReady(true);}
    catch(e){setError((e as Error).message);}
  },[review,theme]);
  const save=async()=>{
    if(!ready||!review||!canvas.current||locked.current)return;
    locked.current=true;setBusy(true);setError('');
    try{const result=await api('poster.save',{source,fingerprint:review.fingerprint,base64:encodePoster(canvas.current)});
      setNotice(result.cancelled?'已取消保存':'已保存 '+result.filename);
    }catch(e){setError((e as Error).message);}
    finally{locked.current=false;setBusy(false);}
  };
  return <Dialog title="图片节选" close={close} busy={busy} className="poster-dialog">
    <div className="poster-toolbar"><label>配色<select value={theme} disabled={busy} onChange={e=>setTheme(e.target.value as EditorialTheme)}>
      {EDITORIAL_THEMES.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <button type="button" className="primary" disabled={!ready||busy} onClick={()=>void save()}>保存 PNG</button></div>
    <div className="poster-preview-stage"><canvas ref={canvas} className="poster-canvas" role="img" aria-label={(review?.title??'Iris')+' · 图片节选预览'}/></div>
    {review&&<details><summary>查看节选来源</summary><p>{review.title}</p><pre className="file-body">{review.excerpt??review.turns.map((turn:Row)=>turn.author+' · '+turn.body).join('\n\n')}</pre></details>}
    <ErrorText>{error}</ErrorText>{notice&&<p role="status">{notice}</p>}
  </Dialog>;
}
