import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {Store} from '../core/store.mjs';
import {schemaFor,initializeTopicSchema} from '../core/topic-schema.mjs';
import {Recovery,inspectDatabase} from '../core/recovery.mjs';
import {saveDraft,readDraft,location} from '../core/composition.mjs';
import {workPreview} from '../core/work.mjs';
import {allowedTools} from '../core/context.mjs';
import {reviewReplyDocument} from '../core/reply-document.mjs';
import {id,hash,time} from '../core/util.mjs';

const profile={endpoint:'http://127.0.0.1:8100/v1/chat/completions',model:'synthetic',
  inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256};
const command=(r,kind,payload,key=id())=>r.command({id:key,kind,payload});
const create=(r,name)=>command(r,'topic.create',{name}).conversationId;
const edit=(r,cid,body,attachment=null)=>r.store.tx(()=>saveDraft(r.store,{conversationId:cid,
  expectedRevision:readDraft(r.store,cid).revision,body,attachment}));
const send=(r,cid)=>command(r,'draft.send',{conversationId:cid,expectedRevision:readDraft(r.store,cid).revision,
  expectedEpoch:r.store.conversation(cid).epoch});
async function wait(run,r,state){
 for(let i=0;i<500;i++){const row=r.store.get('SELECT state FROM runs WHERE id=?',run.runId);
   if(row?.state===state)return;await new Promise(resolve=>setTimeout(resolve,4));}
 assert.equal(r.store.get('SELECT state FROM runs WHERE id=?',run.runId)?.state,state);
}
function fixture(t,transport){
 const dir=mkdtempSync(join(tmpdir(),'iris-topics-'));
 let runtime=new Runtime(dir,{fixture:true,transport});
 t.after(async()=>{await runtime.close();rmSync(dir,{recursive:true,force:true});});
 return {dir,get r(){return runtime;},async restart(){await runtime.close();runtime=new Runtime(dir,{fixture:true,transport});}};
}

test('a topic name never selects an identity or grants main, price, memory, role or MCP tools',async t=>{
 const packets=[];
 const f=fixture(t,async function*(_profile,request){
   packets.push(structuredClone(request));yield {type:'tool',id:id(),name:'query_prices',args:{query:'纸'}};
   yield {type:'usage',input:21,output:4};yield {type:'done'};
 });
 const r=f.r,key=id(),expected=command(r,'topic.create',{name:'秋集·布展'},key);
 assert.deepEqual(command(r,'topic.create',{name:'秋集·布展'},key),expected);
 const a=expected.conversationId,b=create(r,'秋集·布置');
 assert.throws(()=>create(r,'秋集·布展'),{code:'TOPIC_NAME_TAKEN'});
 assert.throws(()=>create(r,'价格记录'),{code:'TOPIC_NAME_TAKEN'});
 edit(r,a,'A17文本',{filename:'a.txt',text:'A附件'});edit(r,b,'B29文本');edit(r,'prices','P36草稿');
 r.store.message('iris','user','MAIN_旧历史');r.store.message('prices','user','PRICE_旧历史');
 command(r,'topic.rename',{conversationId:b,expectedRevision:1,name:'秋集·采购'});
 assert.throws(()=>command(r,'topic.rename',{conversationId:b,expectedRevision:1,name:'旧改名'}),{code:'TOPIC_CHANGED'});
 assert.throws(()=>command(r,'topic.rename',{conversationId:'iris',expectedRevision:1,name:'其他'}),{code:'TOPIC_SCOPE'});
 assert.throws(()=>command(r,'draft.move',{from:a,to:'prices',sourceRevision:1,targetRevision:1}),{code:'DRAFT_SCOPE'});
 assert.equal(r.store.get('SELECT count(*) n FROM requests').n,0);
 r.profileSet(profile);const sent=send(r,b);await wait(sent,r,'failed');
 assert.deepEqual(allowedTools('topic',true).map(t=>t.function.name).sort(),['create_artifact','read_artifact']);
 assert.equal(packets.length,1);assert.match(JSON.stringify(packets[0]),/B29文本/);
 assert.doesNotMatch(JSON.stringify(packets[0]),/MAIN_旧历史|PRICE_旧历史|P36草稿|A17文本|A附件|秋集·采购/);
 assert.equal(r.store.get('SELECT count(*) n FROM actions').n,0);
 assert.equal(r.store.get('SELECT count(*) n FROM prices').n,0);
 await f.restart();
 assert.equal(location(f.r.store).conversationId,b);assert.equal(f.r.store.conversation(b).name,'秋集·采购');
 assert.equal(readDraft(f.r.store,a).attachment.text,'A附件');assert.equal(readDraft(f.r.store,'prices').body,'P36草稿');
 assert.equal(packets.length,1);
});

