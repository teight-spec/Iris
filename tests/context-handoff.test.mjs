import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../core/store.mjs';
import {profileInput} from '../core/provider.mjs';
import {id,hash,time} from '../core/util.mjs';
import {handoffPreview,stageHandoff,handoffPending,clearPendingHandoff,claimHandoff,
 handoffMaterial,validateHandoffMetadata,refreshPendingReceiverEpoch} from '../core/context-handoff.mjs';

function setup(t,{fixture=false}={}) {
 const directory=mkdtempSync(join(tmpdir(),'iris-context-handoff-'));
 let store=new Store(directory);
 const profile=profileInput({endpoint:fixture?'http://127.0.0.1:43210/chat/completions':
  'https://model.example/chat/completions',model:'synthetic',inputPrice:1,outputPrice:2,
  contextTokens:16000,outputTokens:256},{fixture});
 store.run('INSERT INTO meta VALUES(?,?)','profile',JSON.stringify(profile));
 t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
 return {profile,get store(){return store;},reopen(){store.close();store=new Store(directory);}};
}

function original(store,body,{cid='iris',role='user',attachment=null,state='completed',parent=null}={}) {
 const conversation=store.conversation(cid);
 const messageId=store.message(cid,role,body,{attachment});
 const runId=id();
 store.run(`INSERT INTO runs(id,root_id,conversation_id,source_message,parent_run,state,epoch,segment,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`,runId,parent??runId,cid,messageId,parent,state,
  conversation.epoch,conversation.segment,time(),time());
 return {messageId,run:store.get('SELECT * FROM runs WHERE id=?',runId)};
}

function select(store,profile,ids,{cid='iris',fixture=false}={}) {
 const preview=handoffPreview(store,cid,profile,{fixture});
 const items=preview.candidates.filter(candidate=>ids.includes(candidate.id))
  .map(({id,digest})=>({id,digest}));
 return stageHandoff(store,cid,profile,{expectedEpoch:preview.epoch,receiver:preview.receiver.fingerprint,items},{fixture});
}

function nextSegment(store,cid='iris') {
 store.run('UPDATE conversations SET segment=segment+1,epoch=epoch+1 WHERE id=?',cid);
}

function expectCode(callback,code='HANDOFF_STALE') {
 assert.throws(callback,{code});
}

test('selected exact original travels one segment and one manual root, with only IDs/hashes persisted',t=>{
 const {store,profile}=setup(t);
 const quote='周六的计划改成四人，预算160元。';
 const previous=original(store,quote);
 store.run('UPDATE drafts SET body=? WHERE conversation_id=?','仍留在本机的草稿','iris');
 const staged=select(store,profile,[previous.messageId]);
 assert.equal(store.get('SELECT body FROM drafts WHERE conversation_id=?','iris').body,'仍留在本机的草稿');
 assert.ok(!JSON.stringify(store.all("SELECT value FROM meta WHERE key LIKE 'context_handoff_%'")).includes(quote));
 assert.equal(handoffPending(store,'iris',profile).selectionId,staged.selectionId);
 nextSegment(store);
 const current=original(store,'请继续安排',{state:'queued'}).run;
 const claimed=claimHandoff(store,current,profile,{expectedSelection:staged.selectionId});
 assert.equal(claimed.claimed,true);
 assert.equal(handoffPending(store,'iris',profile),null);
 const output=handoffMaterial(store,current,profile);
 assert.deepEqual(JSON.parse(output.material).quotes.map(item=>item.text),[quote]);
 assert.deepEqual(output.refs,[{id:previous.messageId,hash:hash({body:quote,attachment:null})}]);
 assert.equal(validateHandoffMetadata(store.db).validated,1);
 const next=original(store,'另一次问题',{state:'queued'}).run;
 assert.deepEqual(handoffMaterial(store,next,profile),{material:'',refs:[]});
 assert.deepEqual(claimHandoff(store,next,profile),{claimed:false});
});

