import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {messageRecord} from '../core/conversation-records.mjs';
import {id} from '../core/util.mjs';

function setup(t,transport) {
  const dir=mkdtempSync(join(tmpdir(),'iris-used-fact-'));
  const r=new Runtime(dir,{fixture:true,transport});
  r.profileSet({endpoint:'http://127.0.0.1:7200/v1/chat/completions',model:'paper-a',
    inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256});
  t.after(async()=>{await r.close();rmSync(dir,{recursive:true,force:true});});
  const source=r.store.message('iris','user','周报在周三交，标题写项目名。');
  const run=r.store.get('SELECT * FROM runs WHERE id=?',r.newRun('iris',source));
  const fact=r.effect('remember',{body:'周报在周三交'},run),sibling=r.effect('remember',{body:'标题写项目名'},run);
  r.store.run("UPDATE runs SET state='completed' WHERE id=?",run.id);
  const receipt=m=>r.store.get("SELECT id FROM messages WHERE json_valid(attachment) AND json_extract(attachment,'$.memoryId')=? ORDER BY rowid DESC LIMIT 1",m.memoryId).id;
  const review=(owner,receiptId)=>messageRecord(r.store,{conversationId:owner,messageId:receiptId});
  const envelope=(record,owner='iris')=>({id:id(),kind:'memory.withdraw',payload:{
    conversationId:owner,receiptId:record.id,expectedRevision:record.current.revision,reviewFingerprint:record.withdrawalFingerprint}});
  return {r,source,run,fact,sibling,receipt,review,envelope};
}

async function waitFor(check) {
  for(let i=0;i<500;i++){if(check())return;await new Promise(ok=>setTimeout(ok,3));}
  assert.fail('Synthetic run missed expected state');
}

test('withdrawal is bound to the displayed receipt, current source, owner and version; replay commits once',t=>{
  const {r,source,run,fact,sibling,receipt,review,envelope}=setup(t);
  r.disconnect();
  const original=receipt(fact),initial=envelope(review('iris',original));
  const role=r.effect('create_role',{name:'校对',purpose:'检查标题',avatar:2},run);
  assert.throws(()=>r.command({...initial,payload:{...initial.payload,conversationId:role.roleId}}),{code:'RECORD_SCOPE'});
  const child=r.store.get('SELECT * FROM runs WHERE id=?',r.newRun(role.roleId,r.store.message(role.roleId,'user','隔离的角色记录')));
  const childFact=r.effect('remember',{body:'隔离的角色记录'},child);
  const readonly=review(role.roleId,receipt(childFact));
  assert.equal(readonly.editable,false);assert.equal(readonly.withdrawalFingerprint,null);
  assert.throws(()=>r.command(envelope(readonly,role.roleId)),{code:'MEMORY_SCOPE'});
  r.command({id:id(),kind:'memory.correct',payload:{conversationId:'iris',receiptId:original,expectedRevision:1,body:'交期改成周四'}});
  assert.throws(()=>r.command(initial),{code:'MEMORY_STALE'});
  const previousReceipt=review('iris',original),latestReceipt=review('iris',receipt(fact));
  assert.equal(previousReceipt.state,'updated');assert.notEqual(previousReceipt.withdrawalFingerprint,latestReceipt.withdrawalFingerprint);
  const latest=envelope(latestReceipt);
  assert.throws(()=>r.command({...latest,payload:{...latest.payload,receiptId:original}}),{code:'MEMORY_STALE'});
  const apply=envelope(previousReceipt);
  assert.deepEqual(r.command(apply),{withdrawn:true,revision:3});assert.deepEqual(r.command(apply),{withdrawn:true,revision:3});
  assert.throws(()=>r.command({...apply,id:id()}),{code:'MEMORY_SCOPE'});
  assert.equal(r.store.get("SELECT count(*) n FROM audits WHERE type='MemoryWithdrawn'").n,1);
  assert.equal(r.store.get('SELECT body FROM messages WHERE id=?',source).body,'周报在周三交，标题写项目名。');
  assert.deepEqual([review('iris',original).state,review('iris',receipt(sibling)).state],['withdrawn','current']);
  assert.equal(r.store.get('SELECT count(*) n FROM requests').n,0);
});

