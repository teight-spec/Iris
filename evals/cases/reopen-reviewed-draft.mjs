import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../../core/runtime.mjs';
import {chatStream} from '../../core/provider.mjs';
import {readDraft,saveDraft} from '../../core/composition.mjs';
import {buildRunLedger} from '../../core/ledger.mjs';
import {id} from '../../core/util.mjs';
import {wait} from '../harness.mjs';

const earlier='交货日是12月18日，每箱7件。';
const updated='交货日改为12月22日，每箱9件，不得散装。';
const instruction='请交付装箱说明。';
const artifact='12月22日交货，每箱9件，不得散装。';
const opaque='synthetic-private-replay-only';
const profile={endpoint:'http://127.0.0.1:8173/v1/chat/completions',model:'deepseek-flash',
  inputPrice:2,outputPrice:8,contextTokens:16000,outputTokens:512};

export default {
  name:'a reviewed shipment draft survives reopening and requires fresh approval to deliver',
  async run(){
    const directory=mkdtempSync(join(tmpdir(),'iris-eval-reopen-'));
    const wire=[];
    const transport=(p,ctx,opts)=>chatStream(p,ctx,{...opts,fetchImpl:async (_url,request)=>{
      const body=JSON.parse(request.body),messages=body.messages,last=messages.at(-1);
      assert.equal(body.model,profile.model);
      assert.equal(body.thinking?.type,'enabled');
      let delta={content:'已记下本轮说明。'},finish='stop';
      if(last.role==='tool')delta={content:'装箱说明已保存。'};
      else if(last.content.includes(instruction)){
        assert.ok(last.content.includes(updated));
        assert.ok(!JSON.stringify(messages).includes(earlier));
        assert.ok(!messages.some(message=>message.role==='tool'||Object.hasOwn(message,'reasoning_content')));
        finish='tool_calls';
        delta={tool_calls:[{index:0,id:'fixture-packing-slip',type:'function',function:{
          name:'create_artifact',arguments:JSON.stringify({filename:'装箱说明.md',body:artifact})}}]};
      }
      wire.push({roles:messages.map(message=>message.role),finish});
      const frames=[{choices:[{index:0,delta:{reasoning_content:opaque},finish_reason:null}]},
        {choices:[{index:0,delta,finish_reason:finish}]},
        {choices:[],usage:{prompt_tokens:20,completion_tokens:5}}];
      return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join('')+'data: [DONE]\n\n',
        {headers:{'content-type':'text/event-stream'}});
    }});
    let runtime=new Runtime(directory,{fixture:true,transport});
    const command=(kind,payload,commandId=id())=>runtime.command({id:commandId,kind,payload});
    const state=rid=>runtime.store.get('SELECT state FROM runs WHERE id=?',rid)?.state;
    try{
      runtime.profileSet(profile);
      for(const text of [earlier,updated]){
        const {runId}=command('send',{conversationId:'iris',text});
        await wait(()=>state(runId)==='completed','store shipment input');
      }
      const preview=runtime.previewHandoff({conversationId:'iris',query:updated});
      const [quote]=preview.candidates;
      assert.equal(quote.text,updated);
      saveDraft(runtime.store,{conversationId:'iris',expectedRevision:0,body:instruction,attachment:null});
      command('context.handoff.stage',{conversationId:'iris',expectedEpoch:preview.epoch,
        receiver:preview.receiver.fingerprint,items:[{id:quote.id,digest:quote.digest}]});
      await runtime.close();
      runtime=new Runtime(directory,{fixture:true,transport});
      const pending=runtime.contextStatus('iris').handoff;
      const revision=readDraft(runtime.store,'iris').revision;
      assert.equal(pending.state,'reconnectable');
      assert.ok(pending.items.every(item=>item.text===undefined));
      const ticket={conversationId:'iris',selectionId:pending.selectionId,expectedEpoch:runtime.store.conversation('iris').epoch,
        expectedDraftRevision:revision,receiver:pending.receiver.fingerprint};
      runtime.prepareHandoffReconnect(ticket);
      const resumed=runtime.resumeHandoff(ticket);
      assert.equal(wire.length,2);
      assert.equal(readDraft(runtime.store,'iris').body,instruction);
      const sendId=id(),payload={conversationId:'iris',expectedEpoch:resumed.epoch,expectedRevision:revision,expectedSelection:resumed.selectionId};
      const sent=command('draft.send',payload,sendId);
      assert.equal(command('draft.send',payload,sendId).runId,sent.runId);
      await wait(()=>state(sent.runId)==='waiting_approval','fresh artifact approval');
      assert.equal(wire.length,3);
      assert.deepEqual(wire.at(-1).roles,['system','user']);
      assert.equal(runtime.store.get('SELECT count(*) n FROM artifacts').n,0);
      const action=runtime.store.get("SELECT id FROM actions WHERE run_id=? AND type='create_artifact' AND state='pending'",sent.runId);
      command('approve',{actionId:action.id,approved:true,originConversationId:'iris'});
      await wait(()=>state(sent.runId)==='completed','deliver after review');
      assert.equal(wire.length,4);
      assert.equal(runtime.store.get('SELECT body FROM artifacts WHERE run_id=?',sent.runId).body,artifact);
      const ledger=buildRunLedger(runtime.store,{runId:sent.runId,conversationId:'iris'});
      assert.equal(ledger.counts.requests,2);
      assert.equal(ledger.counts.unknown,0);
      assert.ok(!ledger.markdown.includes(opaque));
      await runtime.close();
      assert.ok(!readFileSync(join(directory,'iris.sqlite')).includes(opaque));
    } finally {
      if(!runtime.closed)await runtime.close();
      rmSync(directory,{recursive:true,force:true});
    }
  }
};
