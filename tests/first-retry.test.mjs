import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {id} from '../core/util.mjs';
import {firstFailureHint, firstFailureGuide} from '../core/first-retry.mjs';
import {revisionBudgetUsage} from '../core/revision-budget.mjs';
import {reviewReplyDocument} from '../core/reply-document.mjs';
import {inspectDatabase} from '../core/recovery.mjs';
const profile={endpoint:'http://127.0.0.1:9999/v1/chat/completions',model:'synthetic-retry',inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:512};
async function wait(fn){for(let n=0;n<600;n++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,3));}throw Error('bounded fixture timeout');}
function setup(t,reply){
 const dir=mkdtempSync(join(tmpdir(),'iris-first-retry-'));let calls=0;const contexts=[];
 const transport=async function*(p,ctx,options){calls++;contexts.push(ctx);if(calls===1)throw Object.assign(new Error('synthetic first failure'),{code:'AUTH_FAILED'});yield* reply(p,ctx,options);};
 const r=new Runtime(dir,{fixture:true,transport});r.profileSet(profile);
 t.after(async()=>{await r.close();rmSync(dir,{recursive:true,force:true});});
 return {r,dir,transport,contexts,calls:()=>calls};
}
async function failure(f){const out=f.r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:'合成会议材料：十点在A会面',attachment:{filename:'资料.txt',text:'仅本次明确选择的资料'}}});await wait(()=>f.r.store.get('SELECT state FROM runs WHERE id=?',out.runId).state==='failed');return out.runId;}
function retry(r,runId,preview=r.reviewFirstRetry({conversationId:'iris',runId})){return r.command({id:id(),kind:'work.retryFirst',payload:{conversationId:'iris',runId,previewFingerprint:preview.fingerprint}});}
const normal=async function*(){yield {type:'text',text:'完整合成纪要：十点在A会面。'};yield {type:'usage',input:80,output:20};yield {type:'done'};};

test('explicit retry preserves exact input, limits context/tools, shares unknown budget and allows one physical request',async t=>{
 const f=setup(t,normal),runId=await failure(f),s=f.r.store;
 const old=s.get('SELECT * FROM requests WHERE run_id=?',runId);
 const preview=f.r.reviewFirstRetry({conversationId:'iris',runId});
 assert.equal(preview.canSend,true);assert.equal(preview.failure.category,'authentication');assert.equal(preview.failure.unknownCost,true);assert.equal(preview.maxRequests,1);
 const output=retry(f.r,runId,preview);
 assert.throws(()=>retry(f.r,runId,preview));
 await wait(()=>s.get('SELECT state FROM runs WHERE id=?',output.runId).state==='completed');
 assert.equal(f.calls(),2);assert.equal(s.get('SELECT state FROM requests WHERE id=?',old.id).state,'unknown');
 assert.deepEqual(f.contexts[1].tools,[]);assert.equal(f.contexts[1].messages.length,2);assert.ok(f.contexts[1].messages[1].content.includes(preview.source.text));assert.ok(f.contexts[1].messages[1].content.includes(preview.source.attachment.text));
 assert.ok(!JSON.stringify(f.contexts[1]).includes('reasoning_content'));
 const source=s.get('SELECT m.* FROM messages m JOIN runs r ON r.source_message=m.id WHERE r.id=?',output.runId);
 assert.equal(source.body,preview.source.text);assert.deepEqual(JSON.parse(source.attachment),preview.source.attachment);
 assert.ok(s.get("SELECT 1 FROM audits WHERE run_id=? AND type='RunCompleted'",output.runId));
 const budget=revisionBudgetUsage(s,output.runId);
 assert.equal(budget.calls,2);assert.ok(budget.committed>=old.upper_cost);
 const message=s.get("SELECT id FROM messages WHERE run_id=? AND role='assistant' AND status='complete'",output.runId);
 const document=reviewReplyDocument(s,{conversationId:'iris',messageId:message.id});
 const command={id:id(),kind:'document.saveReply',payload:{conversationId:'iris',messageId:message.id,filename:'明确重试纪要.md',previewFingerprint:document.fingerprint}};
 const saved=f.r.command(command);assert.deepEqual(f.r.command(command),saved);
 assert.equal(f.calls(),2);assert.equal(s.get('SELECT count(*) n FROM artifacts').n,1);
 assert.throws(()=>f.r.validateTool('remember',{body:'不得越权'},s.get('SELECT * FROM runs WHERE id=?',output.runId)),{code:'FIRST_RETRY_TOOL_DENIED'});
 assert.doesNotThrow(()=>inspectDatabase(join(f.dir,'iris.sqlite')));
});