test('a damaged current source cannot authorize release from an older receipt',t=>{
  const {r,fact,receipt,review,envelope}=setup(t);
  const receiptId=receipt(fact),stale=envelope(review('iris',receiptId));
  r.store.run("UPDATE messages SET role='assistant' WHERE id=(SELECT source_id FROM memories WHERE id=?)",fact.memoryId);
  const damaged=review('iris',receiptId);assert.equal(damaged.editable,false);assert.equal(damaged.withdrawalFingerprint,null);
  assert.throws(()=>r.command(stale),{code:'MEMORY_SCOPE'});
  assert.equal(r.store.get('SELECT state FROM memories WHERE id=?',fact.memoryId).state,'active');
});

test('failed local write preserves live approval; successful withdrawal revokes it and excludes the old fact from retrieval',async t=>{
  const {r,fact,receipt,review,envelope}=setup(t,async function*(){
    yield {type:'tool',id:'file',name:'create_artifact',args:{filename:'周报.md',body:'周报在周三交'}};
    yield {type:'usage',input:80,output:16};yield {type:'done'};
  });
  const action=r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:'起草周报'}});
  const pending=()=>r.store.get("SELECT * FROM actions WHERE run_id=? AND state='pending'",action.runId);
  await waitFor(pending);const before=pending(),apply=envelope(review('iris',receipt(fact)));
  const epoch=r.store.conversation('iris').epoch;
  r.store.db.exec("CREATE TEMP TRIGGER test_fail_receipt BEFORE INSERT ON audits WHEN NEW.type='MemoryWithdrawn' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END");
  assert.throws(()=>r.command(apply),/fixture write failure/);
  assert.equal(r.store.conversation('iris').epoch,epoch);assert.equal(pending().id,before.id);
  assert.equal(r.reviewable(pending()),true);assert.equal(review('iris',receipt(fact)).state,'current');
  r.store.db.exec('DROP TRIGGER test_fail_receipt');
  r.command(apply);r.command(apply);
  assert.equal(r.store.get('SELECT state FROM runs WHERE id=?',action.runId).state,'cancelled');
  assert.equal(r.store.get('SELECT state FROM actions WHERE id=?',before.id).state,'revoked');
  assert.equal(r.continuations.has(action.runId),false);
  assert.throws(()=>r.command({id:id(),kind:'approve',payload:{actionId:before.id,approved:true,originConversationId:'iris',expectedSignature:before.signature}}),{code:'APPROVAL_STALE'});
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n,0);
  const run=r.store.get('SELECT * FROM runs WHERE id=?',action.runId);
  assert.equal(r.readTool('recall',{query:'周报在周三交'},run,{memoryRefs:[]}).items.length,0);
  assert.deepEqual(r.readTool('recall',{query:'标题'},run,{memoryRefs:[]}).items.map(x=>x.body),['标题写项目名']);
  assert.equal(r.store.get('SELECT count(*) n FROM requests').n,1);
});

test('in-flight withdrawal aborts remaining work and retains the unknown usage reservation',async t=>{
  let started=false;
  const {r,fact,receipt,review,envelope}=setup(t,async function*(profile,ctx,{signal}){
    started=true;yield {type:'text',text:'正在起草'};
    if(!signal.aborted)await new Promise(done=>signal.addEventListener('abort',done,{once:true}));
  });
  const {runId}=r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:'等候回执'}});
  await waitFor(()=>started);
  const q=r.store.get('SELECT * FROM requests WHERE run_id=?',runId);assert.equal(q.state,'claimed');
  r.command(envelope(review('iris',receipt(fact))));await waitFor(()=>!r.driving.has(runId));
  const after=r.store.get('SELECT * FROM requests WHERE id=?',q.id);
  assert.equal(after.state,'unknown');assert.ok(q.upper_cost>0);assert.equal(after.upper_cost,q.upper_cost);assert.equal(after.cost,null);
  assert.equal(r.store.get('SELECT state FROM runs WHERE id=?',runId).state,'cancelled');
  assert.equal(r.store.get('SELECT count(*) n FROM requests').n,1);
});
