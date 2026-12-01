import {hash,id,time,json,parse,object,text,fail} from './util.mjs';
import {verifiedProfile} from './provider.mjs';
import {connectionFloor} from './connection-scope.mjs';
import {runDependencies,artifactStatus,recordArtifactProvenance} from './work-artifacts.mjs';

const invalid=()=>fail('REPLY_DOCUMENT_UNVERIFIED','这条回复的完整正文、请求或来源无法核对，未保存文稿');
const decode=value=>{try{return parse(value);}catch{return invalid();}};
const digest=source=>hash({body:source.body,attachment:source.attachment?decode(source.attachment):null});
const receiptKey=id=>'reply_document:'+id;
const pointerKey=id=>'reply_document_message:'+id;
function suggestedName(body){
 const heading=/^#\s+(.+)$/mu.exec(body)?.[1]??'';
 const safe=heading.replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().replace(/^[. ]+|[. ]+$/gu,'');
 return (Array.from(safe).slice(0,60).join('')||'Iris文稿')+'.md';
}
function filename(value){
 if(typeof value!=='string'||!/^[^/\\\x00-\x1f]{1,100}\.(md|txt)$/i.test(value)||value.startsWith('.')||Buffer.byteLength(value)>255||/[:\u202a-\u202e\u2066-\u2069]/u.test(value))
  fail('REPLY_DOCUMENT_FILENAME','请使用普通 .md 或 .txt 文件名');
 return value;
}
function snapshot(store,{conversationId,messageId},{historical=false}={}){
 const cid=text(conversationId,100),mid=text(messageId,100),owner=store.conversation(cid);
 if(!owner||!['main','topic'].includes(owner.kind))fail('REPLY_DOCUMENT_SCOPE','请在原对话保存 Iris 的完整文字回复');
 const message=store.get('SELECT * FROM messages WHERE id=? AND conversation_id=?',mid,cid);
 const run=message?.run_id?store.get('SELECT * FROM runs WHERE id=? AND conversation_id=?',message.run_id,cid):null;
 if(!message||message.role!=='assistant'||message.status!=='complete'||message.attachment||
    typeof message.body!=='string'||!message.body.trim()||Buffer.byteLength(message.body)>200000||
    !run||run.parent_run||run.root_id!==run.id||run.state!=='completed'||run.step!==1||run.tool_count!==0)invalid();
 const source=store.get("SELECT * FROM messages WHERE id=? AND conversation_id=? AND role='user'",run.source_message,cid);
 if(!source||source.status!=='complete'||source.segment!==run.segment||message.segment!==run.segment||
    store.get('SELECT id FROM actions WHERE run_id=? LIMIT 1',run.id)||
    store.get('SELECT id FROM runs WHERE parent_run=? LIMIT 1',run.id)||
    store.get("SELECT id FROM messages WHERE run_id=? AND (role='tool' OR role='assistant' AND id<>?) LIMIT 1",run.id,mid))invalid();
 if(!historical&&(run.epoch!==owner.epoch||run.segment<connectionFloor(store,cid)||
    store.get('SELECT key FROM meta WHERE key=?','work_superseded:'+run.id)))
  fail('REPLY_DOCUMENT_STALE','这条回复已超出当前任务或资料范围，保留原文但未另存为现行文稿');
 if(!historical&&store.get('SELECT 1 FROM suppressed WHERE source_id=?',source.id))fail('REPLY_DOCUMENT_STALE','这条回复的原始输入已撤回或更正');
 const requests=store.all('SELECT * FROM requests WHERE run_id=? LIMIT 2',run.id);
 const request=requests[0];
 if(requests.length!==1||request.id!==message.request_id||request.root_id!==run.root_id||
    !['settled','unknown'].includes(request.state))invalid();
 const saved=decode(request.profile_snapshot),profile=verifiedProfile(saved,{fixture:true});
 if(!profile||saved.fingerprint!==request.profile_hash)invalid();
 const audits=store.all("SELECT type,detail FROM audits WHERE run_id=? AND type IN('ContextAssembled','ResponseCompleted','RunCompleted','RequestClaimed')",run.id);
 const events=type=>audits.filter(a=>a.type===type).map(a=>decode(a.detail));
 const contexts=events('ContextAssembled'),responses=events('ResponseCompleted');
 const completion=responses[0];
 if(contexts.length!==1||responses.length!==1||events('RunCompleted').length!==1||events('RequestClaimed').length!==1||events('RequestClaimed')[0].requestId!==request.id||
    contexts[0].requestId!==request.id||contexts[0].profileFingerprint!==request.profile_hash||
    completion.requestId!==request.id||completion.messageId!==mid||completion.replyHash!==hash(message.body)||
    completion.sourceMessageId!==source.id||completion.sourceHash!==digest(source)||
    contexts[0].sourceMessageId!==source.id||contexts[0].sourceHash!==completion.sourceHash||
    json(decode(message.memory_refs))!==json(contexts[0].memoryRefs)||
    json(decode(message.price_refs))!==json(contexts[0].priceRefs))invalid();
 const attachment=source.attachment?decode(source.attachment):null;
 const inputAttachment=attachment&&typeof attachment.filename==='string'&&typeof attachment.text==='string'
  ?{filename:attachment.filename,text:attachment.text}:null;
 const dependencies=runDependencies(store,run.id);
 const virtual={id:'reply-check:'+mid,run_id:run.id,conversation_id:cid,body:message.body,sha256:hash(message.body)};
 const provenance={format:1,artifactId:virtual.id,artifactHash:virtual.sha256,runId:run.id,conversationId:cid,
  sourceId:source.id,sourceHash:digest(source),...dependencies};
 const adapter={get:(sql,...args)=>args[0]==='artifact_provenance:'+virtual.id?{value:json(provenance)}:store.get(sql,...args)};
 const status=artifactStatus(adapter,virtual,{ignoreSuperseded:historical});
 if(!historical&&!status.current)fail('REPLY_DOCUMENT_STALE',status.reason);
 const model={model:profile.model,endpoint:profile.endpoint,host:new URL(profile.endpoint).host};
 const proof={format:1,conversationId:cid,messageId:mid,runId:run.id,requestId:request.id,
  sourceMessageId:source.id,sourceHash:digest(source),replyHash:hash(message.body),profileFingerprint:request.profile_hash};
 const fingerprint=hash({proof,dependencies,epoch:run.epoch,segment:run.segment});
 return {messageId:mid,runId:run.id,source:{text:source.body,attachment:inputAttachment},body:message.body,
  sha256:hash(message.body),fingerprint,filename:suggestedName(message.body),model,at:message.created_at,proof,run,dependencies};
}
function savedReceipt(store,info){
 const pointer=store.get('SELECT value FROM meta WHERE key=?',pointerKey(info.messageId));
 const savedEvents=store.all("SELECT detail FROM audits WHERE run_id=? AND type='ReplyDocumentSaved' LIMIT 2",info.runId);
 if(!pointer){if(savedEvents.length)invalid();return null;}
 const link=decode(pointer.value),receiptRow=store.get('SELECT value FROM meta WHERE key=?',receiptKey(link.artifactId));
 if(!receiptRow||savedEvents.length!==1)invalid();
 const receipt=decode(receiptRow.value),event=decode(savedEvents[0].detail);
 const artifact=store.get('SELECT * FROM artifacts WHERE id=?',link.artifactId);
 if(link.format!==1||hash(receipt)!==link.receiptHash||receipt.format!==1||
    json(receipt.proof)!==json(info.proof)||receipt.artifactId!==link.artifactId||
    !artifact||artifact.run_id!==info.runId||artifact.conversation_id!==info.proof.conversationId||
    artifact.body!==info.body||artifact.sha256!==info.sha256||artifact.filename!==receipt.filename||
    event.artifactId!==artifact.id||event.messageId!==info.messageId||event.receiptHash!==link.receiptHash)invalid();
 return {receipt,artifact};
}
export function reviewReplyDocument(store,p){
 object(p,['conversationId','messageId']);
 const info=snapshot(store,p),saved=savedReceipt(store,info);
 const {proof,run,dependencies,...visible}=info;
 return {...visible,filename:saved?.artifact.filename??visible.filename,savedArtifactId:saved?.artifact.id??null};
}
// Caller owns store.command/transaction. This is a local user save, never a model action.
export function saveReplyDocument(store,p){
 object(p,['conversationId','messageId','filename','previewFingerprint']);
 const name=filename(p.filename),info=snapshot(store,p);
 if(p.previewFingerprint!==info.fingerprint)fail('REPLY_DOCUMENT_CHANGED','回复或来源已改变，请重新核对');
 const saved=savedReceipt(store,info);
 if(saved)return {artifactId:saved.artifact.id,sha256:saved.artifact.sha256,filename:saved.artifact.filename,repeated:true};
 const artifactId=id();
 store.run('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)',artifactId,p.conversationId,info.runId,name,info.body,info.sha256,time());
 recordArtifactProvenance(store,artifactId,info.run,info.dependencies);
 const receipt={format:1,artifactId,filename:name,proof:info.proof};
 const receiptHash=hash(receipt);
 store.run('INSERT INTO meta VALUES(?,?)',receiptKey(artifactId),json(receipt));
 store.run('INSERT INTO meta VALUES(?,?)',pointerKey(info.messageId),json({format:1,artifactId,receiptHash}));
 store.audit(info.runId,'ReplyDocumentSaved',{artifactId,messageId:info.messageId,receiptHash});
 store.message(p.conversationId,'system','已在本机存为文稿，没有追加模型请求。',{runId:info.runId,
  attachment:{type:'artifact',artifactId,filename:name,bytes:Buffer.byteLength(info.body)}});
 return {artifactId,sha256:info.sha256,filename:name};
}
export function replyDocumentOrigin(store,artifact){
 const row=store.get('SELECT value FROM meta WHERE key=?',receiptKey(text(artifact?.id,100)));
 if(!row)return null;
 const receipt=decode(row.value),info=snapshot(store,{conversationId:artifact.conversation_id,messageId:receipt.proof?.messageId},{historical:true});
 const saved=savedReceipt(store,info);
 if(!saved||['id','run_id','conversation_id','filename','body','sha256'].some(key=>artifact[key]!==saved.artifact[key]))invalid();
 const state=artifactStatus(store,saved.artifact);
 const sourceHidden=!!store.get('SELECT 1 FROM suppressed WHERE source_id=?',info.proof.sourceMessageId);
 if(sourceHidden){state.current=false;state.reason='原始输入已撤回或更正';}
 const {current,reason,tracked}=state;
 return {messageId:info.messageId,runId:info.runId,source:sourceHidden?null:info.source,
  ...(sourceHidden?{sourceUnavailableReason:'来源已撤回或隐藏，不在此处重复展示'}:{}),model:info.model,sha256:info.sha256,
  at:info.at,current,reason,tracked,kind:'local_reply_document',scope:'本次输入；普通回复可能同时使用有效历史和记忆'};
}
export function validateReplyDocumentMetadata(db){
 const store={get:(sql,...args)=>db.prepare(sql).get(...args),all:(sql,...args)=>db.prepare(sql).all(...args),
  conversation:cid=>db.prepare('SELECT * FROM conversations WHERE id=?').get(cid)};
 for(const row of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'reply_document:*'").iterate()){
  const artifact=store.get('SELECT * FROM artifacts WHERE id=?',row.key.slice('reply_document:'.length));
  if(!artifact)invalid();replyDocumentOrigin(store,artifact);
 }
 for(const row of db.prepare("SELECT detail FROM audits WHERE type='ReplyDocumentSaved'").iterate()){
  const event=decode(row.detail),artifact=store.get('SELECT * FROM artifacts WHERE id=?',event.artifactId);
  if(!artifact||!replyDocumentOrigin(store,artifact))invalid();
 }
 for(const row of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'reply_document_message:*'").iterate()){
  const value=decode(row.value),artifact=store.get('SELECT * FROM artifacts WHERE id=?',value.artifactId);
  if(!artifact||replyDocumentOrigin(store,artifact)?.messageId!==row.key.slice('reply_document_message:'.length))invalid();
 }
}
