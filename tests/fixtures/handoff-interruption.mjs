import {Runtime} from '../../core/runtime.mjs';
import {id} from '../../core/util.mjs';
import {chatStream} from '../../core/provider.mjs';
import {saveDraft} from '../../core/composition.mjs';
import {setTimeout as pause} from 'node:timers/promises';
import {shipmentProvider, question, updatedConstraint} from './handoff-provider.mjs';

const [directory,phase]=process.argv.slice(2);
if(!['staged','dispatched'].includes(phase))throw Error('Unknown fixture phase');
const provider=shipmentProvider();
let awaitingTarget=false;
let selectionId;
const r=new Runtime(directory,{fixture:true,transport:(profile,request,options)=>{
  if(!awaitingTarget)return provider.transport(profile,request,options);
  return chatStream(profile,request,{...options,fetchImpl:async(_endpoint,body)=>{
    const wire=JSON.parse(body.body);
    if(!wire.messages.at(-1)?.content.includes(updatedConstraint))throw Error('Selection missing');
    process.send({phase,selectionId});
    return new Promise(()=>{});
  }});
}});
r.profileSet({endpoint:'http://127.0.0.1:8163/v1/chat/completions',model:'deepseek-flash',
  contextTokens:16000,outputTokens:512,inputPrice:1,outputPrice:2});
const cmd=(kind,payload)=>r.command({id:id(),kind,payload});
const {runId}=cmd('send',{conversationId:'iris',text:updatedConstraint});
for(let i=0;i<300;i++){
  if(r.store.get('SELECT state FROM runs WHERE id=?',runId).state==='completed')break;
  await pause(10);
}
const preview=r.previewHandoff({conversationId:'iris',query:updatedConstraint});
if(preview.candidates.length!==1)throw Error('Source not selectable');
const {id:sourceId,digest}=preview.candidates[0];
const draft=saveDraft(r.store,{conversationId:'iris',expectedRevision:0,body:question,attachment:null});
({selectionId}=cmd('context.handoff.stage',{conversationId:'iris',expectedEpoch:preview.epoch,
  receiver:preview.receiver.fingerprint,items:[{id:sourceId,digest}]}));
if(phase==='staged')process.send({phase,selectionId});
else {
  awaitingTarget=true;
  cmd('draft.send',{conversationId:'iris',expectedRevision:draft.revision,
    expectedEpoch:r.store.conversation('iris').epoch,expectedSelection:selectionId});
}
// Keep only this fixture process alive until its owner's bounded crash checkpoint.
await pause(15000);
