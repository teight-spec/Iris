import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {Store} from '../core/store.mjs';
import {id,hash,parse,json} from '../core/util.mjs';
import {reviewReplyDocument,replyDocumentOrigin,validateReplyDocumentMetadata} from '../core/reply-document.mjs';
import {encryptBackup,decryptBackup,Recovery,inspectDatabase} from '../core/recovery.mjs';
const profile={endpoint:'https://synthetic.example/chat/completions',model:'synthetic',inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256};
const command=(r,kind,payload)=>r.command({id:id(),kind,payload});
const wait=async check=>{for(let n=0;n<1000;n++){if(check())return;await new Promise(resolve=>setTimeout(resolve,2));}throw Error('synthetic timeout');};
async function fixture(t,{tool=false,usage=true,partial=false}={}){
 const directory=mkdtempSync(join(tmpdir(),'iris-reply-doc-'));let calls=0;
 const runtime=new Runtime(directory,{fixture:true,transport:async function*(){
  calls++;
  if(tool)yield {type:'tool',id:id(),name:'create_artifact',args:{filename:'proposed.md',body:'proposed'}};
  else yield {type:'text',text:'# 合成会议纪要\n12月22日交付，三箱，每箱9件。\n承运方待定。'};
  if(usage)yield {type:'usage',input:20,output:5};
  if(!partial)yield {type:'done'};
 }});
 runtime.profileSet(profile);
 t.after(async()=>{await runtime.close();rmSync(directory,{recursive:true,force:true});});
 const sent=command(runtime,'send',{conversationId:'iris',text:'请整理合成会议记录',attachment:{filename:'notes.txt',text:'12月22日，三箱，每箱9件，承运方待定'}});
 await wait(()=>['completed','failed','waiting_approval'].includes(runtime.store.get('SELECT state FROM runs WHERE id=?',sent.runId)?.state));
 const message=runtime.store.get("SELECT * FROM messages WHERE run_id=? AND role='assistant'",sent.runId);
 return {runtime,store:runtime.store,directory,sent,message,get calls(){return calls;}};
}
const review=f=>reviewReplyDocument(f.store,{conversationId:'iris',messageId:f.message.id});
const save=(f,p=review(f),filename='纪要.md')=>command(f.runtime,'document.saveReply',{conversationId:'iris',messageId:f.message.id,filename,previewFingerprint:p.fingerprint});

test('ordinary complete text becomes exactly one local document without inference or tool approval',async t=>{
 const f=await fixture(t),preview=review(f);
 assert.equal(f.store.get('SELECT COUNT(*) n FROM artifacts').n,0);
 assert.equal(preview.source.text,'请整理合成会议记录');
 assert.equal(preview.filename,'合成会议纪要.md');
 assert.throws(()=>save(f,preview,'会'.repeat(90)+'.md'),{code:'REPLY_DOCUMENT_FILENAME'});
 assert.deepEqual(preview.source.attachment,{filename:'notes.txt',text:'12月22日，三箱，每箱9件，承运方待定'});
 assert.equal(preview.body,f.message.body);assert.equal(preview.savedArtifactId,null);
 const result=save(f,preview),again=save(f,preview,'another.txt');
 assert.equal(again.artifactId,result.artifactId);assert.equal(again.repeated,true);
 assert.equal(again.filename,'纪要.md');
 assert.equal(f.store.get('SELECT COUNT(*) n FROM artifacts').n,1);
 assert.equal(f.store.get('SELECT COUNT(*) n FROM actions').n,0);
 assert.equal(f.calls,1);
 const artifact=f.store.get('SELECT * FROM artifacts WHERE id=?',result.artifactId);
 assert.equal(artifact.body,preview.body);assert.equal(artifact.sha256,hash(preview.body));
 const origin=replyDocumentOrigin(f.store,artifact);
 assert.equal(origin.messageId,f.message.id);assert.equal(origin.current,true);
 assert.deepEqual(origin.model,preview.model);
 validateReplyDocumentMetadata(f.store.db);
});

test('old missing receipt, partial, tool proposal/denial and wrong conversation are unavailable',async t=>{
 for(const options of [{partial:true},{tool:true},{}])await t.test(JSON.stringify(options),async t=>{
  const f=await fixture(t,options);
  if(options.tool){const action=f.store.get("SELECT * FROM actions WHERE run_id=? AND state='pending'",f.sent.runId);command(f.runtime,'approve',{actionId:action.id,approved:false,originConversationId:'iris',expectedSignature:action.signature});}
  if(!options.partial&&!options.tool){f.store.run("UPDATE audits SET detail=json_remove(detail,'$.replyHash') WHERE run_id=? AND type='ResponseCompleted'",f.sent.runId);}
  assert.throws(()=>review(f));
  assert.throws(()=>reviewReplyDocument(f.store,{conversationId:'prices',messageId:f.message.id}),e=>e.code==='REPLY_DOCUMENT_SCOPE');
  assert.equal(f.store.get('SELECT COUNT(*) n FROM artifacts').n,0);
 });
});

