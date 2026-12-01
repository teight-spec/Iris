import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {id,parse} from '../core/util.mjs';
import {workPreview} from '../core/work.mjs';
import {reviewLocalArtifact} from '../core/file-delivery.mjs';
import {revisionBudgetUsage} from '../core/revision-budget.mjs';
import {validateWorkMetadata} from '../core/work-meta.mjs';
import {Recovery,chargeHoldForRestore} from '../core/recovery.mjs';

const profile={endpoint:'https://synthetic.example/chat/completions',model:'synthetic',inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256};
const command=(r,kind,payload)=>r.command({id:id(),kind,payload});
async function wait(check){for(let n=0;n<1200;n++){if(check())return;await new Promise(resolve=>setTimeout(resolve,2));}throw Error('synthetic timeout');}
async function pending(r,runId){await wait(()=>r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'",runId));return r.store.get("SELECT * FROM actions WHERE run_id=? AND state='pending'",runId);}
function approve(r,a,approved=true){return command(r,'approve',{actionId:a.id,approved,originConversationId:'iris',expectedSignature:a.signature});}
async function fixture(t,{body='EXACT_CHILD_SOURCE'}={}){
 const dir=mkdtempSync(join(tmpdir(),'iris-return-finish-'));
 let mode='role',roleId;const observed=[];
 const transport=async function*(_p,ctx){
  observed.push(structuredClone(ctx));
  const last=ctx.messages.at(-1);
  if(ctx.tools.length===1&&ctx.tools[0].function.name==='create_artifact'){
   if(mode==='zero')yield {type:'text',text:'No delivered artifact'};
   else {
    yield {type:'tool',id:id(),name:'create_artifact',args:{filename:'final.md',body:'IRIS_FINAL'}};
    if(mode==='multi')yield {type:'tool',id:id(),name:'create_artifact',args:{filename:'extra.md',body:'extra'}};
   }
  }else if(last.role==='tool')yield {type:'text',text:'done'};
  else if(mode==='role')yield {type:'tool',id:id(),name:'create_role',args:{name:'Reviewer',purpose:'Inspect synthetic records'}};
  else if(mode==='delegate')yield {type:'tool',id:id(),name:'delegate',args:{roleId,task:'Use only scoped synthetic input'}};
  else if(mode==='child')yield {type:'tool',id:id(),name:'create_artifact',args:{filename:'source.md',body}};
  yield {type:'usage',input:20,output:5};yield {type:'done'};
 };
 const r=new Runtime(dir,{fixture:true,transport});r.profileSet(profile);
 t.after(async()=>{await r.close();rmSync(dir,{recursive:true,force:true});});
 const creation=command(r,'send',{conversationId:'iris',text:'create synthetic role'});
 approve(r,await pending(r,creation.runId));
 await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',creation.runId)?.state==='completed');
 roleId=r.store.get("SELECT id FROM conversations WHERE kind='role'").id;
 mode='delegate';
 const parent=command(r,'send',{conversationId:'iris',text:'PARENT_PRIVATE_GOAL_NOT_FOR_FINAL'});
 const delegation=await pending(r,parent.runId);mode='child';approve(r,delegation);
 await wait(()=>r.store.get('SELECT id FROM runs WHERE parent_run=?',parent.runId));
 const child=r.store.get('SELECT id FROM runs WHERE parent_run=?',parent.runId);
 approve(r,await pending(r,child.id));
 await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',parent.runId)?.state==='completed');
 const artifact=r.store.get('SELECT * FROM artifacts WHERE run_id=?',child.id);
 return {r,dir,transport,parent,child,artifact,observed,setMode(value){mode=value;}};
}
function review(f,instruction='Make the exact approved source useful'){
 return f.r.reviewRoleReturn({conversationId:'iris',artifactId:f.artifact.id,instruction});
}
function finish(f,p=review(f),commandId=id()){
 return f.r.command({id:commandId,kind:'work.finishReturn',payload:{conversationId:'iris',artifactId:f.artifact.id,instruction:p.instruction,previewFingerprint:p.fingerprint}});
}

test('verified role return uses fresh exact context and one physical request; save is terminal',async t=>{
 const f=await fixture(t),p=review(f),before=f.observed.length;
 assert.equal(p.canSend,true);assert.equal(p.maxRequests,1);
 assert.deepEqual(Object.keys(p.source).sort(),['parentRunId','childRunId','grantId','noticeId','artifactId','roleId','roleName','task','filename','sha256','body','bytes'].sort());
 const commandId=id(),run=finish(f,p,commandId);
 const action=await pending(f.r,run.runId);
 assert.equal(f.observed.length,before+1);
 const ctx=f.observed.at(-1),payload=JSON.parse(ctx.messages[1].content);
 assert.equal(ctx.messages.length,2);
 assert.deepEqual(payload,{instruction:p.instruction,filename:'source.md',roleName:'Reviewer',body:'EXACT_CHILD_SOURCE'});
 assert.equal(JSON.stringify(ctx).includes('PARENT_PRIVATE_GOAL_NOT_FOR_FINAL'),false);
 assert.deepEqual(ctx.tools.map(t=>t.function.name),['create_artifact']);
 assert.deepEqual(finish(f,p,commandId),run);
 assert.throws(()=>finish(f),e=>e.code==='CONVERSATION_BUSY');
 const result=approve(f.r,action);
 assert.equal(result.completed,true);
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(f.observed.length,before+1);
 assert.equal(f.r.store.get('SELECT state FROM runs WHERE id=?',run.runId).state,'completed');
 assert.equal(f.r.store.get('SELECT COUNT(*) n FROM requests WHERE run_id=?',run.runId).n,1);
 const meta=parse(f.r.store.get('SELECT value FROM meta WHERE key=?','work_revision:'+run.runId).value);
 assert.equal(meta.returnDelivery.artifactId,f.artifact.id);
 assert.throws(()=>finish(f,p),e=>e.code==='ROLE_RETURN_CHANGED');
 assert.equal(f.observed.length,before+1);
 validateWorkMetadata(f.r.store.db);
});

test('zero and multi artifact batches cannot deliver or create approval; explicit same-source retry preserves lineage',async t=>{
 const f=await fixture(t);
 let oldPreview;
 for(const mode of ['zero','multi']){
  f.setMode(mode);const fresh=review(f);const run=finish(f,fresh);
  if(oldPreview)assert.notEqual(fresh.fingerprint,oldPreview.fingerprint);
  oldPreview=fresh;
  await wait(()=>f.r.store.get('SELECT state FROM runs WHERE id=?',run.runId)?.state==='failed');
  assert.equal(f.r.store.get('SELECT COUNT(*) n FROM actions WHERE run_id=?',run.runId).n,0);
  assert.throws(()=>finish(f,fresh),e=>e.code==='ROLE_RETURN_CHANGED');
  assert.equal(f.r.store.get('SELECT COUNT(*) n FROM requests WHERE run_id=?',run.runId).n,1);
 }
 const latest=f.r.store.get("SELECT * FROM runs WHERE conversation_id='iris' ORDER BY rowid DESC LIMIT 1");
 assert.equal(parse(f.r.store.get('SELECT value FROM meta WHERE key=?','work_revision:'+latest.id).value).revision,3);
});

test('denial sends no continuation; stale receiver and withdrawn source cannot save',async t=>{
 const f=await fixture(t),run=finish(f),action=await pending(f.r,run.runId),count=f.observed.length;
 approve(f.r,action,false);
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(f.observed.length,count);
 assert.equal(f.r.store.get('SELECT state FROM runs WHERE id=?',run.runId).state,'cancelled');
 const next=finish(f),nextAction=await pending(f.r,next.runId);
 f.r.store.run("UPDATE artifacts SET body='corrupt' WHERE id=?",f.artifact.id);
 assert.throws(()=>approve(f.r,nextAction),e=>e.code.startsWith('ROLE_RETURN'));
 assert.equal(f.r.store.get('SELECT COUNT(*) n FROM artifacts WHERE run_id=?',next.runId).n,0);
});

test('offline preview is not sendable and stale receiver preview cannot send',async t=>{
 const f=await fixture(t),p=review(f),count=f.observed.length;
 f.r.connected=false;
 assert.equal(review(f).canSend,false);
 assert.equal(review(f).receiver,null);
 assert.throws(()=>finish(f,p),e=>e.code==='ROLE_RETURN_UNAVAILABLE');
 f.r.connected=true;
 f.r.profileSet({...profile,model:'synthetic-changed'},{continueContextFor:'iris'});
 assert.throws(()=>finish(f,p),e=>e.code==='ROLE_RETURN_CHANGED');
 assert.equal(f.observed.length,count);
});

test('oversized exact source stays visible but cannot be sent or truncated',async t=>{
 const f=await fixture(t,{body:'S'.repeat(8192)}),p=review(f),before=f.observed.length;
 assert.equal(p.source.body.length,8192);
 assert.equal(p.canSend,false);
 assert.throws(()=>finish(f,p),e=>e.code==='ROLE_RETURN_UNAVAILABLE');
 assert.equal(f.observed.length,before);
});

test('cumulative reservation failure leaves original task intact',async t=>{
 const f=await fixture(t),p=review(f);
 const count=f.r.store.get('SELECT COUNT(*) n FROM runs').n;
 f.r.store.run("UPDATE requests SET state='unknown',cost=NULL,upper_cost=21000000 WHERE id=(SELECT id FROM requests WHERE run_id=? LIMIT 1)",f.parent.runId);
 assert.throws(()=>finish(f,p),e=>e.code==='BUDGET_EXCEEDED');
 assert.equal(f.r.store.get('SELECT COUNT(*) n FROM runs').n,count);
 assert.equal(f.r.store.get('SELECT key FROM meta WHERE key=?','work_superseded:'+f.parent.runId),undefined);
 assert.ok(revisionBudgetUsage(f.r.store,f.parent.runId).held>=21000000);
});

test('ordinary task revision cannot reuse the old return authority',async t=>{
 const f=await fixture(t),p=review(f),before=f.observed.length;
 const preview=workPreview(f.r.store,f.parent.runId,{fixture:true,connected:true});
 command(f.r,'work.revise',{runId:f.parent.runId,changes:'A new ordinary task',previewFingerprint:preview.fingerprint});
 assert.throws(()=>review(f),e=>e.code==='ROLE_RETURN_SUPERSEDED');
 assert.throws(()=>finish(f,p),e=>e.code==='ROLE_RETURN_SUPERSEDED');
 // The ordinary revision itself may run; no finish command has been admitted.
 assert.equal(f.r.store.get("SELECT COUNT(*) n FROM meta WHERE key LIKE 'work_revision:%' AND json_extract(value,'$.returnDelivery') IS NOT NULL").n,0);
});

test('restart keeps explicit result review, revokes old pending approval, and never replays it',async t=>{
 const f=await fixture(t),run=finish(f),action=await pending(f.r,run.runId),count=f.observed.length;
 await f.r.close();
 const reopened=new Runtime(f.dir,{fixture:true,transport:f.transport});
 t.after(()=>reopened.close());
 const p=reopened.reviewRoleReturn({conversationId:'iris',artifactId:f.artifact.id,instruction:'Fresh explicit review'});
 assert.equal(p.receiver,null);assert.equal(p.canSend,false);
 assert.throws(()=>approve(reopened,action),e=>e.code==='APPROVAL_STALE');
 assert.equal(f.observed.length,count);
 reopened.profileSet(profile,{continueContextFor:'iris'});
 const fresh=reopened.reviewRoleReturn({conversationId:'iris',artifactId:f.artifact.id,instruction:'Fresh explicit review'});
 assert.equal(fresh.canSend,true);
 const sent=command(reopened,'work.finishReturn',{conversationId:'iris',artifactId:f.artifact.id,instruction:fresh.instruction,previewFingerprint:fresh.fingerprint});
 const proposal=await pending(reopened,sent.runId);approve(reopened,proposal,false);
 assert.equal(f.observed.length,count+1);
 assert.equal(parse(reopened.store.get('SELECT value FROM meta WHERE key=?','work_revision:'+sent.runId).value).previousRunId,run.runId);
});

test('lost or changed dedicated markers never downgrade a queued finish into ordinary tools',async t=>{
 const corruptions={
  'missing revision':(r,run)=>r.store.run('DELETE FROM meta WHERE key=?','work_revision:'+run.id),
  'revision and source marker both missing':(r,run)=>{
   r.store.run('DELETE FROM meta WHERE key=?','work_revision:'+run.id);
   r.store.run('UPDATE messages SET attachment=NULL WHERE id=?',run.source_message);
  },
  'missing return descriptor':(r,run)=>{
   const key='work_revision:'+run.id,value=parse(r.store.get('SELECT value FROM meta WHERE key=?',key).value);
   delete value.returnDelivery;r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(value),key);
  },
  'missing independent receipt':(r,run)=>r.store.run('DELETE FROM meta WHERE key=?','return_finish:'+run.id),
  'missing source marker':(r,run)=>r.store.run('UPDATE messages SET attachment=NULL WHERE id=?',run.source_message),
  'changed confirmed instruction':(r,run)=>r.store.run("UPDATE messages SET body='different confirmed instruction' WHERE id=?",run.source_message),
  'changed metadata instruction':(r,run)=>{
   const key='work_revision:'+run.id,value=parse(r.store.get('SELECT value FROM meta WHERE key=?',key).value);
   value.changes='different metadata instruction';r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(value),key);
  }
 };
 for(const [name,corrupt] of Object.entries(corruptions))await t.test(name,async t=>{
  const f=await fixture(t),before=f.observed.length,result=finish(f);
  const run=f.r.store.get('SELECT * FROM runs WHERE id=?',result.runId);
  corrupt(f.r,run);
  assert.throws(()=>f.r.buildContext(run,f.r.profile),e=>e.code==='ROLE_RETURN_CHANGED');
  assert.throws(()=>validateWorkMetadata(f.r.store.db));
  await wait(()=>f.r.store.get('SELECT state FROM runs WHERE id=?',run.id)?.state==='failed');
  assert.equal(f.observed.length,before);
  assert.equal(f.r.store.get('SELECT COUNT(*) n FROM requests WHERE run_id=?',run.id).n,0);
  assert.equal(f.r.store.get('SELECT COUNT(*) n FROM actions WHERE run_id=?',run.id).n,0);
 });
});