test('only the reviewed topic file enters the main draft; stale sources, occupied drafts and command replay have no side effects',async t=>{
 const packets=[];
 const f=fixture(t,async function*(_profile,request){packets.push(structuredClone(request));
   yield {type:'text',text:'# 展区验收\n公开交付文字'};yield {type:'usage',input:21,output:4};yield {type:'done'};});
 const r=f.r,cid=create(r,'展区'),other=create(r,'别的主题');
 r.profileSet(profile);edit(r,cid,'只用于本主题的手写过程');const turn=send(r,cid);await wait(turn,r,'completed');
 const message=r.snapshot(cid).messages.find(m=>m.role==='assistant');assert.equal(message.actor_name,'Iris');assert.ok(message.canReviewDocument);
 const preview=reviewReplyDocument(r.store,{conversationId:cid,messageId:message.id});
 const saved=command(r,'document.saveReply',{conversationId:cid,messageId:message.id,filename:'验收.md',previewFingerprint:preview.fingerprint});
 const raw=r.artifact(saved.artifactId,cid),source={conversationId:cid,artifactId:raw.id,sha256:raw.sha256};
 assert.throws(()=>command(r,'topic.stageFile',{...source,conversationId:other,expectedRevision:0}),{code:'TOPIC_FILE_CHANGED'});
 edit(r,'iris','手头还有一件事');
 assert.throws(()=>command(r,'topic.stageFile',{...source,expectedRevision:1}),{code:'DRAFT_OCCUPIED'});
 assert.equal(readDraft(r.store,'iris').body,'手头还有一件事');edit(r,'iris','');
 const key=id(),input={...source,expectedRevision:2},stage=command(r,'topic.stageFile',input,key);
 assert.deepEqual(command(r,'topic.stageFile',input,key),stage);
 assert.equal(packets.length,1);assert.equal(r.snapshot('iris').draftOrigin.name,'展区');
 edit(r,'iris','读所选文件',readDraft(r.store,'iris').attachment);
 assert.equal(inspectDatabase(join(f.dir,'iris.sqlite')).schemaVersion,4);
 r.store.run('INSERT INTO meta VALUES(?,?)','work_superseded:'+turn.runId,JSON.stringify({newRunId:'later'}));
 assert.throws(()=>send(r,'iris'),{code:'TOPIC_FILE_STALE'});assert.equal(packets.length,1);
 assert.equal(readDraft(r.store,'iris').attachment.text,raw.body);
 assert.throws(()=>command(r,'topic.stageFile',{...source,expectedRevision:0}),{code:'TOPIC_FILE_STALE'});
 // The user can remove the attachment and continue their own writing without the old grant.
 edit(r,'iris','保留自己的草稿');assert.equal(r.snapshot('iris').draftOrigin,null);
 await wait(send(r,'iris'),r,'completed');assert.equal(packets.length,2);
 assert.doesNotMatch(JSON.stringify(packets[1]),/公开交付文字|只用于本主题/);
 assert.deepEqual(command(r,'topic.stageFile',input,key),stage);
 assert.equal(readDraft(r.store,'iris').attachment,null);
});

