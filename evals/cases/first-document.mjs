import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../../core/runtime.mjs';
import {chatStream} from '../../core/provider.mjs';
import {reviewReplyDocument} from '../../core/reply-document.mjs';
import {reviewLocalArtifact} from '../../core/file-delivery.mjs';
import {id,hash} from '../../core/util.mjs';
import {wait} from '../harness.mjs';

const instruction='请把附件整理成一份交接文稿，保留数量和交付时间。';
const attachment={filename:'交接记录.txt',text:'西厅，十二月八日十点交付四箱。'};
const document='# 西厅交接\n\n十二月八日十点交付四箱。';
const profile={endpoint:'http://127.0.0.1:8131/v1/chat/completions',model:'synthetic-unknown',
  inputPrice:2,outputPrice:8,contextTokens:16000,outputTokens:512};

export default {
  name:'recover a first connection failure, save the reviewed reply, reopen its exact source offline',
  async run(){
    const dir=mkdtempSync(join(tmpdir(),'iris-eval-first-document-'));
    const wire=[];
    const transport=(p,ctx,options)=>chatStream(p,ctx,{...options,fetchImpl:async(_url,request)=>{
      const body=JSON.parse(request.body);
      wire.push(body);
      if(body.model===profile.model)return new Response(null,{status:404});
      assert.equal(body.model,'deepseek-flash');
      assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
      assert.equal(body.tools?.length??0,0);
      assert.ok(body.messages[1].content.includes(instruction));
      assert.ok(body.messages[1].content.includes(attachment.text));
      const frames=[{choices:[{index:0,delta:{content:document,reasoning_content:'fixture-only'},finish_reason:'stop'}]},
        {choices:[],usage:{prompt_tokens:44,completion_tokens:15}}];
      return new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+'data: [DONE]\n\n',
        {headers:{'content-type':'text/event-stream'}});
    }});
    let app=new Runtime(dir,{fixture:true,transport});
    const command=(kind,payload,commandId=id())=>app.command({kind,payload,id:commandId});
    const ended=(runId,state)=>app.store.get('SELECT state FROM runs WHERE id=?',runId)?.state===state;
    try{
      app.profileSet(profile);
      const original=command('send',{conversationId:'iris',text:instruction,attachment});
      await wait(()=>ended(original.runId,'failed'),'first request refusal');
      const work={conversationId:'iris',runId:original.runId};
      assert.equal(app.reviewFirstRetry(work).failure.unknownCost,true);
      assert.ok(app.store.snapshot('iris').messages.some(m=>m.outcome?.firstFailure));
      await app.close();
      app=new Runtime(dir,{fixture:true,transport});
      assert.equal(wire.length,1);
      assert.equal(app.reviewFirstRetry(work).canSend,false);
      app.profileSet({...profile,model:'deepseek-flash'});
      const checked=app.reviewFirstRetry(work);
      assert.equal(checked.canSend,true);
      assert.deepEqual(checked.source.attachment,attachment);
      const retryId=id(),grant={...work,previewFingerprint:checked.fingerprint};
      const next=command('work.retryFirst',grant,retryId);
      assert.equal(command('work.retryFirst',grant,retryId).runId,next.runId);
      await wait(()=>ended(next.runId,'completed'),'one recovered text response');
      const msg=app.store.snapshot('iris').messages.find(m=>m.run_id===next.runId && m.canReviewDocument);
      assert.ok(msg,'review action visible on complete reply');
      const target={conversationId:'iris',messageId:msg.id},review=reviewReplyDocument(app.store,target);
      assert.equal(review.body,document);
      assert.equal(review.source.text,instruction);
      const save={...target,filename:'西厅交接.md',previewFingerprint:review.fingerprint};
      const file=command('document.saveReply',save);
      assert.equal(command('document.saveReply',save).artifactId,file.artifactId);
      assert.equal(app.store.get('SELECT count(*) n FROM artifacts').n,1);
      assert.equal(app.store.get("SELECT count(*) n FROM requests WHERE state='unknown'").n,1);
      await app.close();
      app=new Runtime(dir,{fixture:true,transport});
      const opened=reviewLocalArtifact(app.store,app.artifact(file.artifactId));
      const savedMessage=app.store.snapshot('iris').messages.find(m=>m.id===msg.id);
      assert.equal(savedMessage.savedReplyDocument,file.artifactId);
      assert.equal(savedMessage.canReviewDocument,false);
      assert.equal(opened.sha256,hash(document));
      assert.deepEqual(opened.replyOrigin.source,{text:instruction,attachment});
      assert.equal(opened.replyOrigin.model.model,'deepseek-flash');
      assert.equal(wire.length,2);
    }finally{
      if(!app.closed)await app.close();
      rmSync(dir,{recursive:true,force:true});
    }
  }
};