test('pending requires the exact reviewed selection and cannot silently consume a draft',t=>{
 const {store,profile}=setup(t);
 const previous=original(store,'旧原话');
 const staged=select(store,profile,[previous.messageId]);
 nextSegment(store);
 const current=original(store,'新问题',{state:'queued'}).run;
 expectCode(()=>claimHandoff(store,current,profile),'HANDOFF_SELECTION_CHANGED');
 expectCode(()=>claimHandoff(store,current,profile,{expectedSelection:'wrong'}),'HANDOFF_SELECTION_CHANGED');
 assert.equal(handoffPending(store,'iris',profile).count,1);
 claimHandoff(store,current,profile,{expectedSelection:staged.selectionId});
 assert.equal(claimHandoff(store,current,profile,{expectedSelection:staged.selectionId}).repeated,true);
 expectCode(()=>clearPendingHandoff(store,'iris',{expectedSelection:staged.selectionId}),'HANDOFF_SELECTION_CHANGED');
});

test('source mutation and suppression invalidate pending preview without returning original text',t=>{
 for(const mutation of ['body','suppressed']){
  const {store,profile}=setup(t);
  const previous=original(store,'原始核对文字');
  const staged=select(store,profile,[previous.messageId]);
  nextSegment(store);
  const current=original(store,'新问题',{state:'queued'}).run;
  if(mutation==='body')store.run('UPDATE messages SET body=? WHERE id=?','更正后文字',previous.messageId);
  else store.run('INSERT INTO suppressed VALUES(?,?,?)',previous.messageId,'withdrawn',time());
  const pending=handoffPending(store,'iris',profile);
  assert.equal(pending.usable,false);
  assert.ok(pending.items.every(item=>!Object.hasOwn(item,'text')));
  expectCode(()=>claimHandoff(store,current,profile,{expectedSelection:staged.selectionId}));
  assert.equal(handoffPending(store,'iris',profile).count,1);
 }
});

test('receiver changes, invalid connection floors and cross-conversation claims cannot disclose',t=>{
 const {store,profile}=setup(t);
 const previous=original(store,'只属于主会话的原话');
 const staged=select(store,profile,[previous.messageId]);
 nextSegment(store);
 const other=original(store,'价格问题',{cid:'prices',state:'queued'}).run;
 expectCode(()=>claimHandoff(store,other,profile,{expectedSelection:staged.selectionId}),'HANDOFF_SELECTION_CHANGED');
 const different=profileInput({...profileInputFields(profile),model:'other'});
 store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(different),'profile');
 assert.equal(handoffPending(store,'iris',different).usable,false);
 assert.ok(handoffPending(store,'iris',different).items.every(item=>!Object.hasOwn(item,'text')));
 store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(profile),'profile');
 store.run('INSERT INTO meta VALUES(?,?)','connection_floor:iris','1');
 assert.equal(handoffPending(store,'iris',profile).usable,false);
});

function profileInputFields(profile) {
 const {fingerprint,...input}=profile;
 return input;
}

test('only genuine original root text is offered; attached originals and generated tasks are excluded',t=>{
 const {store,profile}=setup(t);
 const valid=original(store,'真正手动原话');
 original(store,'助手正文',{role:'assistant'});
 original(store,'旧附件提示',{attachment:{filename:'private.txt',text:'不得作为旧引文'}});
 original(store,'程序修订',{attachment:{type:'work_revision',revision:2,fromRun:valid.run.id}});
 const synthesized=original(store,'综合任务原话');
 store.run('INSERT INTO meta VALUES(?,?)','synthesis:'+synthesized.run.id,'{}');
 const revised=original(store,'无附件但有修订元数据');
 store.run('INSERT INTO meta VALUES(?,?)','work_revision:'+revised.run.id,'{}');
 original(store,'子任务',{parent:valid.run.id});
 store.message('iris','user','没有根任务的程序消息');
 const preview=handoffPreview(store,'iris',profile);
 assert.deepEqual(preview.candidates.map(item=>item.id),[valid.messageId]);
});

