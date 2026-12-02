import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Runtime} from '../../core/runtime.mjs';
import {chatStream} from '../../core/provider.mjs';
import {handleArtifactCopy} from '../../core/artifact-copies.mjs';
import {exportHistory} from '../../core/export-receipts.mjs';
import {reviewLocalArtifact} from '../../core/file-delivery.mjs';
import {reviewReplyDocument} from '../../core/reply-document.mjs';
import {hash,id} from '../../core/util.mjs';
import {wait} from '../harness.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const old={filename:'排程变更.txt',text:'修订 R16：周四 10:00 可切换；前提是首件确认。'};
const current={filename:old.filename,text:'修订 R17：周四 10:30 才能切换；前提是首件确认。'};
const task='以本次附带修订为准，写明最早切换时间和仍需人工决定的事项。不要执行切换。';
const draft='# 排程交接\n\n来源：R17\n最早切换：周四 10:30\n待决定：负责人确认首件后再决定是否切换。';
const profile={endpoint:'http://127.0.0.1:8131/v1/chat/completions',model:'deepseek-flash',
  inputPrice:0.5,outputPrice:1.5,contextTokens:16000,outputTokens:512};

async function runScenario(phase){
  const dir=mkdtempSync(join(tmpdir(),'iris-eval-handoff-'));
  const data=join(dir,'profile'),file=join(dir,'排程现场副本.md');
  const sent=[];
  const transport=(p,ctx,options)=>chatStream(p,ctx,{...options,fetchImpl:async(_url,request)=>{
    const body=JSON.parse(request.body);
    sent.push(body);
    const response=sent.length===1?'已收到旧版。':draft;
    const frames=[{choices:[{index:0,delta:{content:response,reasoning_content:'synthetic'},finish_reason:'stop'}]},
      {choices:[],usage:{prompt_tokens:100,completion_tokens:45}}];
    return new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  }});
  let app=new Runtime(data,{fixture:true,transport});
  const command=(kind,payload,commandId=id())=>app.command({kind,payload,id:commandId});
  const send=async(text,attachment)=>{
    const run=command('send',{conversationId:'iris',text,attachment});
    await wait(()=>['completed','failed','blocked'].includes(app.store.get('SELECT state FROM runs WHERE id=?',run.runId)?.state),'handoff reply');
    const result=app.store.get('SELECT state,reason FROM runs WHERE id=?',run.runId);
    assert.equal(result.state,'completed',result.reason);
    return run;
  };
  const reopen=async()=>{await app.close();app=new Runtime(data,{fixture:true,transport});};
  const copy=(kind,ref,options={})=>handleArtifactCopy(kind,ref,{currentRuntime:()=>app,available:()=>true,
    saveDialog:()=>assert.fail('unexpected replay or save picker'),openDialog:()=>assert.fail('unexpected external read'),
    verify:()=>assert.fail('unexpected external read'),...options});
  try{
    app.profileSet(profile);
    await send('收到旧版即可，不要做文稿。',old);
    const run=await send(task,current);
    assert.equal(sent.length,2);
    for(const [index,body] of sent.entries()){
      assert.equal(body.model,'deepseek-flash');
      assert.ok(!body.messages.some(m=>m.role==='tool'));
      const latest=body.messages.findLast(m=>m.role==='user').content;
      assert.equal(typeof latest,'string');
      assert.ok(latest.includes(index===0?old.text:current.text));
      if(index!==0){assert.ok(latest.includes(task));assert.ok(!latest.includes(old.text));}
    }
    const reply=app.store.snapshot('iris').messages.find(m=>m.run_id===run.runId&&m.canReviewDocument);
    assert.ok(reply,'the complete reply must expose a document review');
    const ref={conversationId:'iris',messageId:reply.id};
    const initial=reviewReplyDocument(app.store,ref);
    assert.deepEqual(initial.source,{text:task,attachment:current});
    if(phase==='before-save'){
      await reopen();
      const resumed=app.store.snapshot('iris').messages.find(m=>m.id===reply.id);
      assert.equal(resumed.canReviewDocument,true);
      assert.equal(resumed.savedReplyDocument??null,null);
      assert.equal(app.store.get('SELECT count(*) AS n FROM artifacts').n,0);
      assert.equal(existsSync(file),false);
      assert.equal(sent.length,2);
      assert.deepEqual(reviewReplyDocument(app.store,ref).source,initial.source);
    }
    const reviewed=reviewReplyDocument(app.store,ref),saveId=id();
    const save={...ref,filename:'排程交接.md',previewFingerprint:reviewed.fingerprint};
    const saved=command('document.saveReply',save,saveId);
    assert.equal(command('document.saveReply',save,saveId).artifactId,saved.artifactId);
    const artifact=()=>app.artifact(saved.artifactId,'iris');
    const review=()=>reviewLocalArtifact(app.store,artifact());
    const history=()=>exportHistory(app.store,artifact()).items;
    const copyRef={artifactId:saved.artifactId,conversationId:'iris',reviewKey:review().exportReview};
    const operation={...copyRef,operationId:id()};
    if(phase==='after-write'){
      await app.close();
      const child=spawnSync(process.execPath,['--input-type=module','-e',`
        import {Runtime} from './core/runtime.mjs';
        import {handleArtifactCopy} from './core/artifact-copies.mjs';
        import {durableFile} from './core/secure-io.mjs';
        const [dir,ref,path]=process.argv.slice(1), app=new Runtime(dir,{fixture:true});
        await handleArtifactCopy('artifact.save',JSON.parse(ref),{currentRuntime:()=>app,available:()=>true,
          saveDialog:()=>({canceled:false,filePath:path}),write:(dest,data)=>{durableFile(dest,data);process.exit(41);}});
      `,data,JSON.stringify(operation),file],{cwd:root,encoding:'utf8',timeout:8000});
      assert.equal(child.status,41,child.stderr);
      app=new Runtime(data,{fixture:true,transport});
    }else{
      const result=await copy('artifact.save',operation,{saveDialog:()=>({canceled:false,filePath:file})});
      assert.equal(result.saved,true);
      await reopen();
    }
    const cold=review();
    assert.equal(cold.body,draft);
    assert.equal(cold.sha256,hash(draft));
    assert.deepEqual(cold.replyOrigin.source,{text:task,attachment:current});
    assert.equal(app.store.snapshot('iris').messages.find(m=>m.id===reply.id).savedReplyDocument,saved.artifactId);
    assert.deepEqual(history().map(row=>[row.filename,row.state]),
      [['排程现场副本.md',phase==='after-write'?'unconfirmed':'saved']]);
    if(phase==='after-write'){
      await assert.rejects(()=>copy('artifact.save',operation),{code:'EXPORT_UNCONFIRMED'});
      const verified=await copy('artifact.verifyCopy',copyRef,{
        openDialog:()=>({canceled:false,filePaths:[file]}),
        verify:(path,size,sha)=>{
          const bytes=readFileSync(path);
          return bytes.length===size&&hash(bytes)===sha?'same':'different';
        }
      });
      assert.equal(verified.state,'same');
      assert.equal(history()[0].state,'unconfirmed','current file matches; the old receipt is not rewritten');
    }else assert.equal((await copy('artifact.save',operation)).repeated,true);
    assert.equal(readFileSync(file,'utf8'),draft);
    assert.equal(sent.length,2,'restart and document operations must not invoke the provider');
    assert.equal(app.store.get('SELECT count(*) AS n FROM artifacts').n,1);
    assert.equal(history().length,1);
    assert.ok(cold.body.includes('待决定：负责人确认首件后再决定是否切换。'));
  }finally{
    if(!app.closed)await app.close();
    rmSync(dir,{recursive:true,force:true});
  }
}

const phases=['normal','before-save','after-write'];
export default {
  name:'same handoff with two revisions: normal, paused before save, crash after copy write',
  async run(){
    for(const phase of phases){
      try {await runScenario(phase);}catch(error){throw new Error(phase+': '+error.message,{cause:error});}
    }
  }
};
