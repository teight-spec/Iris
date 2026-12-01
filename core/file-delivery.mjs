import {exportReview} from './export-receipts.mjs';
import {artifactTask} from './work.mjs';
import {resolveRoleReturn} from './role-return.mjs';
import {replyDocumentOrigin} from './reply-document.mjs';
import {returnFinishMeta} from './return-finish.mjs';

// Local readers can inspect an immutable file even if its historical task link is damaged.
export function returnOriginForRun(store,run) {
  if(!run || run.parent_run || run.conversation_id!=='iris')return null;
  try {
    const saved=returnFinishMeta(store,run.id);
    if(!saved)return null;
    const source=resolveRoleReturn(store,{conversationId:run.conversation_id,artifactId:saved.artifactId},
      {allowFinishRunId:run.id});
    if(saved.format!==1 || saved.parentRunId!==source.parentRunId || saved.childRunId!==source.childRunId ||
       saved.sourceDigest!==source.sourceDigest)return {verified:false};
    return {verified:true,artifactId:source.artifactId,roleName:source.roleName,
      filename:source.filename,sha256:source.sha256};
  } catch { return {verified:false}; }
}

export function reviewLocalArtifact(store,artifact) {
  const run=store.get('SELECT id,parent_run,conversation_id FROM runs WHERE id=? AND conversation_id=?',
    artifact.run_id,artifact.conversation_id);
  const parent=run?.parent_run?store.get('SELECT id,conversation_id,parent_run FROM runs WHERE id=?',run.parent_run):null;
  // This flag places the local review button. Releasing anything to a provider requires a new validated grant.
  const returnedFile=parent?.conversation_id==='iris' && !parent.parent_run
    ? {parentRunId:parent.id,childRunId:run.id} : null;
  let task=null;
  try { task=artifactTask(store,artifact); } catch { /* The original immutable body remains readable. */ }
  let origin=returnOriginForRun(store,run);
  if(origin?.verified){
    // A commission can have many local events. Attribute only the file actually saved by its final approval.
    const receipts=store.all("SELECT detail FROM audits WHERE run_id=? AND type='RoleReturnFinished' LIMIT 2",run.id);
    try {
      const event=receipts.length===1?JSON.parse(receipts[0].detail):null;
      if(!artifact.tracked || event?.approved!==true || event.artifactId!==artifact.id)origin={verified:false};
    } catch { origin={verified:false}; }
  }
  let replyOrigin=null,replyOriginUnavailable=false;
  try { replyOrigin=replyDocumentOrigin(store,artifact); } catch { replyOriginUnavailable=true; }
  return {...artifact,exportReview:exportReview(artifact),task,returnedFile,replyOrigin,replyOriginUnavailable,returnOrigin:origin?.verified?origin:null,
    returnOriginUnavailable:origin?.verified===false};
}