test('claim target may contain this send’s explicit file but may not be a revision or child',t=>{
 const {store,profile}=setup(t);
 const previous=original(store,'旧的短纯原话');
 const staged=select(store,profile,[previous.messageId]);
 nextSegment(store);
 const revised=original(store,'自动修订',{attachment:{type:'work_revision',revision:2,fromRun:previous.run.id},state:'queued'}).run;
 expectCode(()=>claimHandoff(store,revised,profile,{expectedSelection:staged.selectionId}),'HANDOFF_SCOPE');
 const current=original(store,'处理我这次明示附带的新文件',{
  attachment:{filename:'current.txt',text:'本次选择的文件内容'},state:'queued',
 }).run;
 claimHandoff(store,current,profile,{expectedSelection:staged.selectionId});
 const output=handoffMaterial(store,current,profile);
 assert.ok(output.material.includes('旧的短纯原话'));
 assert.ok(!output.material.includes('本次选择的文件内容'));
});

test('recent window and literal lookup do not expand into old segments or wildcard search',t=>{
 const {store,profile}=setup(t);
 const hidden=original(store,'窗口外100%_唯一');
 for(let index=0;index<80;index++)original(store,'最近原话'+index);
 const outside=handoffPreview(store,'iris',profile,{query:'100%_'});
 assert.equal(outside.limited,true);
 assert.equal(outside.candidates.length,0);
 const recent=original(store,'字面100%_限定');
 const matched=handoffPreview(store,'iris',profile,{query:'100%_'});
 assert.deepEqual(matched.candidates.map(item=>item.id),[recent.messageId]);
 expectCode(()=>stageHandoff(store,'iris',profile,{expectedEpoch:matched.epoch,receiver:matched.receiver.fingerprint,
  items:[{id:hidden.messageId,digest:hash({body:'窗口外100%_唯一',attachment:null})}]}));
 nextSegment(store);
 assert.equal(handoffPreview(store,'iris',profile).candidates.length,0);
});

test('multibyte quotes are never clipped and the complete JSON material has a hard byte limit',t=>{
 const {store,profile}=setup(t);
 const full=original(store,'汉'.repeat(600));
 original(store,'汉'.repeat(601));
 const second=original(store,'字'.repeat(550));
 const preview=handoffPreview(store,'iris',profile);
 assert.equal(preview.limited,true);
 assert.equal(Buffer.byteLength(preview.candidates.find(item=>item.id===full.messageId).text),1800);
 expectCode(()=>select(store,profile,[full.messageId,second.messageId]),'HANDOFF_LIMIT');
 const staged=select(store,profile,[full.messageId]);
 nextSegment(store);
 const current=original(store,'本次新问题',{state:'queued'}).run;
 claimHandoff(store,current,profile,{expectedSelection:staged.selectionId});
 const material=handoffMaterial(store,current,profile).material;
 assert.ok(Buffer.byteLength(material)<=3000);
 assert.equal(JSON.parse(material).quotes[0].text.length,600);
});

test('invalid fact dependencies and revoked provenance never become selectable quotes',t=>{
 const {store,profile}=setup(t);
 const previous=original(store,'依赖记忆的旧原话');
 const memoryId=id();
 store.run('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',memoryId,'iris','合成事实',previous.messageId,
  hash('依赖记忆的旧原话'),'personal_chat',1,'active',time());
 store.run('UPDATE messages SET memory_refs=? WHERE id=?',JSON.stringify([{id:memoryId,revision:1}]),previous.messageId);
 const staged=select(store,profile,[previous.messageId]);
 store.run('UPDATE memories SET state=? WHERE id=?','deleted',memoryId);
 assert.equal(handoffPreview(store,'iris',profile).candidates.length,0);
 assert.equal(handoffPending(store,'iris',profile).usable,false);
 nextSegment(store);
 const current=original(store,'新问题',{state:'queued'}).run;
 expectCode(()=>claimHandoff(store,current,profile,{expectedSelection:staged.selectionId}));
});