test('changed response, source, preview and invalid filename cannot save',async t=>{
 const f=await fixture(t),p=review(f);
 assert.throws(()=>save(f,{...p,fingerprint:'0'.repeat(64)}),e=>e.code==='REPLY_DOCUMENT_CHANGED');
 for(const name of ['../memo.md','.secret.txt','bad/name.md','file.pdf','bad\n.md'])assert.throws(()=>save(f,p,name),e=>e.code==='REPLY_DOCUMENT_FILENAME');
 f.store.run("UPDATE messages SET body='changed' WHERE id=?",f.message.id);
 assert.throws(()=>save(f,p),e=>e.code==='REPLY_DOCUMENT_UNVERIFIED');
 f.store.run('UPDATE messages SET body=? WHERE id=?',f.message.body,f.message.id);
 const source=f.store.get('SELECT source_message FROM runs WHERE id=?',f.sent.runId);
 f.store.run("UPDATE messages SET attachment=? WHERE id=?",json({filename:'notes.txt',text:'changed source'}),source.source_message);
 assert.throws(()=>save(f,p),e=>e.code==='REPLY_DOCUMENT_UNVERIFIED');
 assert.equal(f.store.get('SELECT COUNT(*) n FROM artifacts').n,0);
});

test('saved origin persists after offline reopen and encrypted database round trip',async t=>{
 const f=await fixture(t),p=review(f),result=save(f,p),before=f.calls;
 await f.runtime.close();
 const reopened=new Store(f.directory);t.after(()=>reopened.close());
 validateReplyDocumentMetadata(reopened.db);
 const artifact=reopened.get('SELECT * FROM artifacts WHERE id=?',result.artifactId);
 assert.equal(replyDocumentOrigin(reopened,artifact).source.text,p.source.text);
 const copy=join(f.directory,'synthetic-snapshot.sqlite');reopened.db.exec('VACUUM INTO '+"'"+copy.replaceAll("'","''")+"'");
 const encrypted=encryptBackup(readFileSync(copy),'synthetic-passphrase-123');
 const bytes=decryptBackup(encrypted,'synthetic-passphrase-123');
 assert.deepEqual(bytes,readFileSync(copy));
 assert.equal(f.calls,before);
 assert.equal(reviewReplyDocument(reopened,{conversationId:'iris',messageId:f.message.id}).savedArtifactId,result.artifactId);
});


test('unknown usage is not incomplete text; revoked input stales saved file without destroying backup history',async t=>{
 const f=await fixture(t,{usage:false}),p=review(f),result=save(f,p);
 assert.equal(f.store.get('SELECT state FROM requests WHERE run_id=?',f.sent.runId).state,'unknown');
 const source=f.store.get('SELECT source_message FROM runs WHERE id=?',f.sent.runId);
 f.store.run('INSERT INTO suppressed VALUES(?,?,?)',source.source_message,'synthetic-withdrawal',new Date().toISOString());
 assert.throws(()=>review(f),e=>e.code==='REPLY_DOCUMENT_STALE');
 const artifact=f.store.get('SELECT * FROM artifacts WHERE id=?',result.artifactId);
 const origin=replyDocumentOrigin(f.store,artifact);
 assert.equal(origin.current,false);assert.equal(artifact.body,p.body);
 assert.equal(origin.source,null);
 assert.match(origin.sourceUnavailableReason,/撤回|隐藏/);
 assert.equal(JSON.stringify(origin).includes(p.source.attachment.text),false);
 assert.doesNotThrow(()=>validateReplyDocumentMetadata(f.store.db));
});

test('missing local save links fail closed instead of creating a second document',async t=>{
 const f=await fixture(t),p=review(f),result=save(f,p);
 f.store.run('DELETE FROM meta WHERE key=?','reply_document_message:'+f.message.id);
 assert.throws(()=>save(f,p),e=>e.code==='REPLY_DOCUMENT_UNVERIFIED');
 assert.throws(()=>validateReplyDocumentMetadata(f.store.db));
 assert.equal(f.store.get('SELECT COUNT(*) n FROM artifacts').n,1);
 assert.equal(f.store.get('SELECT sha256 FROM artifacts WHERE id=?',result.artifactId).sha256,p.sha256);
});