test('first failure guidance uses recorded response codes and keeps the original receiver after reconfiguration',async t=>{
 const f=setup(t,normal),runId=await failure(f),payload={conversationId:'iris',runId};
 f.r.profileSet({...profile,model:'corrected-synthetic'});
 const preview=f.r.reviewFirstRetry(payload);
 assert.equal(preview.failure.guide.status,401);
 assert.equal(preview.failure.guide.field,'key');
 assert.deepEqual(preview.failure.attempted,{model:profile.model,endpoint:profile.endpoint});
 assert.equal(preview.receiver.model,'corrected-synthetic');
 for(const [code,status,field] of [['PROVIDER_HTTP_404',404,'model'],['RATE_LIMITED',429,null],['PROVIDER_NETWORK',null,'address'],['PROVIDER_HTTP_503',503,null]]){
  const guide=firstFailureGuide(code);
  assert.equal(guide.status,status);
  assert.equal(guide.field,field);
 }
 assert.equal(firstFailureGuide('arbitrary remote body'),null);
 assert.equal(f.calls(),1);
});

test('receiver changes invalidate preview; disconnect/reopen do not send; local input stays available',async t=>{
 const f=setup(t,normal),runId=await failure(f),preview=f.r.reviewFirstRetry({conversationId:'iris',runId});
 f.r.profileSet({...profile,model:'another-synthetic'});
 assert.throws(()=>retry(f.r,runId,preview),{code:'FIRST_RETRY_CHANGED'});
 f.r.disconnect();assert.equal(f.r.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
 await f.r.close();
 const reopened=new Runtime(f.dir,{fixture:true,transport:f.transport});t.after(()=>reopened.close());
 assert.equal(reopened.reviewFirstRetry({conversationId:'iris',runId}).source.text,preview.source.text);
 assert.equal(reopened.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
 assert.equal(f.calls(),1);
});

test('changed source, other conversation, missing failure evidence and overbudget cannot retry',async t=>{
 const f=setup(t,normal),runId=await failure(f),s=f.r.store;
 assert.equal(f.r.reviewFirstRetry({conversationId:'prices',runId}).canSend,false);
 const run=s.get('SELECT * FROM runs WHERE id=?',runId),source=s.get('SELECT * FROM messages WHERE id=?',run.source_message);
 s.run('UPDATE messages SET body=? WHERE id=?','改变了原文',source.id);assert.equal(f.r.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
 s.run('UPDATE messages SET body=? WHERE id=?',source.body,source.id);
 f.r.profileSet({...profile,inputPrice:10000,outputPrice:10000,outputTokens:4096});assert.equal(f.r.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
 f.r.profileSet(profile);
 s.run("DELETE FROM audits WHERE run_id=? AND type='FirstRequestFailed'",runId);assert.equal(firstFailureHint(s,runId),null);assert.equal(f.r.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
});

for(const mode of ['tool','empty','partial'])test('retry refuses '+mode+' response without effects or second request',async t=>{
 const f=setup(t,async function*(){if(mode==='tool')yield {type:'tool',id:'not-allowed',name:'remember',args:{body:'不得保存'}};if(mode==='partial'){yield {type:'text',text:'未完成的文字'};throw Object.assign(new Error('synthetic disconnect'),{code:'PROVIDER_INTERRUPTED'});}yield {type:'done'};});
 const runId=await failure(f),out=retry(f.r,runId);
 await wait(()=>f.r.store.get('SELECT state FROM runs WHERE id=?',out.runId).state==='failed');
 assert.equal(f.calls(),2);assert.equal(f.r.store.get('SELECT count(*) n FROM actions WHERE run_id=?',out.runId).n,0);assert.equal(f.r.store.get('SELECT count(*) n FROM artifacts').n,0);
 assert.equal(f.r.reviewFirstRetry({conversationId:'iris',runId:out.runId}).canSend,false);
});

test('stopping retry and reopening preserves partial state/unknown hold without automatic replay',async t=>{
 let started=false,release;
 const pending=new Promise(resolve=>{release=resolve;});
 const f=setup(t,async function*(){started=true;await pending;yield {type:'text',text:'迟到的合成回复'};yield {type:'done'};});
 const runId=await failure(f),out=retry(f.r,runId);
 await wait(()=>started);
 f.r.stop(out.runId,'合成用户明确停止');release();
 await wait(()=>!f.r.tasks.has(out.runId));
 assert.equal(f.r.store.get('SELECT state FROM runs WHERE id=?',out.runId).state,'cancelled');
 assert.equal(f.r.store.get('SELECT state FROM requests WHERE run_id=?',out.runId).state,'unknown');
 assert.equal(f.r.store.get('SELECT count(*) n FROM messages WHERE run_id=? AND body<>?',out.runId,'').n,0);
 await f.r.close();
 const reopened=new Runtime(f.dir,{fixture:true,transport:f.transport});t.after(()=>reopened.close());
 assert.equal(reopened.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
 assert.equal(f.calls(),2);
});

test('production Flash parser retries a 404 with no tools, old history or private replay',async t=>{
 const {chatStream}=await import('../core/provider.mjs');
 const dir=mkdtempSync(join(tmpdir(),'iris-first-retry-flash-'));let physical=0,request;
 const r=new Runtime(dir,{fixture:true,transport:(p,ctx,options)=>chatStream(p,ctx,{...options,fetchImpl:async(_url,init)=>{
  physical++;request=JSON.parse(init.body);
  if(physical===1)return new Response('',{status:404});
  const frame={id:'synthetic-final',model:'deepseek-flash',choices:[{index:0,delta:{role:'assistant',content:'可核验的合成完整纪要'},finish_reason:'stop'}],usage:{prompt_tokens:80,completion_tokens:20,total_tokens:100}};
  return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n');
 }})});
 t.after(async()=>{await r.close();rmSync(dir,{recursive:true,force:true});});
 r.profileSet({...profile,model:'deepseek-flash'});
 const first=r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:'整理唯一合成材料'}});
 await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',first.runId).state==='failed');
 assert.equal(r.reviewFirstRetry({conversationId:'iris',runId:first.runId}).failure.category,'model_or_endpoint');
 const out=retry(r,first.runId);
 await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',out.runId).state==='completed');
 assert.equal(physical,2);assert.equal(request.tools,undefined);assert.equal(request.messages.length,2);assert.ok(request.messages.every(m=>!Object.hasOwn(m,'reasoning_content')));
 assert.deepEqual(request.thinking,{type:'enabled'});
});

 test('historical withdrawn retry source remains backup-readable but cannot authorize new execution',async t=>{
 const f=setup(t,normal),runId=await failure(f),out=retry(f.r,runId),s=f.r.store;
 await wait(()=>s.get('SELECT state FROM runs WHERE id=?',out.runId).state==='completed');
 const source=s.get('SELECT source_message FROM runs WHERE id=?',runId).source_message;
 s.run('INSERT INTO suppressed VALUES(?,?,?)',source,'合成来源撤回',new Date().toISOString());
 assert.equal(f.r.reviewFirstRetry({conversationId:'iris',runId}).canSend,false);
 assert.doesNotThrow(()=>inspectDatabase(join(f.dir,'iris.sqlite')));
 assert.equal(f.calls(),2);
});
