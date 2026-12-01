import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';
import {Runtime} from '../core/runtime.mjs';
import {id} from '../core/util.mjs';
import {readDraft} from '../core/composition.mjs';
import {shipmentProvider, question, finalAnswer} from './fixtures/handoff-provider.mjs';

for(const phase of ['staged','dispatched']){
  test('SIGKILL after handoff '+phase+' leaves a provable next action without replay', {timeout:18000}, async t=>{
    const root=mkdtempSync(join(tmpdir(),'iris-interrupted-handoff-'));
    const child=fork(new URL('./fixtures/handoff-interruption.mjs',import.meta.url),[root,phase],
      {stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
    const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
    let r;
    t.after(async()=>{
      if(child.exitCode===null && !child.signalCode)child.kill('SIGKILL');
      await exited;
      if(r)await r.close();
      rmSync(root,{recursive:true,force:true});
    });
    const mark=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Child did not reach '+phase)),6500);
      child.once('message',value=>{clearTimeout(timer);resolve(value);});
      child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('Child exited before its checkpoint'));});
    });
    assert.equal(mark.phase,phase);
    child.kill('SIGKILL');
    assert.deepEqual(await exited,{code:null,signal:'SIGKILL'});
    const provider=shipmentProvider();
    r=new Runtime(root,{fixture:true,transport:provider.transport});
    const {fingerprint,...profile}=r.profile;
    assert.ok(fingerprint);
    assert.equal(r.connected,undefined);
    assert.equal(provider.wire.length,0);
    const offline=r.contextStatus('iris').handoff;
    if(phase==='dispatched'){
      assert.equal(offline,null);
      assert.equal(readDraft(r.store,'iris').body,'');
      assert.ok(r.store.get("SELECT 1 FROM requests WHERE state='unknown' AND upper_cost>0"));
      assert.equal(r.store.get("SELECT count(*) n FROM meta WHERE key GLOB 'context_handoff_run:*'").n,1);
      r.profileSet(profile,{continueContextFor:'iris'});
      assert.equal(provider.wire.length,0);
      return;
    }
    assert.equal(offline.usable,false);
    assert.ok(offline.items.every(item=>item.text===undefined));
    assert.equal(readDraft(r.store,'iris').body,question);
    r.profileSet(profile,{continueContextFor:'iris'});
    const current=r.contextStatus('iris').handoff;
    assert.equal(current.usable,true);
    assert.notEqual(current.selectionId,mark.selectionId);
    assert.equal(provider.wire.length,0);
    const payload={conversationId:'iris',expectedEpoch:r.store.conversation('iris').epoch,
      expectedRevision:readDraft(r.store,'iris').revision};
    assert.throws(()=>r.command({id:id(),kind:'draft.send',payload:{...payload,expectedSelection:mark.selectionId}}),
      {code:'HANDOFF_SELECTION_CHANGED'});
    const result=r.command({id:id(),kind:'draft.send',payload:{...payload,expectedSelection:current.selectionId}});
    for(let i=0;i<300;i++){
      if(r.store.get('SELECT state FROM runs WHERE id=?',result.runId).state==='completed')break;
      await pause(10);
    }
    assert.equal(r.store.get('SELECT state FROM runs WHERE id=?',result.runId).state,'completed');
    assert.equal(provider.wire.length,1);
    assert.equal(provider.wire[0].answer,finalAnswer);
    assert.equal(provider.wire[0].priorThinkingFrames,0);
    assert.equal(readFileSync(join(root,'iris.sqlite')).includes('synthetic-private-frame-'),false);
  });
}