test('stale clear uses selection CAS; transaction rollback retains original pending authorization',t=>{
 const {store,profile}=setup(t);
 const first=original(store,'第一条');
 const second=original(store,'第二条');
 const firstStage=select(store,profile,[first.messageId]);
 const secondStage=select(store,profile,[second.messageId]);
 expectCode(()=>clearPendingHandoff(store,'iris',{expectedSelection:firstStage.selectionId}),'HANDOFF_SELECTION_CHANGED');
 nextSegment(store);
 const current=original(store,'新问题',{state:'queued'}).run;
 assert.throws(()=>store.tx(()=>{
  claimHandoff(store,current,profile,{expectedSelection:secondStage.selectionId});
  throw new Error('synthetic admission failure');
 }));
 assert.equal(handoffPending(store,'iris',profile).selectionId,secondStage.selectionId);
 assert.equal(store.get("SELECT COUNT(*) n FROM meta WHERE key LIKE 'context_handoff_run:%'").n,0);
 assert.equal(clearPendingHandoff(store,'iris').cleared,true);
});

test('recovery validates only reference metadata and never creates consent or copies source text',t=>{
 const fixture=setup(t);
 assert.equal(validateHandoffMetadata(fixture.store.db).validated,0);
 const previous=original(fixture.store,'可安全重开后重新核对的原话');
 const staged=select(fixture.store,fixture.profile,[previous.messageId]);
 nextSegment(fixture.store);
 fixture.reopen();
 assert.equal(validateHandoffMetadata(fixture.store.db).validated,1);
 assert.equal(handoffPending(fixture.store,'iris',null).usable,false);
 assert.equal(handoffPending(fixture.store,'iris',fixture.profile).selectionId,staged.selectionId);
 assert.equal(fixture.store.get("SELECT COUNT(*) n FROM meta WHERE key LIKE 'context_handoff_run:%'").n,0);
 const row=fixture.store.get("SELECT key,value FROM meta WHERE key LIKE 'context_handoff_pending:%'");
 const record=JSON.parse(row.value);
 fixture.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify({...record,text:'forged raw text'}),row.key);
 expectCode(()=>validateHandoffMetadata(fixture.store.db),'HANDOFF_METADATA');
});

test('explicit loopback fixtures require fixture admission and do not grant a production receiver',t=>{
 const {store,profile}=setup(t,{fixture:true});
 const previous=original(store,'合成回环原话');
 expectCode(()=>handoffPreview(store,'iris',profile),'HANDOFF_RECEIVER');
 const staged=select(store,profile,[previous.messageId],{fixture:true});
 nextSegment(store);
 const current=original(store,'新问题',{state:'queued'}).run;
 claimHandoff(store,current,profile,{expectedSelection:staged.selectionId,fixture:true});
 assert.ok(handoffMaterial(store,current,profile,{fixture:true}).material.includes('合成回环原话'));
 expectCode(()=>handoffMaterial(store,current,profile),'HANDOFF_RECEIVER');
});

test('three quote limit, claimed-source invalidation and first-manual-root binding remain strict',t=>{
 const {store,profile}=setup(t);
 const prior=Array.from({length:4},(_,index)=>original(store,'原话'+index));
 expectCode(()=>select(store,profile,prior.map(item=>item.messageId)),'HANDOFF_LIMIT');
 const staged=select(store,profile,prior.slice(0,3).map(item=>item.messageId));
 nextSegment(store);
 const first=original(store,'真正下一次手动发送',{state:'queued'}).run;
 const second=original(store,'再后一次发送',{state:'queued'}).run;
 expectCode(()=>claimHandoff(store,second,profile,{expectedSelection:staged.selectionId}));
 const forged={...first,epoch:first.epoch+1};
 expectCode(()=>claimHandoff(store,forged,profile,{expectedSelection:staged.selectionId}),'HANDOFF_SCOPE');
 claimHandoff(store,first,profile,{expectedSelection:staged.selectionId});
 assert.equal(JSON.parse(handoffMaterial(store,first,profile).material).quotes.length,3);
 store.run('INSERT INTO suppressed VALUES(?,?,?)',prior[0].messageId,'withdrawn',time());
 expectCode(()=>handoffMaterial(store,first,profile));
});

