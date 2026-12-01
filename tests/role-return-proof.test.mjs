import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {hash,id,json,time} from '../core/util.mjs';
import {resolveRoleReturn} from '../core/role-return.mjs';
import {context} from '../core/context.mjs';

function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'iris-return-proof-'));
 const runtime=new Runtime(dir,{fixture:true});
 t.after(async()=>{await runtime.close();rmSync(dir,{recursive:true,force:true});});
 return runtime;
}
function approvedEffect(runtime,type,args,run){
 const store=runtime.store,actionId=id(),signature=hash({type,args});
 const result=store.tx(()=>runtime.effect(type,args,run));
 store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',actionId,run.id,run.conversation_id,id(),type,json(args),'approved',run.epoch,signature,json(result),time());
 store.audit(run.id,'ActionApproved',{actionId,type,signature});
 return result;
}
function delivered(runtime,{roleId,filename='交件.md',body='本次合成安排：十点会面。'}={}){
 const s=runtime.store;
 const source=s.message('iris','user','请核对本次会面安排');
 const parentId=s.tx(()=>runtime.newRun('iris',source));
 const parent=s.get('SELECT * FROM runs WHERE id=?',parentId);
 if(!roleId)roleId=s.tx(()=>runtime.effect('create_role',{name:'核对员',purpose:'仅核对交接任务',avatar:2},parent)).roleId;
 const role=s.conversation(roleId);
 const args={roleId,task:'核对此次安排并保存',expectedRoleRevision:role.revision,recipient:{id:role.id,name:role.name,avatar:role.avatar,purpose:role.purpose}};
 const delegation=approvedEffect(runtime,'delegate',args,parent);
 const child=s.get('SELECT * FROM runs WHERE id=?',delegation.runId);
 const file=approvedEffect(runtime,'create_artifact',{filename,body,dependencies:{memoryRefs:[],priceRefs:[]}},child);
 s.run("UPDATE runs SET state='completed' WHERE id=?",child.id);
 s.run("UPDATE runs SET state='running' WHERE id=?",parent.id);
 runtime.notifyParent(child.id,true);
 return {parent,child,roleId,file};
}

test('proof binds approved historical identity, file bytes and stable digest',t=>{
 const r=setup(t),d=delivered(r);
 const first=resolveRoleReturn(r.store,{conversationId:'iris',artifactId:d.file.artifactId});
 assert.match(first.sourceDigest,/^[a-f0-9]{64}$/);
 r.store.run('UPDATE conversations SET name=? WHERE id=?','后来改名',d.roleId);
 const again=resolveRoleReturn(r.store,{conversationId:'iris',artifactId:d.file.artifactId});
 assert.equal(again.roleName,'核对员');
 assert.equal(again.sourceDigest,first.sourceDigest);
 assert.equal(again.body,'本次合成安排：十点会面。');
});

test('same role and filename do not expand model access to another delegation',t=>{
 const r=setup(t),a=delivered(r),b=delivered(r,{roleId:a.roleId,body:'另一次独立安排。'});
 assert.throws(()=>r.validateTool('read_role_result',{runId:a.child.id},b.parent));
 assert.throws(()=>r.readTool('read_artifact',{artifactId:a.file.artifactId},b.parent,{memoryRefs:[],priceRefs:[]}));
 const profile={contextTokens:32000,outputTokens:512};
 const assembled=context(r.store,b.parent,profile,{scopeRunOnly:true});
 assert.ok(!assembled.messages[0].content.includes(a.child.id));
 assert.ok(assembled.messages[0].content.includes(b.child.id));
});

test('legacy notice uses unique actual file intersection and survives rename',t=>{
 const r=setup(t),d=delivered(r),s=r.store;
 const notice=s.all("SELECT * FROM messages WHERE run_id=? AND role='system'",d.parent.id).find(m=>JSON.parse(m.attachment??'null')?.type==='role_result');
 const attachment=JSON.parse(notice.attachment);
 delete attachment.childRunId;
 attachment.roleName='旧显示名字';
 s.run('UPDATE messages SET attachment=? WHERE id=?',json(attachment),notice.id);
 assert.equal(resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}).roleName,'核对员');
 attachment.artifacts=[{id:'missing',filename:'交件.md'}];
 s.run('UPDATE messages SET attachment=? WHERE id=?',json(attachment),notice.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
});

