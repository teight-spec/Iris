import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {id,time,hash} from '../core/util.mjs';
import {clearPendingHandoff} from '../core/context-handoff.mjs';

const input={endpoint:'https://synthetic.example/chat/completions',model:'synthetic',
 inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:256};
async function wait(predicate){
 for(let attempt=0;attempt<500;attempt++){
  if(predicate())return;
  await new Promise(resolve=>setTimeout(resolve,2));
 }
 throw new Error('bounded synthetic wait expired');
}
const command=(app,kind,payload)=>app.command({id:id(),kind,payload});
async function setup(t){
 const directory=mkdtempSync(join(tmpdir(),'iris-reopen-handoff-'));
 const requests=[];
 let keyReads=0,changes=0;
 const options={key:()=>{keyReads++;return 'SYNTHETIC_KEY';},onChange:()=>{changes++;},
  transport:async function*(_profile,context){
   requests.push(context);
   yield {type:'text',text:'合成答复'};
   yield {type:'usage',input:10,output:5};
   yield {type:'done'};
  }};
 let app=new Runtime(directory,options);
 app.profileSet(input);
 const sent=command(app,'send',{conversationId:'iris',text:'交期改为12月22日，每箱9件'});
 await wait(()=>app.store.get('SELECT state FROM runs WHERE id=?',sent.runId).state==='completed'&&!app.tasks.size);
 command(app,'draft',{conversationId:'iris',body:'请按新约束生成装箱说明'});
 const preview=app.previewHandoff({conversationId:'iris'});
 command(app,'context.handoff.stage',{conversationId:'iris',expectedEpoch:preview.epoch,
  receiver:preview.receiver.fingerprint,items:preview.candidates.map(({id,digest})=>({id,digest}))});
 await app.close();
 app=new Runtime(directory,options);
 t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
 const payload=()=>({conversationId:'iris',selectionId:app.contextStatus('iris').handoff.selectionId,
  expectedEpoch:app.store.conversation('iris').epoch,
  expectedDraftRevision:app.store.get('SELECT revision FROM drafts WHERE conversation_id=?','iris').revision,
  receiver:app.profile.fingerprint});
 return {get app(){return app;},requests,sent,payload,get keyReads(){return keyReads;},get changes(){return changes;},
  async reopen(){await app.close();app=new Runtime(directory,options);}};
}

function stamp(app){
 return JSON.stringify({conversations:app.store.all('SELECT * FROM conversations ORDER BY id'),
  drafts:app.store.all('SELECT * FROM drafts'),meta:app.store.all('SELECT * FROM meta ORDER BY key'),
  runs:app.store.all('SELECT * FROM runs'),messages:app.store.all('SELECT * FROM messages'),
  connected:!!app.connected,profile:app.profile});
}

