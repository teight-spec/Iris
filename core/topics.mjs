import {fail,hash,id,integer,object,text,time} from './util.mjs';
import {focusDraft,readDraft,saveDraft,checkedAttachment,topicFileKey} from './composition.mjs';
import {artifactStatus,inheritRunDependencies} from './work-artifacts.mjs';
import {connectionFloor} from './connection-scope.mjs';

function title(value){
  const name=text(value,64).normalize('NFC');
  if(['iris','iris 主会话','价格记录','讨论房间'].includes(name.toLowerCase()))fail('TOPIC_NAME_TAKEN','这个名字已用于内置会话，请换一个名字');
  if(/[\p{Cc}\p{Cf}]/u.test(name))fail('TOPIC_NAME','请使用一行可见的对话名称');
  return name;
}
function uniqueName(store,name,except=''){
  if(store.get("SELECT id FROM conversations WHERE kind='topic' AND name=? AND id<>? LIMIT 1",name,except))
    fail('TOPIC_NAME_TAKEN','已有同名对话，请换一个名字');
}
export function createTopic(store,p){
  object(p,['name']);const name=title(p.name),cid='topic:'+id();
  uniqueName(store,name);
  store.run("INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,'topic','',0,?)",cid,name,time());
  store.run("INSERT INTO drafts(conversation_id,body) VALUES(?,'')",cid);
  focusDraft(store,cid);
  return {conversationId:cid};
}
export function renameTopic(store,p){
  object(p,['conversationId','expectedRevision','name']);
  const owner=store.conversation(text(p.conversationId,100)),name=title(p.name);
  if(owner.kind!=='topic')fail('TOPIC_SCOPE','只能在这里更改个人对话名称');
  if(owner.revision!==integer(p.expectedRevision,1,Number.MAX_SAFE_INTEGER))
    fail('TOPIC_CHANGED','对话名称已更新，请核对后再改名');
  if(name!==owner.name){
    uniqueName(store,name,owner.id);
    store.run('UPDATE conversations SET name=?,revision=revision+1 WHERE id=?',name,owner.id);
  }
  return {conversationId:owner.id,name};
}
function selectedFile(store,source){
  if(store.conversation(text(source.conversationId,100)).kind!=='topic')fail('TOPIC_SCOPE','请选择个人对话里的文件');
  const file=store.get('SELECT * FROM artifacts WHERE conversation_id=? AND id=?',source.conversationId,text(source.artifactId,100));
  if(!file||file.sha256!==source.sha256||hash(file.body)!==file.sha256)
    fail('TOPIC_FILE_CHANGED','文件版本无法核验，请重新打开原件');
  const run=store.get('SELECT * FROM runs WHERE id=? AND conversation_id=?',file.run_id,file.conversation_id);
  const status=artifactStatus(store,file);
  if(!run||run.parent_run||!status.current||!status.tracked||run.segment<connectionFloor(store,file.conversation_id)||
    store.get('SELECT 1 FROM suppressed WHERE source_id=?',run.source_message))
    fail('TOPIC_FILE_STALE','文件来源已改变，请移除草稿附件并重新选择现行版本');
  return {attachment:checkedAttachment({filename:file.filename,text:file.body}),dependencies:status.dependencies};
}
export function stageTopicFile(store,p){
  object(p,['conversationId','artifactId','sha256','expectedRevision']);
  const {conversationId,artifactId,sha256}=p,source={conversationId,artifactId,sha256};
  const {attachment}=selectedFile(store,source),draft=readDraft(store,'iris');
  if(draft.body||draft.attachment||store.get("SELECT 1 FROM meta WHERE key='context_handoff_pending:iris'"))
    fail('DRAFT_OCCUPIED','主会话已有草稿或所选原话，请先在主会话处理');
  const result=saveDraft(store,{conversationId:'iris',expectedRevision:p.expectedRevision,body:'',attachment});
  store.run('INSERT INTO meta(key,value) VALUES(?,?)',topicFileKey,JSON.stringify(source));
  focusDraft(store,'iris');
  return {...result,conversationId:'iris'};
}
export function bindTopicFile(store,run,attachment){
  const cid=run.conversation_id;
  const row=cid==='iris'&&store.get('SELECT value FROM meta WHERE key=?',topicFileKey);
  if(!row)return null;
  const source=JSON.parse(row.value),file=selectedFile(store,source);
  if(file.attachment.filename!==attachment?.filename||file.attachment.text!==attachment?.text)
    fail('TOPIC_FILE_CHANGED','草稿与所选文件不一致，请核对');
  store.run('INSERT INTO meta VALUES(?,?)','topic_file_run:'+run.id,JSON.stringify(source));
  inheritRunDependencies(store,run.id,file.dependencies);
}
export function checkTopicFileForRun(store,run){
  if(run.conversation_id!=='iris')return;
  const row=store.get('SELECT value FROM meta WHERE key=?','topic_file_run:'+run.id);
  if(row)selectedFile(store,JSON.parse(row.value));
}
export function validateTopics(db){
  const invalid=()=>fail('RESTORE_TOPIC','备份中的个人对话或文件交接无法核验');
  if(db.prepare("SELECT 1 FROM conversations WHERE (kind='topic')<>(id GLOB 'topic:*') OR (kind='main')<>(id='iris') OR (kind='price')<>(id='prices') LIMIT 1").get())invalid();
  if(db.prepare("SELECT 1 FROM conversations WHERE kind='topic' GROUP BY name HAVING count(*)>1 LIMIT 1").get())invalid();
  for(const c of db.prepare("SELECT c.id,c.name,c.purpose,d.conversation_id FROM conversations c LEFT JOIN drafts d ON d.conversation_id=c.id WHERE c.kind='topic'").iterate()){
    if(!/^topic:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(c.id)||!c.conversation_id||title(c.name)!==c.name||c.purpose!=='')invalid();
  }
  const origin=db.prepare("SELECT a.filename,a.body,a.sha256 FROM artifacts a JOIN conversations c ON c.id=a.conversation_id AND c.kind='topic' WHERE a.conversation_id=? AND a.id=?");
  function checkCopy(raw,attachment){
    const source=JSON.parse(raw);object(source,['conversationId','artifactId','sha256']);
    const a=origin.get(source.conversationId,source.artifactId);
    if(!a||source.sha256!==a.sha256||hash(a.body)!==a.sha256||attachment?.text!==a.body||attachment?.filename!==a.filename)invalid();
  }
  const pending=db.prepare('SELECT value FROM meta WHERE key=?').get(topicFileKey);
  if(pending)checkCopy(pending.value,readDraft({get:(sql,...args)=>db.prepare(sql).get(...args)},'iris').attachment);
  const input=db.prepare("SELECT m.attachment FROM runs r JOIN messages m ON m.id=r.source_message AND m.conversation_id=r.conversation_id WHERE r.id=? AND r.conversation_id='iris' AND r.parent_run IS NULL AND m.role='user'");
  for(const row of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'topic_file_run:*'").iterate()){
    const m=input.get(row.key.slice('topic_file_run:'.length));
    if(!m?.attachment)invalid();
    checkCopy(row.value,JSON.parse(m.attachment));
  }
}