test('a newer request owns the task surface and revising a shared file expires an outstanding main approval',async t=>{
 const f=fixture(t,async function*(_profile,request){
   const last=request.messages.at(-1),user=request.messages.findLast(m=>m.role==='user')?.content??'';
   if(last.role==='tool')yield {type:'text',text:'文件已保存'};
   else if(user.includes('提出保存')&&!user.includes('只放两张桌'))yield {type:'tool',id:id(),name:'create_artifact',args:{filename:'验收.md',body:'区域一放四张桌。'}};
   else yield {type:'text',text:'已根据新要求整理。'};
   yield {type:'usage',input:21,output:4};yield {type:'done'};
 });
 const r=f.r,cid=create(r,'印务'),s=r.store;r.profileSet(profile);
 edit(r,cid,'第一次，提出保存文稿');const first=send(r,cid);await wait(first,r,'waiting_approval');
 const accept=(action,origin)=>command(r,'approve',{originConversationId:origin,actionId:action.id,approved:true,expectedSignature:action.signature});
 const action=r.snapshot(cid).actions[0];
 assert.throws(()=>accept(action,'iris'),{code:'APPROVAL_SURFACE'});accept(action,cid);await wait(first,r,'completed');
 const file=s.get('SELECT * FROM artifacts WHERE run_id=?',first.runId);
 command(r,'topic.stageFile',{conversationId:cid,artifactId:file.id,sha256:file.sha256,expectedRevision:0});
 edit(r,'iris','请根据这份文件提出保存建议',readDraft(s,'iris').attachment);
 const main=send(r,'iris');await wait(main,r,'waiting_approval');const mainAction=r.snapshot('iris').actions[0];
 const preview=workPreview(s,first.runId);
 const revision=command(r,'work.revise',{runId:first.runId,changes:'改成只放两张桌。',previewFingerprint:preview.fingerprint});
 assert.equal(r.snapshot('iris').actions[0].reviewable,false);
 assert.throws(()=>accept(mainAction,'iris'),{code:'APPROVAL_UNVERIFIED'});
 assert.equal(s.get("SELECT count(*) n FROM artifacts WHERE conversation_id='iris'").n,0);
 command(r,'stop',{runId:main.runId});await wait(revision,r,'completed');
 edit(r,cid,'另一天的安排，提出保存');const newer=send(r,cid);await wait(newer,r,'waiting_approval');
 const page=r.snapshot(cid);assert.equal(page.work,null);assert.equal(page.actions[0].run_id,newer.runId);
 assert.ok(page.artifacts.some(a=>a.id===file.id));assert.ok(page.messages.some(m=>m.attachment?.artifactId===file.id));
 assert.equal(inspectDatabase(join(f.dir,'iris.sqlite')).schemaVersion,4);
});

test('interrupting the schema upgrade rolls back every parent row; real v3 backups open in v4 and file identities survive',t=>{
 const root=mkdtempSync(join(tmpdir(),'iris-topic-upgrade-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.equal(hash(schemaFor(3)),'84948d56d09336c74485c83a0c6c4bdfc597fc68fd634002e417c26575f446f6');
 const path=join(root,'iris.sqlite'),db=new DatabaseSync(path);db.exec(schemaFor(3));db.exec('PRAGMA user_version=3');
 for(const [cid,kind] of [['iris','main'],['prices','price'],['existing-role','role']])
   db.prepare('INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,?,?,?,?)').run(cid,cid,kind,'',0,time());
 for(const cid of ['iris','prices'])db.prepare('INSERT INTO drafts(conversation_id,body) VALUES(?,?)').run(cid,'旧稿 '+cid);
 db.prepare("INSERT INTO messages(id,conversation_id,role,body,status,segment,created_at) VALUES('source','iris','user','来源原话','complete',0,?)").run(time());
 db.prepare("INSERT INTO runs(id,root_id,conversation_id,source_message,state,epoch,segment,created_at,updated_at) VALUES('run','run','iris','source','completed',0,0,?,?)").run(time(),time());
 db.prepare("INSERT INTO artifacts VALUES('file','iris','run','旧稿.md','文稿正文',?,?)").run(hash('文稿正文'),time());
 db.prepare("INSERT INTO memories VALUES('memory','iris','事实','source',?,'personal_chat',1,'active',?)").run(hash('来源原话'),time());
 db.prepare("INSERT INTO prices(id,item,amount_minor,currency,source_id,revision,state,created_at) VALUES('price','合成票价',3300,'CNY','source',1,'active',?)").run(time());
 assert.equal(inspectDatabase(path).schemaVersion,3);
 const original=()=>Object.fromEntries(['conversations','messages','drafts','artifacts','memories','prices','runs']
   .map(table=>[table,db.prepare('SELECT rowid,* FROM '+table+' ORDER BY rowid').all()]));
 const prior=original();assert.throws(()=>initializeTopicSchema(db,{checkpoint(step){if(step==='old_table_detached')throw Error('simulated power loss');}}),/simulated/);
 assert.deepEqual(original(),prior);assert.equal(db.prepare('PRAGMA user_version').get().user_version,3);
 assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
 initializeTopicSchema(db);assert.deepEqual(original(),prior);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.equal(inspectDatabase(path).schemaVersion,4);db.close();
 const store=new Store(root);
 try{const recovery=new Recovery(root),backup=join(root,'test-backup'),pass='disposable topic test phrase';
   recovery.export(store,backup,pass);assert.equal(recovery.prepare(backup,pass).summary.schemaVersion,4);
   assert.equal(store.get("SELECT body FROM drafts WHERE conversation_id='iris'").body,'旧稿 iris');
 }finally{store.close();}
});
