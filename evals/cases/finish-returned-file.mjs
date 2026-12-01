import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../../core/runtime.mjs';
import {chatStream} from '../../core/provider.mjs';
import {reviewLocalArtifact} from '../../core/file-delivery.mjs';
import {buildRunLedger} from '../../core/ledger.mjs';
import {hash,id} from '../../core/util.mjs';
import {wait} from '../harness.mjs';

const profile={endpoint:'http://127.0.0.1:8173/v1/chat/completions',allowLoopback:true,
  model:'deepseek-flash',inputPrice:2,outputPrice:8,contextTokens:32000,outputTokens:768};
const roleName='装箱校对';
const roleFile='校对回件.md';
const roleBody='核对通过：每箱九件，交付日为十二月二十二日。';
const instruction='据此写一份给仓库的最终交付单。';
const finalBody='仓库交付单：十二月二十二日交付，每箱九件。';
const privateText='SYNTHETIC_MAIN_ONLY';
const privateFrame='SYNTHETIC_NONPERSISTENT_REASONING';

function streamReply(text,tool,sequence){
  const delta=tool?{tool_calls:[{index:0,id:'eval-call-'+sequence,type:'function',function:{
    name:tool.name,arguments:JSON.stringify(tool.args)}}]}:{content:text};
  const frames=[{choices:[{index:0,delta:{reasoning_content:privateFrame},finish_reason:null}]},
    {choices:[{index:0,delta,finish_reason:tool?'tool_calls':'stop'}]},
    {choices:[],usage:{prompt_tokens:32,completion_tokens:12}}];
  return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join('')+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
}

export default {
  name:'a previously returned role file finishes the interrupted commission after reopening',
  async run(){
    const directory=mkdtempSync(join(tmpdir(),'iris-return-eval-'));
    let physical=0,roleRequests=0,finishes=0,jammed=0,roleId;
    const transport=(p,ctx,options)=>chatStream(p,ctx,{...options,fetchImpl:async(_url,request)=>{
      const body=JSON.parse(request.body),messages=body.messages,last=messages.at(-1);
      const names=body.tools.map(tool=>tool.function.name);
      assert.equal(body.model,profile.model);
      const turn=++physical;
      if(names.length===1&&names[0]==='create_artifact'){
        finishes++;
        assert.deepEqual(messages.map(message=>message.role),['system','user']);
        assert.deepEqual(JSON.parse(last.content),{instruction,filename:roleFile,roleName,body:roleBody});
        assert.ok(!JSON.stringify(messages).includes(privateText));
        assert.ok(!messages.some(message=>Object.hasOwn(message,'reasoning_content')));
        return streamReply(null,{name:'create_artifact',args:{filename:'仓库交付单.md',body:finalBody}},turn);
      }
      const child=messages[0].content.includes('由Iris明确委派的命名角色');
      if(child){
        roleRequests++;
        assert.ok(!JSON.stringify(messages).includes(privateText));
        if(last.role!=='tool')return streamReply(null,{name:'create_artifact',args:{filename:roleFile,body:roleBody}},turn);
      }
      if(last.role==='tool')return streamReply('完成这一步。',null,turn);
      if(last.content.includes('接续原任务做一次有限的 Iris 综合')){
        jammed++;
        throw Error('synthetic provider interruption');
      }
      if(last.content.includes('建立校对角色'))return streamReply(null,{name:'create_role',
        args:{name:roleName,purpose:'按明确收到的装箱材料核对。',avatar:2}},turn);
      assert.ok(last.content.includes('交办本批装箱材料'));
      assert.ok(roleId&&messages[0].content.includes(roleId));
      return streamReply(null,{name:'delegate',args:{roleId,task:'核对本批装箱数量和交付日。',
        includeCurrentInput:true,synthesizeResult:true}},turn);
    }});
    let runtime=new Runtime(directory,{fixture:true,transport});
    const command=(kind,payload,commandId=id())=>runtime.command({id:commandId,kind,payload});
    const pending=(type)=>runtime.store.get("SELECT * FROM actions WHERE type=? AND state='pending'",type);
    const state=rid=>runtime.store.get('SELECT state FROM runs WHERE id=?',rid)?.state;
    const approve=async type=>{
      await wait(()=>pending(type),type+' approval');
      const action=pending(type);
      return command('approve',{actionId:action.id,approved:true,originConversationId:'iris',expectedSignature:action.signature});
    };
    try{
      runtime.profileSet(profile);
      const setup=command('send',{conversationId:'iris',text:'建立校对角色。另有一条私有标记 '+privateText});
      await approve('create_role');
      await wait(()=>state(setup.runId)==='completed','setup');
      roleId=runtime.store.get('SELECT id FROM conversations WHERE name=?',roleName).id;
      const parent=command('send',{conversationId:'iris',text:'交办本批装箱材料：每箱九件，十二月二十二日交付。'});
      await approve('delegate');
      await approve('create_artifact');
      await wait(()=>state(parent.runId)==='failed','interrupted original synthesis');
      assert.equal(jammed,1);
      const original=runtime.store.get('SELECT * FROM artifacts WHERE filename=? AND conversation_id=?',roleFile,roleId);
      assert.equal(original.body,roleBody);
      const before=physical,childBefore=roleRequests;
      await runtime.close();
      runtime=new Runtime(directory,{fixture:true,transport});
      const selection={conversationId:'iris',artifactId:original.id,instruction};
      const offline=runtime.reviewRoleReturn(selection);
      assert.equal(offline.canSend,false);
      assert.equal(offline.source.sha256,hash(roleBody));
      runtime.profileSet(profile);
      const preview=runtime.reviewRoleReturn(selection);
      assert.ok(preview.canSend);
      assert.equal(preview.source.parentRunId,parent.runId);
      assert.equal(physical,before,'opening, re-reading and selecting a receiver are local');
      const approvedSelection={...selection,previewFingerprint:preview.fingerprint},requestId=id();
      const finish=command('work.finishReturn',approvedSelection,requestId);
      assert.equal(command('work.finishReturn',approvedSelection,requestId).runId,finish.runId);
      await wait(()=>pending('create_artifact'),'fresh final file approval');
      assert.equal(runtime.store.get('SELECT COUNT(*) n FROM artifacts WHERE run_id=?',finish.runId).n,0);
      assert.equal(finishes,1);
      await approve('create_artifact');
      await wait(()=>state(finish.runId)==='completed','approved local delivery');
      assert.equal(physical,before+1);
      assert.equal(roleRequests,childBefore);
      assert.throws(()=>command('work.finishReturn',approvedSelection),'an old review cannot pay for another version');
      const final=runtime.store.get('SELECT * FROM artifacts WHERE run_id=?',finish.runId);
      assert.equal(final.body,finalBody);
      const review=reviewLocalArtifact(runtime.store,runtime.artifact(final.id));
      assert.equal(review.returnOrigin.artifactId,original.id);
      assert.equal(review.returnOrigin.sha256,hash(roleBody));
      const ledger=buildRunLedger(runtime.store,{conversationId:'iris',runId:finish.runId});
      assert.equal(ledger.counts.requests,1);
      assert.ok(ledger.markdown.includes(hash(roleBody)));
      assert.ok(!ledger.markdown.includes(privateText));
      await runtime.close();
      assert.ok(!readFileSync(join(directory,'iris.sqlite')).includes(privateFrame));
    }finally{
      if(!runtime.closed)await runtime.close();
      rmSync(directory,{recursive:true,force:true});
    }
  }
};
