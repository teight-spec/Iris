import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHandoffReconnect} from '../electron/reconnect-handoff.cjs';
import {Runtime} from '../core/runtime.mjs';
import {Dictation} from '../core/dictation.mjs';
import {id} from '../core/util.mjs';
const profile={endpoint:'http://127.0.0.1:9876/v1/chat/completions',model:'synthetic',
 inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:256};

function fixture(t,transport){
 const directory=mkdtempSync(join(tmpdir(),'iris-dictation-epoch-'));
 const runtime=new Runtime(directory,{fixture:true});
 runtime.profileSet(profile);
 const source=runtime.store.message('iris','user','合成已选择原话');
 const original=runtime.newRun('iris',source);
 runtime.store.run("UPDATE runs SET state='completed' WHERE id=?",original);
 runtime.command({id:id(),kind:'draft',payload:{conversationId:'iris',body:'合成未发草稿'}});
 const preview=runtime.previewHandoff({conversationId:'iris'});
 runtime.command({id:id(),kind:'context.handoff.stage',payload:{conversationId:'iris',
  expectedEpoch:preview.epoch,receiver:preview.receiver.fingerprint,
  items:preview.candidates.map(({id,digest})=>({id,digest}))}});
 const dictation=new Dictation(runtime,{transport});
 dictation.save({endpoint:'http://127.0.0.1:9876/v1/audio/transcriptions',model:'synthetic-asr',minutePriceCNY:.2});
 t.after(async()=>{await runtime.close();rmSync(directory,{recursive:true,force:true});});
 return {runtime,dictation};
}
const packet=(dictation,token=dictation.arm('iris').token)=>({token,conversationId:'iris',
 base64:Buffer.from('SYNTHETIC AUDIO BYTES').toString('base64'),mime:'audio/webm',consent:true});

async function reconnectEntry(runtime){
 const pending=runtime.contextStatus('iris').handoff;
 const draft=runtime.store.get('SELECT revision FROM drafts WHERE conversation_id=?','iris');
 return createHandoffReconnect().run({payload:{conversationId:'iris',selectionId:pending.selectionId,
  expectedEpoch:runtime.store.conversation('iris').epoch,expectedDraftRevision:draft.revision,
  receiver:runtime.profile.fingerprint,operationId:id(),consent:true,apiKey:'',useSavedKey:false},runtime,
  available:()=>true,loadSavedKey:()=>{throw new Error('no credential access allowed');},installKey:()=>{}});
}

test('disconnect followed by the reconnect host cannot reuse a recording arm from the old epoch',async t=>{
 let uploads=0;
 const {runtime,dictation}=fixture(t,async()=>{uploads++;return Response.json({text:'synthetic transcript'});});
 const old=packet(dictation);
 assert.equal(dictation.canCapture(),true);
 assert.deepEqual(runtime.disconnect(),{disconnected:true});
 const disconnectedCapture=dictation.canCapture();
 await reconnectEntry(runtime);
 let rejection;
 try{await dictation.transcribe(old);}catch(error){rejection=error;}
 t.diagnostic(JSON.stringify({disconnectedCapture,oldTokenUploads:uploads}));
 assert.equal(rejection?.code,'DICTATION_CAPTURE_EXPIRED');
 assert.equal(disconnectedCapture,false,'disconnected capture authorization must no longer be usable');
 assert.equal(uploads,0);
 assert.equal(runtime.store.get("SELECT COUNT(*) n FROM audits WHERE type='DictationClaimed'").n,0);
 const fresh=await dictation.transcribe(packet(dictation));
 assert.equal(fresh.text,'synthetic transcript');
 assert.equal(uploads,1);
});

test('a same-fingerprint context/connection epoch change invalidates the old token but keeps new recording normal',async t=>{
 let uploads=0;
 const {runtime,dictation}=fixture(t,async()=>{uploads++;return Response.json({text:'fresh'});});
 const old=packet(dictation);
 const fingerprint=runtime.profile.fingerprint;
 runtime.profileSet(profile,{continueContextFor:'iris'});
 assert.equal(runtime.profile.fingerprint,fingerprint);
 await assert.rejects(()=>dictation.transcribe(old),{code:'DICTATION_CAPTURE_EXPIRED'});
 assert.equal(uploads,0);
 assert.equal((await dictation.transcribe(packet(dictation))).text,'fresh');
 assert.equal(uploads,1);
});

test('an in-flight old-epoch transcription cannot commit a late result after an equal-profile reconnect',async t=>{
 let release,entered;
 const pending=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{entered=resolve;});
 const {runtime,dictation}=fixture(t,async()=>{
  entered();
  await pending;
  return Response.json({text:'OLD_EPOCH_TRANSCRIPT_MUST_NOT_COMMIT'});
 });
 const task=dictation.transcribe(packet(dictation));
 await started;
 runtime.profileSet(profile,{continueContextFor:'iris'});
 release();
 await assert.rejects(()=>task,{code:'DICTATION_CANCELLED'});
 assert.equal(runtime.store.get("SELECT COUNT(*) n FROM audits WHERE type='DictationCompleted'").n,0);
 assert.equal(runtime.store.get("SELECT COUNT(*) n FROM audits WHERE type='DictationUncertain'").n,1);
 assert.ok(!JSON.stringify(runtime.store.all('SELECT * FROM messages')).includes('OLD_EPOCH_TRANSCRIPT'));
});