test('incomplete, changed bytes, wrong conversation and changed approval are rejected',t=>{
 const r=setup(t),d=delivered(r),s=r.store;
 assert.throws(()=>resolveRoleReturn(s,{conversationId:d.roleId,artifactId:d.file.artifactId}));
 s.run("UPDATE runs SET state='interrupted' WHERE id=?",d.child.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
 s.run("UPDATE runs SET state='completed' WHERE id=?",d.child.id);
 s.run('UPDATE artifacts SET body=? WHERE id=?','改变后的字节',d.file.artifactId);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
 s.run('UPDATE artifacts SET body=? WHERE id=?','本次合成安排：十点会面。',d.file.artifactId);
 s.run("UPDATE actions SET args=? WHERE run_id=? AND type='delegate'",json({roleId:d.roleId,task:'变更未批准任务'}),d.parent.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
});

test('ordinary revision cannot bypass history; exact dedicated revision can, until source changes',t=>{
 const r=setup(t),d=delivered(r),s=r.store;
 const proof=resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId});
 const source=s.message('iris','user','只用已返回文件定稿',{attachment:{type:'work_revision'}});
 const revisionId=s.tx(()=>r.newRun('iris',source));
 const metadata={format:1,revision:2,previousRunId:d.parent.id};
 s.run('INSERT INTO meta VALUES(?,?)','work_revision:'+revisionId,json(metadata));
 s.run('INSERT INTO meta VALUES(?,?)','work_superseded:'+d.parent.id,json({newRunId:revisionId,revision:2}));
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId},{allowFinishRunId:revisionId}));
 metadata.returnDelivery={format:1,parentRunId:d.parent.id,childRunId:d.child.id,artifactId:d.file.artifactId,sourceDigest:proof.sourceDigest};
 s.run('UPDATE meta SET value=? WHERE key=?',json(metadata),'work_revision:'+revisionId);
 assert.equal(resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId},{allowFinishRunId:revisionId}).sourceDigest,proof.sourceDigest);
 s.run('UPDATE messages SET body=? WHERE id=?','原始资料已经变更',d.child.source_message);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId},{allowFinishRunId:revisionId}));
});

test('partial withdrawal invalidates only files that actually depend on the withdrawn fact',t=>{
 const r=setup(t),a=delivered(r),s=r.store;
 const saved=s.tx(()=>r.effect('remember',{body:'会面地点是A'},a.parent));
 const memory=s.get('SELECT * FROM memories WHERE id=?',saved.memoryId);
 const key='artifact_provenance:'+a.file.artifactId;
 const provenance=JSON.parse(s.get('SELECT value FROM meta WHERE key=?',key).value);
 provenance.memoryRefs=[{id:memory.id,revision:memory.revision,sourceId:memory.source_id,sourceHash:memory.source_hash,bodyHash:hash(memory.body)}];
 s.run('UPDATE meta SET value=? WHERE key=?',json(provenance),key);
 const b=delivered(r,{roleId:a.roleId,body:'不依赖上述记忆的独立结果。'});
 assert.ok(resolveRoleReturn(s,{conversationId:'iris',artifactId:a.file.artifactId}));
 s.run("UPDATE memories SET state='forgotten' WHERE id=?",memory.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:a.file.artifactId}));
 assert.ok(resolveRoleReturn(s,{conversationId:'iris',artifactId:b.file.artifactId}));
});

