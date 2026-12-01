import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';
import {Runtime} from '../core/runtime.mjs';
import {Recovery, inspectDatabase} from '../core/recovery.mjs';
import {id} from '../core/util.mjs';
import {readDraft, saveDraft} from '../core/composition.mjs';
import {messageRecord} from '../core/conversation-records.mjs';
import {shipmentProvider, originalConstraint, updatedConstraint, unrelated, question, finalAnswer} from './fixtures/handoff-provider.mjs';

function setup(t,model='deepseek-flash') {
  const root=mkdtempSync(join(tmpdir(),'iris-quote-journey-'));
  const provider=shipmentProvider();
  const profile={endpoint:'http://127.0.0.1:8163/v1/chat/completions',model,
    contextTokens:16000,outputTokens:512,inputPrice:1,outputPrice:2};
  const open=()=>new Runtime(join(root,'state'),{fixture:true,transport:provider.transport});
  let runtime=open();
  runtime.profileSet(profile);
  t.after(async()=>{await runtime.close();rmSync(root,{recursive:true,force:true});});
  return {root,profile,wire:provider.wire,get r(){return runtime;},
    async reopen(){await runtime.close();runtime=open();}};
}
const cmd=(r,kind,payload,key=id())=>r.command({id:key,kind,payload});
async function done(r,runId) {
  for(let i=0;i<400;i++){
    const state=r.store.get('SELECT state,reason FROM runs WHERE id=?',runId);
    if(state.state==='completed')return;
    if(['failed','interrupted','cancelled'].includes(state.state))throw Error(state.reason);
    await pause(5);
  }
  throw Error('Synthetic turn did not finish');
}
async function send(r,text,conversationId='iris') {
  const res=cmd(r,'send',{conversationId,text});
  await done(r,res.runId);
  return res;
}
function save(r,body,attachment=null) {
  const draft=readDraft(r.store,'iris');
  return saveDraft(r.store,{conversationId:'iris',expectedRevision:draft.revision,body,attachment});
}
function selection(r,term=updatedConstraint) {
  const preview=r.previewHandoff({conversationId:'iris',query:term});
  const matches=preview.candidates.filter(item=>item.text===term);
  assert.equal(matches.length,1);
  return {conversationId:'iris',expectedEpoch:preview.epoch,receiver:preview.receiver.fingerprint,
    items:matches.map(({id,digest})=>({id,digest}))};
}
function envelope(r,selectionId) {
  return {conversationId:'iris',expectedEpoch:r.store.conversation('iris').epoch,
    expectedRevision:readDraft(r.store,'iris').revision,...(selectionId?{expectedSelection:selectionId}:{})};
}
function pending(r) {return r.contextStatus('iris').handoff;}

for(const model of ['deepseek-flash','synthetic-generic']){
  test(model+' retains selected quantities and negation across a clean segment without replaying hidden turns',async t=>{
    const {r,wire}=setup(t,model);
    await send(r,originalConstraint);
    await send(r,updatedConstraint);
    await send(r,unrelated);
    await send(r,question);
    assert.equal(wire.at(-1).answer,finalAnswer);
    for(let i=0;i<8;i++)await send(r,'样本 '+i+'：'+'可略过的样本。'.repeat(170));
    const limited=await send(r,question);
    assert.equal(wire.at(-1).corrected,false);
    assert.match(wire.at(-1).answer,/交货日 未知/);
    const last=r.store.get('SELECT id FROM messages WHERE run_id=? AND role=\'assistant\' AND status=\'complete\' ORDER BY rowid DESC LIMIT 1',limited.runId);
    assert.equal(messageRecord(r.store,{conversationId:'iris',messageId:last.id}).historyLimited,true);

    save(r,question);
    const before=wire.length,selected=selection(r),stageId=id();
    const staged=cmd(r,'context.handoff.stage',selected,stageId);
    assert.deepEqual(cmd(r,'context.handoff.stage',selected,stageId),staged);
    assert.equal(pending(r).usable,true);
    assert.equal(readDraft(r.store,'iris').body,question);
    assert.equal(wire.length,before);
    const payload=envelope(r,staged.selectionId),sendId=id();
    const sent=cmd(r,'draft.send',payload,sendId);
    assert.deepEqual(cmd(r,'draft.send',payload,sendId),sent);
    await done(r,sent.runId);
    const actual=wire.at(-1);
    assert.equal(wire.length,before+1);
    assert.deepEqual(actual.roles,['system','user']);
    assert.equal(actual.thinking,model==='deepseek-flash');
    assert.equal(actual.priorThinkingFrames,0);
    assert.equal(actual.original,false);
    assert.equal(actual.unrelated,false);
    assert.equal(actual.quotedPacket,true);
    assert.equal(actual.corrected,true);
    assert.equal(actual.answer,finalAnswer);
    assert.equal(pending(r),null);
    const reply=r.store.get("SELECT id FROM messages WHERE run_id=? AND role='assistant' AND status='complete'",sent.runId);
    assert.equal(messageRecord(r.store,{conversationId:'iris',messageId:reply.id}).handoffCount,1);
    const trace=r.store.get("SELECT detail FROM audits WHERE type='ContextAssembled' AND run_id=?",sent.runId);
    assert.equal(JSON.parse(trace.detail).handoffSources[0].id,selected.items[0].id);
    assert.equal(trace.detail.includes(updatedConstraint),false);
    assert.equal(r.store.get('SELECT body FROM messages WHERE id=?',sent.messageId).body,question);
    await send(r,'谢谢');
    assert.equal(wire.at(-1).quotedPacket,false);
    await send(r,question,'prices');
    assert.equal(wire.at(-1).corrected,false);
    assert.equal(wire.at(-1).quotedPacket,false);
  });
}