test('reopened reviewed draft is reconnectable without text; reconnect preserves draft and sends nothing',async t=>{
 const fixture=await setup(t),app=fixture.app;
 const pending=app.contextStatus('iris').handoff;
 assert.equal(pending.state,'reconnectable');
 assert.equal(pending.usable,false);
 assert.ok(pending.items.every(item=>!Object.hasOwn(item,'text')));
 const beforeDraft=app.store.get('SELECT * FROM drafts WHERE conversation_id=?','iris');
 const beforeFloor=Number(app.store.get('SELECT value FROM meta WHERE key=?','connection_floor:iris').value);
 const beforeOther=app.store.conversation('prices');
 const keyReads=fixture.keyReads;
 const prepared=app.prepareHandoffReconnect(fixture.payload());
 assert.equal(prepared.profile.fingerprint,app.profile.fingerprint);
 assert.ok(!JSON.stringify(prepared).includes('每箱9件'));
 const old=fixture.payload();
 const resumed=app.resumeHandoff(old);
 assert.equal(fixture.requests.length,1);
 assert.equal(fixture.keyReads,keyReads);
 assert.equal(resumed.resumed,true);
 assert.notEqual(resumed.selectionId,old.selectionId);
 assert.equal(app.contextStatus('iris').handoff.state,'ready');
 assert.equal(app.contextStatus('iris').handoff.usable,true);
 assert.deepEqual(app.store.get('SELECT * FROM drafts WHERE conversation_id=?','iris'),beforeDraft);
 assert.equal(Number(app.store.get('SELECT value FROM meta WHERE key=?','connection_floor:iris').value),beforeFloor);
 assert.equal(app.store.conversation('prices').segment,beforeOther.segment+1);
 assert.ok(Number(app.store.get('SELECT value FROM meta WHERE key=?','connection_floor:prices').value)>=beforeOther.segment);
 assert.throws(()=>app.resumeHandoff(old),{code:'HANDOFF_RECONNECT_STATE'});
 const epoch=app.store.conversation('iris').epoch;
 assert.throws(()=>command(app,'draft.send',{conversationId:'iris',expectedEpoch:epoch,
  expectedRevision:beforeDraft.revision,expectedSelection:old.selectionId}),{code:'HANDOFF_SELECTION_CHANGED'});
 command(app,'draft.send',{conversationId:'iris',expectedEpoch:epoch,
  expectedRevision:beforeDraft.revision,expectedSelection:resumed.selectionId});
 await wait(()=>fixture.requests.length===2);
 const next=JSON.stringify(fixture.requests[1]);
 assert.ok(next.includes('每箱9件'));
 assert.ok(next.includes('请按新约束生成装箱说明'));
});

test('source withdrawal is genuinely invalid and neither reconnect nor send can consume the draft',async t=>{
 const fixture=await setup(t),app=fixture.app;
 const payload=fixture.payload();
 app.store.run('INSERT INTO suppressed VALUES(?,?,?)',fixture.sent.messageId,'withdrawn',time());
 const before=stamp(app),changes=fixture.changes;
 const pending=app.contextStatus('iris').handoff;
 assert.equal(pending.state,'invalid');
 assert.ok(pending.items.every(item=>!Object.hasOwn(item,'text')));
 assert.throws(()=>app.resumeHandoff(payload),{code:'HANDOFF_RECONNECT_CHANGED'});
 assert.equal(stamp(app),before);
 assert.equal(fixture.changes,changes);
 assert.equal(fixture.requests.length,1);
});

test('async-credential gap mutations reject before any connection or task side effect',async t=>{
 for(const mode of ['draft','selection','receiver','epoch']){
  const fixture=await setup(t),app=fixture.app;
  const payload=fixture.payload();
  app.prepareHandoffReconnect(payload);
  if(mode==='draft')command(app,'draft',{conversationId:'iris',body:'用户在另一窗口修改了草稿'});
  if(mode==='selection')clearPendingHandoff(app.store,'iris',{expectedSelection:payload.selectionId});
  if(mode==='receiver')app.store.run('UPDATE meta SET value=? WHERE key=?',
   JSON.stringify({...app.profile,model:'changed'}),'profile');
  if(mode==='epoch')app.store.run('UPDATE conversations SET epoch=epoch+1 WHERE id=?','iris');
  const before=stamp(app),changes=fixture.changes;
  assert.throws(()=>app.resumeHandoff(payload));
  assert.equal(stamp(app),before);
  assert.equal(fixture.changes,changes);
  assert.equal(fixture.requests.length,1);
 }
});

test('strict reconnect shape forbids endpoint substitution, unknown keys and cross-conversation scope',async t=>{
 const fixture=await setup(t),app=fixture.app;
 const payload=fixture.payload();
 for(const value of [{...payload,endpoint:'https://other.example'},
  {...payload,conversationId:'prices'},{...payload,receiver:'0'.repeat(64)},
  {...payload,expectedDraftRevision:-1},{...payload,selectionId:'wrong'},
  {conversationId:'iris'}]){
  const before=stamp(app);
  assert.throws(()=>app.prepareHandoffReconnect(value));
  assert.equal(stamp(app),before);
 }
});