test('real encrypted backup prepare/activate preserves the local document and exact origin',async t=>{
 const f=await fixture(t),p=review(f),result=save(f,p),calls=f.calls;
 const recovery=new Recovery(join(f.directory,'isolated-recovery'));
 const target=join(f.directory,'synthetic.irisbackup');
 recovery.export(f.store,target,'synthetic-backup-passphrase');
 const prepared=recovery.prepare(target,'synthetic-backup-passphrase');
 assert.ok(prepared.restoreId);
 recovery.activate(prepared.restoreId,{chargeHold:0});
 const restored=new Store(recovery.storePath());t.after(()=>restored.close());
 validateReplyDocumentMetadata(restored.db);
 const artifact=restored.get('SELECT * FROM artifacts WHERE id=?',result.artifactId);
 assert.equal(artifact.body,p.body);
 assert.equal(replyDocumentOrigin(restored,artifact).messageId,f.message.id);
 assert.equal(f.calls,calls);
 assert.doesNotThrow(()=>inspectDatabase(join(recovery.storePath(),'iris.sqlite')));
});


test('a completed exact-input first retry can become a local document in its existing budget lineage',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'iris-reply-retry-'));let calls=0;
 const r=new Runtime(directory,{fixture:true,transport:async function*(){
  calls++;
  if(calls===1)throw Object.assign(new Error('synthetic authentication failure'),{code:'AUTH_FAILED'});
  yield {type:'text',text:'完整合成纪要：三箱，每箱9件，共27件。'};
  yield {type:'usage',input:20,output:5};yield {type:'done'};
 }});
 t.after(async()=>{await r.close();rmSync(directory,{recursive:true,force:true});});
 r.profileSet(profile);
 const first=command(r,'send',{conversationId:'iris',text:'请整理合成会议材料',attachment:{filename:'source.txt',text:'三箱，每箱9件'}});
 await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',first.runId)?.state==='failed');
 const selected=r.reviewFirstRetry({conversationId:'iris',runId:first.runId});
 const second=command(r,'work.retryFirst',{conversationId:'iris',runId:first.runId,previewFingerprint:selected.fingerprint});
 await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',second.runId)?.state==='completed');
 const message=r.store.get("SELECT * FROM messages WHERE run_id=? AND role='assistant'",second.runId);
 const preview=reviewReplyDocument(r.store,{conversationId:'iris',messageId:message.id});
 assert.deepEqual(preview.source,{text:selected.source.text,attachment:selected.source.attachment});
 const saved=command(r,'document.saveReply',{conversationId:'iris',messageId:message.id,filename:'retry.md',previewFingerprint:preview.fingerprint});
 assert.equal(calls,2);
 assert.equal(r.store.get('SELECT COUNT(*) n FROM requests').n,2);
 assert.equal(r.store.get('SELECT state FROM requests WHERE run_id=?',first.runId).state,'unknown');
 assert.equal(replyDocumentOrigin(r.store,r.store.get('SELECT * FROM artifacts WHERE id=?',saved.artifactId)).runId,second.runId);
 validateReplyDocumentMetadata(r.store.db);
});

test('review binds the submitted input even if its stored text changes during delivery',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'iris-document-in-flight-'));
 let release,started=false;
 const gate=new Promise(resolve=>{release=resolve;});
 const runtime=new Runtime(dir,{fixture:true,transport:async function*(){
  started=true;await gate;
  yield {type:'text',text:'# 已核对的文稿\n原定十点到货。'};
  yield {type:'done'};
 }});
 t.after(async()=>{release();await runtime.close();rmSync(dir,{recursive:true,force:true});});
 runtime.profileSet(profile);
 const sent=command(runtime,'send',{conversationId:'iris',text:'合成交付：原定十点到货。'});
 await wait(()=>started);
 const {source_message}=runtime.store.get('SELECT source_message FROM runs WHERE id=?',sent.runId);
 runtime.store.run('UPDATE messages SET body=? WHERE id=?','临时改为下午两点。',source_message);
 release();
 await wait(()=>runtime.store.get('SELECT state FROM runs WHERE id=?',sent.runId).state==='completed');
 const reply=runtime.store.get("SELECT id FROM messages WHERE run_id=? AND role='assistant'",sent.runId);
 assert.throws(()=>reviewReplyDocument(runtime.store,{conversationId:'iris',messageId:reply.id}),{code:'REPLY_DOCUMENT_UNVERIFIED'});
 assert.equal(runtime.store.get('SELECT count(*) n FROM artifacts').n,0);
});