test('notice requires published complete same-segment exact file and signed grant binding',t=>{
 const r=setup(t),d=delivered(r),s=r.store;
 const key='parent_notice:'+d.child.id;
 const publication=JSON.parse(s.get('SELECT value FROM meta WHERE key=?',key).value);
 const notice=s.get('SELECT * FROM messages WHERE id=?',publication.messageId);
 const attachment=JSON.parse(notice.attachment);
 for(const patch of [{published:false},{messageId:'not-this-notice'},{grantId:'other-grant'},{signature:'0'.repeat(64)}]){
  s.run('UPDATE meta SET value=? WHERE key=?',json({...publication,...patch}),key);
  assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
 }
 s.run('UPDATE meta SET value=? WHERE key=?',json(publication),key);
 s.run("UPDATE messages SET status='partial' WHERE id=?",notice.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
 s.run("UPDATE messages SET status='complete',segment=segment+1 WHERE id=?",notice.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
 s.run('UPDATE messages SET segment=? WHERE id=?',d.parent.segment,notice.id);
 attachment.artifacts[0].filename='同id但错误文件名.md';
 s.run('UPDATE messages SET attachment=? WHERE id=?',json(attachment),notice.id);
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
});

test('ambiguous legacy publications and duplicated signed approvals fail closed',t=>{
 const r=setup(t),d=delivered(r),s=r.store;
 const publication=JSON.parse(s.get('SELECT value FROM meta WHERE key=?','parent_notice:'+d.child.id).value);
 const notice=s.get('SELECT * FROM messages WHERE id=?',publication.messageId);
 const attachment=JSON.parse(notice.attachment);
 delete attachment.childRunId;
 s.run('UPDATE messages SET attachment=? WHERE id=?',json(attachment),notice.id);
 const duplicateNotice=s.message('iris','system','重复的旧交件通知',{runId:d.parent.id,attachment});
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
 s.run('DELETE FROM messages WHERE id=?',duplicateNotice);
 const approval=s.get("SELECT * FROM audits WHERE run_id=? AND type='ActionApproved'",d.parent.id);
 s.audit(d.parent.id,'ActionApproved',JSON.parse(approval.detail));
 assert.throws(()=>resolveRoleReturn(s,{conversationId:'iris',artifactId:d.file.artifactId}));
});

test('result directory uses root index with thousands of unrelated tasks and supports preview runs',t=>{
 const r=setup(t),d=delivered(r),s=r.store;
 s.tx(()=>{
  for(let n=0;n<4000;n++){
   const runId='unrelated-run-'+n;
   s.run("INSERT INTO runs(id,root_id,conversation_id,source_message,parent_run,state,epoch,segment,created_at,updated_at) VALUES(?,?,?, ?,NULL,'completed',0,0,?,?)",runId,runId,'iris',d.parent.source_message,time(),time());
  }
 });
 const previous="SELECT id FROM runs WHERE parent_run=? AND state='completed' ORDER BY updated_at DESC LIMIT 8";
 const indexed="SELECT id FROM runs WHERE root_id=? AND parent_run=? AND state='completed' ORDER BY updated_at DESC LIMIT 8";
 const oldPlan=s.all('EXPLAIN QUERY PLAN '+previous,d.parent.id).map(row=>row.detail).join(';');
 const newPlan=s.all('EXPLAIN QUERY PLAN '+indexed,d.parent.root_id,d.parent.id).map(row=>row.detail).join(';');
 assert.match(oldPlan,/SCAN runs/);
 assert.match(newPlan,/SEARCH runs USING INDEX runs_work_root/);
 const elapsed=(sql,args)=>{const start=performance.now();for(let n=0;n<200;n++)s.all(sql,...args);return performance.now()-start;};
 const oldMs=elapsed(previous,[d.parent.id]),newMs=elapsed(indexed,[d.parent.root_id,d.parent.id]);
 t.diagnostic(JSON.stringify({unrelatedRuns:4000,iterations:200,oldPlan,newPlan,oldMs,newMs}));
 const preview={...d.parent};delete preview.root_id;
 const assembled=context(s,preview,{contextTokens:32000,outputTokens:512},{scopeRunOnly:true});
 assert.ok(assembled.messages[0].content.includes(d.child.id));
});