test('approval rechecks independent marker and normal historical workflows keep ordinary scope',async t=>{
 const f=await fixture(t);
 const ordinary=f.r.store.get('SELECT * FROM runs WHERE id=?',f.parent.runId);
 const context=f.r.buildContext(ordinary,f.r.profile);
 assert.ok(context.tools.some(tool=>tool.function.name==='delegate'));
 assert.ok(context.tools.some(tool=>tool.function.name==='remember'));
 validateWorkMetadata(f.r.store.db);
 const result=finish(f),action=await pending(f.r,result.runId),before=f.observed.length;
 f.r.store.run('DELETE FROM meta WHERE key=?','return_finish:'+result.runId);
 assert.throws(()=>approve(f.r,action),e=>e.code==='ROLE_RETURN_CHANGED');
 assert.throws(()=>approve(f.r,action,false),e=>e.code==='ROLE_RETURN_CHANGED');
 assert.equal(f.observed.length,before);
 assert.equal(f.r.store.get('SELECT COUNT(*) n FROM artifacts WHERE run_id=?',result.runId).n,0);
 // Even a copied valid return descriptor cannot turn an ordinary run into a dedicated mode.
 const descriptor=parse(f.r.store.get('SELECT value FROM meta WHERE key=?','work_revision:'+result.runId).value);
 f.r.store.run('INSERT INTO meta VALUES(?,?)','work_revision:'+ordinary.id,JSON.stringify(descriptor));
 assert.throws(()=>f.r.buildContext(ordinary,f.r.profile),e=>e.code==='ROLE_RETURN_CHANGED');
});

