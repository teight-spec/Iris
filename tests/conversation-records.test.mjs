import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {id,hash} from '../core/util.mjs';
import {messageRecord,taskRecord} from '../core/conversation-records.mjs';
import {workPreview} from '../core/work.mjs';
import {context} from '../core/context.mjs';
import {inspectDatabase} from '../core/recovery.mjs';

const profile={endpoint:'http://127.0.0.1:7000/v1/chat/completions',model:'paper-a',inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256};
const send=(r,value)=>r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:value}});
async function wait(check){for(let i=0;i<600;i++){if(check())return;await new Promise(r=>setTimeout(r,3));}throw Error('timed out');}
function setup(t,transport) {
  const dir=mkdtempSync(join(tmpdir(),'iris-thread-test-'));
  const r=new Runtime(dir,{fixture:true,transport});
  r.profileSet(profile);t.after(async()=>{await r.close();rmSync(dir,{recursive:true,force:true});});return r;
}
function seedFact(r){
  const source=r.store.message('iris','user','交付日期周一。附件 PDF。');
  const runId=r.newRun('iris',source),run=r.store.get('SELECT * FROM runs WHERE id=?',runId);
  const fact=r.effect('remember',{body:'交付日期周一'},run),sibling=r.effect('remember',{body:'附件 PDF'},run);
  r.store.run("UPDATE runs SET state='completed' WHERE id=?",runId);
  const receipt=r.store.get("SELECT * FROM messages WHERE json_valid(attachment) AND json_extract(attachment,'$.memoryId')=?",fact.memoryId);
  return {run,source,receipt,fact,sibling};
}
test('original receipt resolves R6 versions only from matching committed evidence; local correction is atomic and scoped',t=>{
  const r=setup(t),{run,source,receipt,fact,sibling}=seedFact(r);
  const a=JSON.parse(receipt.attachment);delete a.revision;
  r.store.run('UPDATE messages SET attachment=? WHERE id=?',JSON.stringify(a),receipt.id);
  const selection={conversationId:'iris',messageId:receipt.id};
  assert.equal(messageRecord(r.store,selection).state,'unknown');
  r.store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),run.id,'iris','fixture','remember',JSON.stringify({body:a.body}),'approved',run.epoch,hash({type:'remember',args:{body:a.body}}),JSON.stringify(fact),run.created_at);
  assert.equal(messageRecord(r.store,selection).recorded.revision,1);
  const change={id:id(),kind:'memory.correct',payload:{conversationId:'iris',receiptId:receipt.id,expectedRevision:1,body:'交付日期周三'}};
  r.connected=false;
  const result=r.command(change);
  assert.equal(r.command(change).revision,result.revision);
  const record=messageRecord(r.store,selection);
  assert.deepEqual([record.state,record.recorded.body,record.current.body],['updated','交付日期周一','交付日期周三']);
  assert.equal(record.current.source,'交付日期周三');
  assert.equal(r.store.get('SELECT revision FROM memories WHERE id=?',sibling.memoryId).revision,1);
  assert.ok(r.store.get('SELECT source_id FROM suppressed WHERE source_id=?',source));
  assert.throws(()=>r.command({...change,id:id()}),{code:'MEMORY_STALE'});
  assert.throws(()=>messageRecord(r.store,{...selection,conversationId:'prices'}),{code:'RECORD_SCOPE'});
  assert.equal(r.store.get('SELECT count(*) n FROM requests').n,0);
  assert.equal(r.store.get('SELECT count(*) n FROM runs').n,1);
  assert.equal(r.store.get("SELECT count(*) n FROM messages WHERE status='local_note'").n,1);
  r.store.db.exec('PRAGMA wal_checkpoint(FULL)');
  assert.ok(inspectDatabase(join(r.store.directory,'iris.sqlite')));
});
test('older page uses original request, owner and date; missing attribution stays unknown after a switch',async t=>{
  const r=setup(t,async function*(){yield {type:'text',text:'周一交付'};yield {type:'usage',input:21,output:7};yield {type:'done'};});
  const sent=send(r,'排好合成交付日');
  await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',sent.runId).state==='completed');
  const row=r.store.get("SELECT * FROM messages WHERE role='assistant'");
  for(let i=0;i<86;i++)r.store.message('iris','system','归档位置 '+i);
  r.profileSet({...profile,model:'paper-b'});
  const snap=r.snapshot('iris'),old=r.store.history('iris',snap.messages[0].sequence);
  assert.equal(snap.hasEarlier,true);
  assert.equal(old.items.find(m=>m.id===row.id).provider.model,'paper-a');
  const sel={conversationId:'iris',messageId:row.id},rec=messageRecord(r.store,sel);
  assert.deepEqual([rec.actor,rec.model.model,rec.usage.input,rec.input],['Iris','paper-a',21,'排好合成交付日']);
  r.store.run("UPDATE requests SET profile_snapshot='{}' WHERE id=?",row.request_id);
  assert.equal(messageRecord(r.store,sel).model,null);
  assert.throws(()=>taskRecord(r.store,{conversationId:'prices',runId:sent.runId}),{code:'RECORD_SCOPE'});
});
test('unverifiable or changed pending proposal offers no approval and creates no effect',async t=>{
  let memoryId;const r=setup(t,async function*(){yield {type:'tool',name:'forget',id:'note',args:{memoryId}};yield {type:'usage',input:10,output:4};yield {type:'done'};});
  const src=r.store.message('iris','user','校对一页'),rid=r.store.tx(()=>r.newRun('iris',src));r.store.run("UPDATE runs SET state='running' WHERE id=?",rid);memoryId=r.store.tx(()=>r.effect('remember',{body:'校对一页'},r.store.get('SELECT * FROM runs WHERE id=?',rid))).memoryId;r.store.run("UPDATE runs SET state='completed' WHERE id=?",rid);
  const sent=send(r,'撤回校样');await wait(()=>r.snapshot().actions.length>0);
  const a=r.snapshot().actions[0],approve=()=>r.command({id:id(),kind:'approve',payload:{actionId:a.id,approved:true,originConversationId:'iris',expectedSignature:a.signature}});
  assert.equal(a.reviewable,true);
  r.store.run('UPDATE actions SET type=? WHERE id=?','unavailable_note_style',a.id);
  assert.equal(r.snapshot().actions[0].reviewable,false);
  assert.throws(approve,{code:'APPROVAL_UNVERIFIED'});
  r.store.run('UPDATE actions SET type=?,args=? WHERE id=?',a.type,JSON.stringify({...a.args,body:'另一份校样'}),a.id);
  assert.equal(r.snapshot().actions[0].reviewable,false);assert.throws(approve,{code:'APPROVAL_UNVERIFIED'});
  assert.equal(r.store.get('SELECT COUNT(*) n FROM artifacts').n,0);
  r.command({id:id(),kind:'stop',payload:{runId:sent.runId}});
});
test('changing receiving model invalidates open revision review and closes old catalog and lookup scope',t=>{
  const r=setup(t),{run,fact}=seedFact(r);
  const file=r.effect('create_artifact',{filename:'前段校样.md',body:'本机原文'},run);
  const old=workPreview(r.store,run.id);
  r.profileSet({...profile,model:'paper-b'});
  const mid=r.store.message('iris','user','开始当前话题'),rid=r.newRun('iris',mid),fresh=r.store.get('SELECT * FROM runs WHERE id=?',rid);
  assert.throws(()=>r.command({id:id(),kind:'work.revise',payload:{runId:run.id,changes:'继续',previewFingerprint:old.fingerprint}}),{code:'WORK_CHANGED'});
  const req=context(r.store,fresh,r.profile);
  assert.ok(!JSON.stringify(req.messages).includes('前段校样'));
  const state={memoryRefs:[],priceRefs:[]};
  assert.equal(r.readTool('recall',{query:'交付'},fresh,state).items.length,0);
  assert.throws(()=>r.readTool('read_artifact',{artifactId:file.artifactId},fresh,state),{code:'ARTIFACT_SCOPE'});
  assert.throws(()=>r.shareableMemory(fact.memoryId,'iris',fresh),{code:'MEMORY_SCOPE'});
  assert.equal(r.artifact(file.artifactId).body,'本机原文');
  assert.equal(r.store.get('SELECT count(*) n FROM requests').n,0);
});

test('an earlier stopped request keeps the correct execution record on an older conversation page',async t=>{
  const r=setup(t,async function*(){
    yield {type:'tool',id:'style',name:'sample_layout_choice',args:{theme:'paper'}};
    yield {type:'done'};
  });
  const run=send(r,'检查样张版式');
  await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',run.runId)?.state==='failed');
  for(let i=0;i<83;i++)r.store.message('iris','system','后续本机记录 '+i);
  const latest=r.snapshot('iris'),older=r.store.history('iris',latest.messages[0].sequence);
  const message=older.items.find(row=>row.role==='user'&&row.body==='检查样张版式');
  assert.equal(message.outcome.id,run.runId);
  assert.equal(message.outcome.state,'failed');
  assert.match(message.outcome.reason,/TOOL_DENIED/);
  assert.equal(taskRecord(r.store,{conversationId:'iris',runId:message.outcome.id}).goal,message.body);
  assert.ok(!r.snapshot('prices').messages.some(row=>row.outcome));
  assert.equal(r.store.get('SELECT COUNT(*) n FROM actions').n,0);
});