test('reconnect rejects live tasks without stopping them or reviving historical permissions',async t=>{
 const fixture=await setup(t),app=fixture.app;
 const payload=fixture.payload();
 const source=app.store.message('prices','user','另一个本机工作');
 const runId=app.newRun('prices',source);
 const before=stamp(app);
 assert.throws(()=>app.resumeHandoff(payload),{code:'HANDOFF_RECONNECT_BUSY'});
 assert.equal(stamp(app),before);
 assert.equal(app.store.get('SELECT state FROM runs WHERE id=?',runId).state,'queued');
 assert.equal(fixture.requests.length,1);
});

test('removed restore consent stays removed, corrupt selection stays invalid, and repeated reopen stays local',async t=>{
 const fixture=await setup(t);
 await fixture.reopen();
 assert.equal(fixture.app.contextStatus('iris').handoff.state,'reconnectable');
 assert.equal(fixture.requests.length,1);
 const payload=fixture.payload();
 fixture.app.store.run('UPDATE meta SET value=? WHERE key=?','corrupt','context_handoff_pending:iris');
 assert.equal(fixture.app.contextStatus('iris').handoff.state,'invalid');
 assert.throws(()=>fixture.app.resumeHandoff(payload));
 fixture.app.store.run('DELETE FROM meta WHERE key=?','context_handoff_pending:iris');
 assert.equal(fixture.app.contextStatus('iris').handoff,null);
 assert.throws(()=>fixture.app.resumeHandoff(payload));
 assert.equal(fixture.requests.length,1);
});


test('restart revokes old proposals and retains unknown charges; narrow reconnect never revives either',async t=>{
 const fixture=await setup(t);
 let app=fixture.app;
 const source=app.store.message('prices','user','另一会话的未完成工作');
 const oldRun=app.newRun('prices',source);
 app.store.run("UPDATE runs SET state='waiting_approval' WHERE id=?",oldRun);
 const args={filename:'old.txt',body:'SYNTHETIC_OLD_TOOL_RESPONSE'};
 const actionId=id();
 app.store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',actionId,oldRun,'prices','old-tool',
  'create_artifact',JSON.stringify(args),'pending',app.store.conversation('prices').epoch,
  hash({type:'create_artifact',args}),null,time());
 app.store.run(`INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,upper_cost,
  profile_hash,created_at,profile_snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,id(),oldRun,oldRun,
  time().slice(0,7),'claimed',100,100,300,app.profile.fingerprint,time(),JSON.stringify(app.profile));
 await fixture.reopen();
 app=fixture.app;
 assert.equal(app.store.get('SELECT state FROM actions WHERE id=?',actionId).state,'revoked');
 assert.equal(app.store.get('SELECT state FROM runs WHERE id=?',oldRun).state,'interrupted');
 const held=app.store.usage(null).held;
 assert.ok(held>=300);
 const result=app.resumeHandoff(fixture.payload());
 assert.equal(app.store.get('SELECT state FROM actions WHERE id=?',actionId).state,'revoked');
 assert.equal(app.store.get('SELECT state FROM runs WHERE id=?',oldRun).state,'interrupted');
 assert.equal(app.store.usage(null).held,held);
 assert.equal(fixture.requests.length,1);
 const draft=app.store.get('SELECT * FROM drafts WHERE conversation_id=?','iris');
 command(app,'draft.send',{conversationId:'iris',expectedEpoch:result.epoch,
  expectedRevision:draft.revision,expectedSelection:result.selectionId});
 await wait(()=>fixture.requests.length===2);
 assert.ok(!JSON.stringify(fixture.requests[1]).includes('SYNTHETIC_OLD_TOOL_RESPONSE'));
});
