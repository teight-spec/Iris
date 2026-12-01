import {firstRetryMeta} from './first-retry.mjs';
import {returnFinishMeta} from './return-finish.mjs';
import {revisionLineage} from './work-lineage.mjs';
import {fail} from './util.mjs';
function validateReceiptConsent(db,run,consent){
 const reject=()=>fail('RESTORE_WORK','任务回执授权记录的归属或格式无法核对');
 const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
   Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
 if(!exact(consent,['receiver','items']) || !/^[0-9a-f]{64}$/.test(consent.receiver) ||
    !Array.isArray(consent.items) || !consent.items.length || consent.items.length>3)reject();
 const get=(sql,...args)=>db.prepare(sql).get(...args);
 let owners;
 try { owners=new Set(revisionLineage({get},run.id).slice(1).map(parent=>parent.id)); }
 catch { reject(); }
 const ids=new Set();
 for(const item of consent.items){
   if(!exact(item,['id','digest']) || typeof item.id!=='string' || !item.id || item.id.length>100 ||
      ids.has(item.id) || !/^[0-9a-f]{64}$/.test(item.digest))reject();
   const row=get("SELECT run_id FROM actions WHERE id=? AND conversation_id=? AND type='mcp_call' AND state='approved'",item.id,run.conversation_id);
   if(!row || !owners.has(row.run_id))reject();
   ids.add(item.id);
 }
}
// Recovery admission: parse app-owned workflow metadata, never execute backup-provided code.
export function validateWorkMetadata(db){
 const adapter={get:(sql,...args)=>db.prepare(sql).get(...args),all:(sql,...args)=>db.prepare(sql).all(...args)};
 for(const row of db.prepare("SELECT key FROM meta WHERE key GLOB 'first_retry:*'").iterate())firstRetryMeta(adapter,row.key.slice('first_retry:'.length),{historical:true});
 for(const row of db.prepare("SELECT key FROM meta WHERE key GLOB 'work_revision:*' AND json_valid(value) AND json_type(value,'$.firstRetry') IS NOT NULL").iterate())firstRetryMeta(adapter,row.key.slice('work_revision:'.length),{historical:true});
 // One restore-time pass also finds a lost revision marker or orphaned receipt.
 for(const row of db.prepare("SELECT key FROM meta WHERE key GLOB 'return_finish:*'").iterate())returnFinishMeta(adapter,row.key.slice('return_finish:'.length));
 for(const row of db.prepare("SELECT r.id FROM runs r JOIN messages m ON m.id=r.source_message WHERE CASE WHEN json_valid(m.attachment) THEN json_extract(m.attachment,'$.type')='role_return_finish' ELSE 0 END").iterate())returnFinishMeta(adapter,row.id);
for(const row of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'connection_floor:*'").iterate()){const c=db.prepare('SELECT segment FROM conversations WHERE id=?').get(row.key.slice('connection_floor:'.length));if(!c||!/^[0-9]+$/.test(row.value)||!Number.isSafeInteger(Number(row.value))||Number(row.value)>c.segment)fail('RESTORE_WORK','连接的共享范围损坏');}for(const row of db.prepare("SELECT key,value FROM meta WHERE key LIKE 'revision_draft:%'").iterate()){let d;try{d=JSON.parse(row.value);}catch{fail('RESTORE_WORK','本地修订草稿损坏');}const run=db.prepare('SELECT conversation_id,parent_run FROM runs WHERE id=?').get(d?.runId??''),keyId=row.key.slice('revision_draft:'.length);if(!run||run.parent_run||d.format!==1||d.runId!==keyId||typeof d.changes!=='string'||!d.changes.trim()||d.changes.length>2000||!['active','consumed'].includes(d.state)||!/^[a-f0-9]{64}$/.test(d.sourceFingerprint??'')||typeof d.savedAt!=='string')fail('RESTORE_WORK','本地修订草稿格式或归属无效');if(d.state==='consumed'){const executed=db.prepare('SELECT conversation_id FROM runs WHERE id=?').get(d.executionRunId??'');if(executed?.conversation_id!==run.conversation_id)fail('RESTORE_WORK','已执行修订草稿归属无效');}}for(const row of db.prepare("SELECT key,value FROM meta WHERE key LIKE 'work_superseded:%'").iterate()){let v;try{v=JSON.parse(row.value);}catch{fail('RESTORE_WORK','任务替代记录损坏');}const oldId=row.key.slice('work_superseded:'.length),old=db.prepare('SELECT conversation_id FROM runs WHERE id=?').get(oldId),next=db.prepare('SELECT conversation_id FROM runs WHERE id=?').get(v?.newRunId??''),revision=db.prepare('SELECT value FROM meta WHERE key=?').get('work_revision:'+v?.newRunId);let meta;try{meta=revision?JSON.parse(revision.value):null;}catch{}if(!old||!next||old.conversation_id!==next.conversation_id||meta?.previousRunId!==oldId||v.revision!==meta.revision)fail('RESTORE_WORK','任务替代链无效');}const get=(sql,...args)=>db.prepare(sql).get(...args);for(const row of db.prepare("SELECT key,value FROM meta WHERE key LIKE 'work_revision:%' OR key LIKE 'synthesis:%' OR key LIKE 'run_inputs:%' OR key LIKE 'artifact_provenance:%'").iterate()){let value;try{value=JSON.parse(row.value);}catch{fail('RESTORE_WORK','任务版本记录损坏');}if(!value||typeof value!=='object'||Array.isArray(value)||Buffer.byteLength(row.value)>128000)fail('RESTORE_WORK','任务记录格式或大小不符');const suffix=row.key.slice(row.key.indexOf(':')+1),run=get('SELECT * FROM runs WHERE id=?',suffix);if(row.key.startsWith('work_revision:')){const previous=get('SELECT conversation_id,parent_run FROM runs WHERE id=?',value.previousRunId??'');if(!run||run.parent_run||value.format!==1||typeof value.goal!=='string'||value.goal.length>20000||typeof value.changes!=='string'||value.changes.length>2000||!Number.isSafeInteger(value.revision)||value.revision<2||!previous||previous.parent_run||previous.conversation_id!==run.conversation_id||value.previousRunId===run.id)fail('RESTORE_WORK','任务修订归属或版本无效');if(value.returnDelivery!==undefined){
 returnFinishMeta(adapter,run.id);
 const d=value.returnDelivery;
 const keys=['format','parentRunId','childRunId','artifactId','sourceDigest'];
 if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==keys.length||!keys.every(k=>Object.hasOwn(d,k))||d.format!==1||!['parentRunId','childRunId','artifactId'].every(k=>typeof d[k]==='string'&&d[k].length>0&&d[k].length<=100)||!/^[a-f0-9]{64}$/.test(d.sourceDigest??'')||typeof value.receiverFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(value.receiverFingerprint))fail('RESTORE_WORK','角色交付凭证格式损坏');
 const parent=get('SELECT conversation_id,parent_run FROM runs WHERE id=?',d.parentRunId),child=get('SELECT parent_run FROM runs WHERE id=?',d.childRunId),artifact=get('SELECT run_id FROM artifacts WHERE id=?',d.artifactId);
 if(!parent||parent.parent_run||parent.conversation_id!==run.conversation_id||child?.parent_run!==d.parentRunId||artifact?.run_id!==d.childRunId)fail('RESTORE_WORK','角色交付凭证归属损坏');
 const chain=revisionLineage({get},run.id);
 if(!chain.some(r=>r.id===d.parentRunId))fail('RESTORE_WORK','角色交付任务链损坏');
 }if(value.receiptConsent!==undefined)validateReceiptConsent(db,run,value.receiptConsent);if(value.originalSourceId){const source=get('SELECT conversation_id FROM messages WHERE id=?',value.originalSourceId);if(source?.conversation_id!==run.conversation_id||!/^[a-f0-9]{64}$/.test(value.originalSourceHash??''))fail('RESTORE_WORK','任务原始资料归属无效');}}else if(row.key.startsWith('synthesis:')){if(!run||!['queued','active','completed','cancelled'].includes(value.state)||value.maxCalls!==2||!Number.isSafeInteger(value.calls)||value.calls<0||value.calls>2)fail('RESTORE_WORK','有限综合记录无效');}else{const refs=value;if(row.key.startsWith('artifact_provenance:')){const artifact=get('SELECT * FROM artifacts WHERE id=?',suffix);if(!artifact||value.format!==1||value.artifactId!==artifact.id||value.artifactHash!==artifact.sha256||value.runId!==artifact.run_id||value.conversationId!==artifact.conversation_id)fail('RESTORE_WORK','成果来源记录归属无效');}else if(!run)fail('RESTORE_WORK','任务输入归属无效');for(const name of ['sourceRefs','memoryRefs','priceRefs']){if(!Array.isArray(refs[name])||refs[name].length>128)fail('RESTORE_WORK','任务依赖格式或数量无效');for(const ref of refs[name])if(!ref||typeof ref.id!=='string'||ref.id.length>100||(name==='sourceRefs'&&!/^[a-f0-9]{64}$/.test(ref.hash??''))||(name!=='sourceRefs'&&(!Number.isSafeInteger(ref.revision)||ref.revision<1)))fail('RESTORE_WORK','任务依赖字段无效');}}}}