test('recovery metadata rejects owner/key and run binding changes without validating them as consent',t=>{
 for(const mutation of ['owner','run']){
  const {store,profile}=setup(t);
  const previous=original(store,'恢复来源');
  const staged=select(store,profile,[previous.messageId]);
  nextSegment(store);
  const run=original(store,'手动新消息',{state:'queued'}).run;
  claimHandoff(store,run,profile,{expectedSelection:staged.selectionId});
  const row=store.get("SELECT key,value FROM meta WHERE key LIKE 'context_handoff_run:%'");
  const record=JSON.parse(row.value);
  if(mutation==='owner')record.owner='prices';
  else record.runId='missing-run';
  // Even a recomputed ordinary hash is not proof of ownership or a valid run.
  record.selectionId=hash({format:record.format,owner:record.owner,receiver:record.receiver,
   from:record.from,target:record.target,refs:record.refs});
  store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(record),row.key);
  expectCode(()=>validateHandoffMetadata(store.db),'HANDOFF_METADATA');
 }
});


test('stage accepts only the exact receiver fingerprint string, never an object or a substitute',t=>{
 const {store,profile}=setup(t);
 const previous=original(store,'连接核对原话');
 const preview=handoffPreview(store,'iris',profile);
 const selection={expectedEpoch:preview.epoch,items:preview.candidates.map(({id,digest})=>({id,digest}))};
 for(const receiver of [preview.receiver,'0'.repeat(64),null,undefined])
  expectCode(()=>stageHandoff(store,'iris',profile,{...selection,receiver}),'HANDOFF_RECEIVER');
 const staged=stageHandoff(store,'iris',profile,{...selection,receiver:profile.fingerprint});
 assert.equal(handoffPending(store,'iris',profile).selectionId,staged.selectionId);
 assert.equal(handoffPending(store,'iris',profile).receiver.fingerprint,profile.fingerprint);
});


test('explicit same-receiver reconnect refreshes only unused pending epoch, rejecting old selection CAS',t=>{
 const fixture=setup(t);
 const previous=original(fixture.store,'重启后再次核对的原话');
 const staged=select(fixture.store,fixture.profile,[previous.messageId]);
 nextSegment(fixture.store);
 fixture.reopen();
 const store=fixture.store;
 let refreshed;
 store.tx(()=>{
  refreshed=refreshPendingReceiverEpoch(store,'iris',fixture.profile);
  store.run('UPDATE conversations SET epoch=epoch+1 WHERE id=?','iris');
 });
 assert.equal(refreshed.refreshed,true);
 assert.notEqual(refreshed.selectionId,staged.selectionId);
 const pending=handoffPending(store,'iris',fixture.profile);
 assert.equal(pending.usable,true);
 assert.equal(pending.selectionId,refreshed.selectionId);
 assert.equal(validateHandoffMetadata(store.db).validated,1);
 const current=original(store,'经这次人工核对后发送',{state:'queued'}).run;
 expectCode(()=>claimHandoff(store,current,fixture.profile,{expectedSelection:staged.selectionId}),
  'HANDOFF_SELECTION_CHANGED');
 claimHandoff(store,current,fixture.profile,{expectedSelection:refreshed.selectionId});
 assert.ok(handoffMaterial(store,current,fixture.profile).material.includes('重启后再次核对的原话'));
 const historical=store.get("SELECT value FROM meta WHERE key LIKE 'context_handoff_run:%'").value;
 assert.equal(refreshPendingReceiverEpoch(store,'iris',fixture.profile).refreshed,false);
 assert.equal(store.get("SELECT value FROM meta WHERE key LIKE 'context_handoff_run:%'").value,historical);
});

test('receiver refresh never expands default new scope, stale quotes, premature stage or a used segment',t=>{
 for(const scenario of ['different-receiver','new-segment','stale-quote','premature','used-segment']){
  const {store,profile}=setup(t);
  const previous=original(store,'不能自动扩大的原话');
  select(store,profile,[previous.messageId]);
  if(scenario!=='premature')nextSegment(store);
  let candidateProfile=profile;
  if(scenario==='different-receiver')candidateProfile=profileInput({...profileInputFields(profile),model:'other'});
  if(scenario==='new-segment')nextSegment(store);
  if(scenario==='stale-quote')store.run('INSERT INTO suppressed VALUES(?,?,?)',previous.messageId,'withdrawn',time());
  if(scenario==='used-segment')original(store,'本段已经手动发过',{state:'queued'});
  const before=store.get("SELECT value FROM meta WHERE key LIKE 'context_handoff_pending:%'").value;
  assert.deepEqual(refreshPendingReceiverEpoch(store,'iris',candidateProfile),{refreshed:false});
  assert.equal(store.get("SELECT value FROM meta WHERE key LIKE 'context_handoff_pending:%'").value,before);
 }
});