test('failed admission rolls back the quote claim, protects the exact draft and scopes draft transfers',async t=>{
  const {r,wire}=setup(t);
  await send(r,updatedConstraint);
  const {selectionId}=cmd(r,'context.handoff.stage',selection(r));
  const file={filename:'notes.txt',text:'本轮另外选的附件。'};
  save(r,'整'.repeat(7000),file);
  const draft=readDraft(r.store,'iris'),before=wire.length;
  assert.throws(()=>cmd(r,'draft.send',envelope(r,selectionId)),{code:'CONTEXT_TOO_LARGE'});
  assert.throws(()=>cmd(r,'draft.send',envelope(r)),{code:'HANDOFF_SELECTION_CHANGED'});
  assert.throws(()=>cmd(r,'draft.move',{from:'iris',to:'prices',sourceRevision:draft.revision,targetRevision:0}),{code:'HANDOFF_DRAFT_SCOPE'});
  assert.deepEqual(readDraft(r.store,'iris'),draft);
  assert.equal(pending(r).selectionId,selectionId);
  assert.equal(r.store.get("SELECT count(*) n FROM meta WHERE key GLOB 'context_handoff_run:*'").n,0);
  save(r,question,file);
  const sent=cmd(r,'draft.send',envelope(r,selectionId));
  await done(r,sent.runId);
  assert.equal(wire.length,before+1);
  assert.equal(wire.at(-1).answer,finalAnswer);
  assert.equal(wire.at(-1).currentFile,true);
});

test('withdrawal after a quoted answer stops automatic reuse until the user starts a fresh segment',async t=>{
  const {r,wire}=setup(t,'synthetic-generic');
  const source=await send(r,updatedConstraint);
  save(r,question);
  const staged=cmd(r,'context.handoff.stage',selection(r));
  await done(r,cmd(r,'draft.send',envelope(r,staged.selectionId)).runId);
  assert.equal(wire.at(-1).answer,finalAnswer);
  // Simulate the persisted revocation also used by memory/price corrections.
  r.store.run('INSERT INTO suppressed VALUES(?,?,?)',source.messageId,'synthetic source withdrawal',new Date().toISOString());
  save(r,'换一个无关问题');
  const prior=wire.length;
  assert.equal(r.contextStatus('iris').preview.needsNewContext,true);
  assert.throws(()=>cmd(r,'draft.send',envelope(r)),{code:'HANDOFF_STALE'});
  assert.equal(readDraft(r.store,'iris').body,'换一个无关问题');
  cmd(r,'new_context',{conversationId:'iris',expectedEpoch:r.store.conversation('iris').epoch});
  assert.equal(wire.length,prior);
  await done(r,cmd(r,'draft.send',envelope(r)).runId);
  assert.equal(wire.at(-1).corrected,false);
});

test('an encrypted backup with a staged quote restores its draft but cannot restore consent to transmit',async t=>{
  const {r,root,wire}=setup(t);
  await send(r,updatedConstraint);
  save(r,question);
  cmd(r,'context.handoff.stage',selection(r));
  const recovery=new Recovery(root),file=join(root,'fixture.irisbackup');
  const pass='synthetic backup phrase only';
  recovery.export(r.store,file,pass);
  assert.ok(pending(r).usable);
  const prepared=recovery.prepare(file,pass);
  assert.ok(recovery.activate(prepared.restoreId).activated);
  const restored=new Runtime(recovery.storePath(),{fixture:true});
  try {
    assert.equal(restored.contextStatus('iris').handoff,null);
    assert.equal(readDraft(restored.store,'iris').body,question);
    assert.ok(inspectDatabase(join(recovery.storePath(),'iris.sqlite')));
    assert.equal(wire.length,1);
    assert.equal(readFileSync(join(root,'state/iris.sqlite')).includes('synthetic-private-frame-'),false);
  }finally{await restored.close();}
});

test('corrupt pending selection leaves the composer usable and requires exact local clearance',async t=>{
  const {r,wire}=setup(t);
  await send(r,updatedConstraint);
  save(r,question);
  cmd(r,'context.handoff.stage',selection(r));
  r.store.run("UPDATE meta SET value=? WHERE key='context_handoff_pending:iris'",'{bad-contents');
  const stale=r.snapshot('iris').contextStatus.handoff;
  assert.equal(stale.usable,false);
  assert.deepEqual(stale.items,[]);
  assert.throws(()=>cmd(r,'draft.send',envelope(r,stale.selectionId)),{code:'HANDOFF_METADATA'});
  r.store.run("UPDATE meta SET value=? WHERE key='context_handoff_pending:iris'",'{different-damage');
  assert.throws(()=>cmd(r,'context.handoff.clear',{conversationId:'iris',expectedSelection:stale.selectionId}),
    {code:'HANDOFF_SELECTION_CHANGED'});
  cmd(r,'context.handoff.clear',{conversationId:'iris',expectedSelection:pending(r).selectionId});
  assert.equal(wire.length,1);
  assert.equal(readDraft(r.store,'iris').body,question);
  await done(r,cmd(r,'draft.send',envelope(r)).runId);
  assert.equal(wire.at(-1).corrected,false);
});
