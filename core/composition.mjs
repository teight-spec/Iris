import {fail,hash,integer,object} from './util.mjs';

const fileKey=cid=>'compose_file:'+cid;
const focusKey='compose_focus';
export const topicFileKey='topic_file_draft:iris';
function isComposer(store,cid){
  if(cid==='iris'||cid==='prices')return true;
  return typeof cid==='string'&&cid.startsWith('topic:')&&store.get('SELECT kind FROM conversations WHERE id=?',cid)?.kind==='topic';
}
function editable(store,cid){if(!isComposer(store,cid))fail('DRAFT_SCOPE','请选择可输入的对话');return cid;}

export function checkedAttachment(value){
  if(value==null)return null;
  object(value,['filename','text']);
  if(typeof value.filename!=='string'||!value.filename.trim()||value.filename.length>200||
    /[\/\\\u0000-\u001f\u007f]/u.test(value.filename)||typeof value.text!=='string'||
    !value.text.trim()||Buffer.byteLength(value.text)>128000||value.text.includes('\0'))
    fail('ATTACHMENT_FORMAT','请选择 128 KB 以内的非空文本文件');
  return {filename:value.filename,text:value.text};
}
function checkedBody(value){
  if(typeof value!=='string'||value.length>20000)fail('DRAFT_LIMIT','草稿最多 20,000 字符');
  return value;
}
function readFile(raw){
  if(!raw)return null;
  let value;try{value=JSON.parse(raw.value);}catch{fail('DRAFT_INTEGRITY','本机草稿附件无法核验');}
  object(value,['version','file','checksum']);
  const file=checkedAttachment(value.file);
  if(value?.version!==1||!file||value.checksum!==hash(file))fail('DRAFT_INTEGRITY','本机草稿附件无法核验');
  return file;
}
export function readDraft(store,cid){
  if(!isComposer(store,cid))return null;
  const row=store.get('SELECT * FROM drafts WHERE conversation_id=?',cid);
  if(!row)fail('DRAFT_INTEGRITY','本机会话草稿记录缺失');
  return {...row,attachment:readFile(store.get('SELECT value FROM meta WHERE key=?',fileKey(cid)))};
}
export function draftSummaries(store){
  const rows=store.all(`SELECT conversation_id,drafts.revision,(length(body)>0 OR EXISTS(SELECT 1 FROM meta
    WHERE key='compose_file:'||conversation_id)) AS occupied FROM drafts JOIN conversations c ON c.id=conversation_id WHERE c.kind IN('main','price','topic')`);
  return Object.fromEntries(rows.map(r=>[r.conversation_id,{revision:r.revision,occupied:!!r.occupied}]));
}
export function location(store){
  const cid=store.get('SELECT value FROM meta WHERE key=?',focusKey)?.value??'iris';
  return {conversationId:editable(store,cid)};
}
export function focusDraft(store,cid){
  editable(store,cid);
  store.run('INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',focusKey,cid);
  return {conversationId:cid};
}
function write(store,cid,body,file,fileChanged=true){
  store.run('UPDATE drafts SET body=?,revision=revision+1 WHERE conversation_id=?',body,cid);
  if(!fileChanged)return;
  if(cid==='iris')store.run('DELETE FROM meta WHERE key=?',topicFileKey);
  if(file)store.run('INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    fileKey(cid),JSON.stringify({version:1,file,checksum:hash(file)}));
  else store.run('DELETE FROM meta WHERE key=?',fileKey(cid));
}
const sameFile=(a,b)=>a?.filename===b?.filename&&a?.text===b?.text;
export function saveDraft(store,p){
  object(p,['conversationId','expectedRevision','body','attachment']);
  const cid=editable(store,p.conversationId),old=readDraft(store,cid),body=checkedBody(p.body),file=checkedAttachment(p.attachment);
  const expected=integer(p.expectedRevision,0,Number.MAX_SAFE_INTEGER);
  if(old.body===body&&sameFile(old.attachment,file))return {revision:old.revision};
  if(expected!==old.revision)fail('DRAFT_CHANGED','本机草稿已更新，当前输入已保留，请核对后再试');
  write(store,cid,body,file,!sameFile(old.attachment,file));
  return {revision:old.revision+1};
}
export function moveDraft(store,p){
  object(p,['from','to','sourceRevision','targetRevision']);
  const from=editable(store,p.from),to=editable(store,p.to);
  if(!['iris','prices'].includes(from)||!['iris','prices'].includes(to))fail('DRAFT_SCOPE','个人对话的原稿保留在本会话，可从文件预览选择交给主会话的文稿');
  if((from==='iris'||to==='iris')&&store.get('SELECT 1 FROM meta WHERE key=?',topicFileKey))fail('DRAFT_SCOPE','所选文件只准备给主会话，请先移除该附件');
  if(from===to)fail('DRAFT_SCOPE','请选择另一个会话');
  const src=readDraft(store,from),dst=readDraft(store,to);
  if(dst.body||dst.attachment)fail('DRAFT_OCCUPIED','目标会话已有草稿，两份内容都已保留');
  if(src.revision!==p.sourceRevision||dst.revision!==p.targetRevision||(!src.body&&!src.attachment))
    fail('DRAFT_CHANGED','草稿已改变，请重新核对');
  write(store,to,src.body,src.attachment);write(store,from,'',null);focusDraft(store,to);
  return {fromRevision:src.revision+1,toRevision:dst.revision+1,conversationId:to};
}
export function consumeDraft(store,cid,original,body,attachment){
  if(original && original.body===body && sameFile(original.attachment,attachment)&&(body||attachment))write(store,cid,'',null);
}
export function validateComposition(db){
  const store={get:(sql,...args)=>db.prepare(sql).get(...args)};
  for(const row of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'compose_file:*' OR key='compose_focus'").iterate()){
    if(row.key===focusKey){editable(store,row.value);continue;}
    const cid=editable(store,row.key.slice('compose_file:'.length));
    if(!db.prepare('SELECT conversation_id FROM drafts WHERE conversation_id=?').get(cid))fail('RESTORE_WORK','草稿归属无效');
    readFile(row);
  }
}
