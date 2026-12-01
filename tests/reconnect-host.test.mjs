import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createHandoffReconnect} from '../electron/reconnect-handoff.cjs';

function scenario() {
  const controller=createHandoffReconnect(),installed=[],events=[];
  const payload={conversationId:'iris',selectionId:'selection',expectedEpoch:2,expectedDraftRevision:1,
    receiver:'fingerprint',operationId:randomUUID(),consent:true,apiKey:'',useSavedKey:false};
  const selection={conversationId:'iris',selectionId:'selection',expectedEpoch:2,expectedDraftRevision:1,receiver:'fingerprint'};
  const profile={endpoint:'https://provider.example/v1/chat/completions',model:'synthetic'};
  let available=true,valid=true,release;
  const spec={
    runtime:{
      prepareHandoffReconnect(value){assert.deepEqual(value,selection);events.push('prepare');return {profile};},
      resumeHandoff(value){assert.deepEqual(value,selection);if(!valid)throw Object.assign(Error('stale'),{code:'HANDOFF_STALE'});
        events.push('resume');return {resumed:true,selectionId:'new'};}
    },
    available:()=>available,
    loadSavedKey:async(p)=>{assert.equal(p,profile);events.push('load');return new Promise(resolve=>{release=resolve;});},
    installKey:key=>installed.push(key)
  };
  return {controller,payload,events,installed,run:(changes={})=>controller.run({...spec,payload:{...payload,...changes}}),
    release:()=>release('synthetic temporary credential'),revoke:()=>{valid=false;},changeOwner:()=>{available=false;}};
}

test('reconnect derives its receiver in main, rejects extra authority and returns no credential',async()=>{
  const s=scenario();
  for(const extra of [{endpoint:'https://other.example'},{saveKey:true},{consent:false},{apiKey:'bad\nline'},{useSavedKey:true,apiKey:'conflicting'}])
    await assert.rejects(s.run(extra),{code:'INVALID_INPUT'});
  assert.deepEqual(s.events,[]);
  const result=await s.run({apiKey:'synthetic temporary credential'});
  assert.deepEqual(result,{resumed:true,selectionId:'new'});
  assert.deepEqual(s.events,['prepare','resume']);
  assert.equal(s.installed.length,1);
});

test('cancellation or receiver changes while unlocking cannot install a key or reconnect',async()=>{
  for(const why of ['cancel','disconnect','owner','withdrawn']){
    const s=scenario(),inFlight=s.run({useSavedKey:true});
    assert.deepEqual(s.events,['prepare','load']);
    await assert.rejects(s.run({operationId:randomUUID()}),{code:'RECONNECT_BUSY'});
    assert.deepEqual(s.controller.cancel({operationId:randomUUID()}),{cancelled:false});
    if(why==='cancel')assert.deepEqual(s.controller.cancel({operationId:s.payload.operationId}),{cancelled:true});
    if(why==='disconnect')s.controller.stop();
    if(why==='owner')s.changeOwner();
    if(why==='withdrawn')s.revoke();
    s.release();
    await assert.rejects(inFlight,{code:why==='withdrawn'?'HANDOFF_STALE':'RECONNECT_CANCELLED'});
    assert.deepEqual(s.installed,[]);
    assert.deepEqual(s.events,['prepare','load']);
  }
});

test('approved saved credential is read once for the stored recipient and assigned only after revalidation',async()=>{
  const s=scenario(),ready=s.run({useSavedKey:true});
  assert.deepEqual(s.installed,[]);
  s.release();
  assert.equal((await ready).resumed,true);
  assert.deepEqual(s.events,['prepare','load','resume']);
  assert.equal(s.installed.length,1);
  assert.deepEqual(s.controller.cancel({operationId:s.payload.operationId}),{cancelled:false});
});