test('10k historical/other roots keep window and selected-source reads bounded in SQL',t=>{
 const {store,profile}=setup(t);
 store.tx(()=>{
  for(let index=0;index<10000;index++)
   original(store,'历史合成原话'+index,{cid:index%2===0?'iris':'prices'});
 });
 nextSegment(store);
 const current=[];
 for(let index=0;index<80;index++)current.push(original(store,'当前短原话'+index));
 original(store,'巨'.repeat(1000000));
 original(store,'附文件的当前提示',{attachment:{filename:'synthetic.txt',text:'文'.repeat(400000)}});

 const windowSQL=`SELECT source_message AS id FROM runs WHERE conversation_id=? AND segment=?
  AND parent_run IS NULL AND root_id=id ORDER BY rowid DESC LIMIT ?`;
 const plan=store.all('EXPLAIN QUERY PLAN '+windowSQL,'iris',1,81);
 assert.ok(plan.some(row=>row.detail.includes('runs_context_roots')));
 assert.ok(!plan.some(row=>/TEMP B-TREE|SCAN runs/.test(row.detail)));
 const sourcePlan=store.all(`EXPLAIN QUERY PLAN SELECT m.id FROM messages m JOIN runs r
  ON r.source_message=m.id AND r.conversation_id=m.conversation_id
  WHERE m.id=? AND m.conversation_id=? AND r.parent_run IS NULL AND r.root_id=r.id LIMIT 2`,
  current.at(-1).messageId,'iris');
 assert.ok(sourcePlan.some(row=>row.detail.includes('runs_source_owner')),
  'the release schema must include the compatible source/owner lookup index');

 const originalAll=store.all.bind(store);
 const originalGet=store.get.bind(store);
 let windowQueries=0,sourceQueries=0,sourceBytes=0,floorQueries=0;
 store.all=(sql,...args)=>{
  if(sql.includes('SELECT source_message AS id FROM runs'))windowQueries++;
  const rows=originalAll(sql,...args);
  if(sql.includes('r.id AS origin_run')){
   sourceQueries++;
   for(const row of rows){
    sourceBytes+=Buffer.byteLength(row.body);
    assert.equal(row.attachment,null);
    assert.ok(Buffer.byteLength(row.body)<=1800,'large original must be rejected before entering JS');
   }
  }
  return rows;
 };
 store.get=(sql,...args)=>{
  if(args.includes('connection_floor:iris'))floorQueries++;
  return originalGet(sql,...args);
 };

 const preview=handoffPreview(store,'iris',profile);
 assert.equal(windowQueries,1);
 assert.equal(sourceQueries,80);
 assert.equal(floorQueries,1);
 assert.ok(sourceBytes<=80*1800);
 assert.equal(preview.limited,true);
 assert.ok(preview.candidates.length<=12);
 const previewReads={windowQueries,sourceQueries,sourceBytes,floorQueries};
 windowQueries=0;
 sourceQueries=0;
 sourceBytes=0;
 floorQueries=0;
 const items=preview.candidates.slice(0,3).map(({id,digest})=>({id,digest}));
 stageHandoff(store,'iris',profile,{expectedEpoch:preview.epoch,receiver:profile.fingerprint,items});
 assert.equal(windowQueries,1);
 assert.equal(sourceQueries,3);
 assert.equal(floorQueries,1);
 t.diagnostic(JSON.stringify({historicalOtherRoots:10000,previewReads,
  stageReads:{windowQueries,sourceQueries,sourceBytes,floorQueries},
  windowPlan:plan.map(row=>row.detail),sourcePlan:sourcePlan.map(row=>row.detail)}));
});