test('a finished file keeps its bytes when the local approval or source receipt is no longer verifiable',async t=>{
 const f=await fixture(t),run=finish(f);
 approve(f.r,await pending(f.r,run.runId));
 const row=f.r.store.get('SELECT id FROM artifacts WHERE run_id=?',run.runId);
 const read=()=>reviewLocalArtifact(f.r.store,f.r.artifact(row.id));
 assert.equal(read().returnOrigin.artifactId,f.artifact.id);
 const receipt=f.r.store.get("SELECT id,detail FROM audits WHERE run_id=? AND type='RoleReturnFinished'",run.runId);
 f.r.store.run('UPDATE audits SET detail=? WHERE id=?','{}',receipt.id);
 assert.equal(read().returnOrigin,null);
 assert.equal(read().returnOriginUnavailable,true);
 f.r.store.run('UPDATE audits SET detail=? WHERE id=?',receipt.detail,receipt.id);
 assert.equal(read().returnOrigin.sha256,f.artifact.sha256);
 f.r.store.run('DELETE FROM meta WHERE key=?','return_finish:'+run.runId);
 assert.equal(read().returnOrigin,null);
 assert.equal(read().returnOriginUnavailable,true);
 assert.equal(read().body,'IRIS_FINAL');
});

test('encrypted restore preserves the delivered file and its source while revoking a later pending save',async t=>{
 const f=await fixture(t),first=finish(f);
 approve(f.r,await pending(f.r,first.runId));
 const saved=f.r.store.get('SELECT id,sha256 FROM artifacts WHERE run_id=?',first.runId);
 const next=finish(f),proposal=await pending(f.r,next.runId),before=f.observed.length;
 const recoveryRoot=mkdtempSync(join(tmpdir(),'iris-return-restore-'));
 const recovery=new Recovery(recoveryRoot),archive=join(recoveryRoot,'synthetic.irisbackup');
 const phrase='Synthetic recovery phrase for this test only';
 let restored;
 try{
  recovery.export(f.r.store,archive,phrase);
  const prepared=recovery.prepare(archive,phrase);
  assert.equal(prepared.summary.artifacts,2);
  const hold=chargeHoldForRestore(f.r.store.usage());
  recovery.activate(prepared.restoreId,{chargeHold:hold});
  assert.equal(recovery.activate(prepared.restoreId,{chargeHold:hold}).repeated,true);
  restored=new Runtime(recovery.storePath(),{fixture:true,transport:f.transport});
  const local=reviewLocalArtifact(restored.store,restored.artifact(saved.id));
  assert.equal(local.body,'IRIS_FINAL');
  assert.equal(local.sha256,saved.sha256);
  assert.equal(local.returnOrigin?.artifactId,f.artifact.id);
  assert.equal(local.returnOrigin?.sha256,f.artifact.sha256);
  assert.equal(restored.artifact(f.artifact.id).body,'EXACT_CHILD_SOURCE');
  assert.equal(restored.reviewRoleReturn({conversationId:'iris',artifactId:f.artifact.id,instruction:'Recheck this delivery'}).canSend,false);
  assert.throws(()=>approve(restored,proposal),e=>e.code==='APPROVAL_STALE');
  assert.equal(restored.store.get('SELECT COUNT(*) n FROM artifacts WHERE run_id=?',next.runId).n,0);
  assert.equal(f.observed.length,before);
  const message=f.r.store.get('SELECT attachment FROM messages WHERE id=(SELECT source_message FROM runs WHERE id=?)',first.runId);
  f.r.store.message('iris','user','Unbound copy of a synthetic receipt',{attachment:parse(message.attachment)});
  assert.throws(()=>recovery.export(f.r.store,join(recoveryRoot,'unbound.irisbackup'),phrase),{code:'RESTORE_CONTENT'});
 }finally{
  if(restored)await restored.close();
  rmSync(recoveryRoot,{recursive:true,force:true});
 }
});
