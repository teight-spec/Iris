import {fail} from './util.mjs';

const invalid=()=>fail('WORK_LINEAGE','任务版本之间的记录无法核对。已保留历史，未创建新的执行额度。');
const key=(store,name,id)=>{
  const row=store.get('SELECT value FROM meta WHERE key=?',name+':'+id);
  if(!row)return null;
  try {
    const value=JSON.parse(row.value);
    if(value && typeof value==='object' && !Array.isArray(value))return value;
  } catch { /* Unknown or damaged links cannot grant execution or a fresh budget. */ }
  return invalid();
};

// A task revision has its own runtime/permission root. These verified links are used
// only for continuity and accounting. A delegated or unrelated conversation is never an ancestor.
export function revisionLineage(store,rootId) {
  const chain=[],seen=new Set();
  let current=rootId,owner=null,expected=null;
  while(chain.length<64){
    if(seen.has(current))invalid();
    seen.add(current);
    const run=store.get('SELECT * FROM runs WHERE id=?',current);
    if(!run || run.parent_run!==null || run.root_id!==current || (owner!==null && run.conversation_id!==owner))invalid();
    owner=run.conversation_id;
    chain.push(run);
    const revision=key(store,'work_revision',current);
    if(!revision){
      const source=store.get('SELECT attachment FROM messages WHERE id=? AND conversation_id=?',run.source_message,owner);
      if(!source || (expected!==null && expected!==1))invalid();
      if(source.attachment){
        let attachment;
        try { attachment=JSON.parse(source.attachment); } catch { invalid(); }
        if(attachment?.type==='work_revision')invalid();
      }
      return chain;
    }
    if(revision.format!==1 || !Number.isSafeInteger(revision.revision) || revision.revision<2 ||
       (expected!==null && expected!==revision.revision) || typeof revision.previousRunId!=='string')invalid();
    const parent=revision.previousRunId,forward=key(store,'work_superseded',parent);
    if(forward?.newRunId!==current || forward.revision!==revision.revision)invalid();
    expected=revision.revision-1;
    current=parent;
  }
  return invalid();
}
