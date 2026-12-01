import {basename} from 'node:path';
import {object,text,hash,fail} from './util.mjs';
import {durableFile} from './secure-io.mjs';

export function reviewPoster(runtime,rooms,source) {
  object(source,['kind','id','conversationId']);
  const id=text(source.id,100);
  if(source.kind==='artifact'){
    const owner=text(source.conversationId,100),file=runtime.artifact(id,owner);
    if(!file.current||!file.tracked)fail('POSTER_STALE','请从当前可核验的成果重新打开图片节选');
    return {title:file.filename,excerpt:file.body.slice(0,1800),kind:'artifact',
      fingerprint:hash(['artifact',owner,id,file.filename,file.sha256])};
  }
  if(source.kind!=='room'||source.conversationId!==undefined)fail('POSTER_SCOPE','图片来源不可用');
  const room=rooms.get(id);
  const entries=room.transcript.filter(t=>t.complete===true && typeof t.body==='string' && t.body.trim());
  if(!entries.length)fail('ROOM_EMPTY','还没有已完成的发言');
  const turns=entries.map(t=>({author:t.actor,body:t.body.slice(0,360)}));
  return {title:room.name,turns,kind:'room',
    fingerprint:hash(['room',id,room.name,entries.map(t=>[t.id,t.actor,t.body])])};
}

function pngBytes(data,decode) {
  if(typeof data!=='string'||data.length>614400||!data.length||data.length%4||
     !/^[A-Za-z0-9+/]+={0,2}$/.test(data))fail('POSTER_FORMAT','图片数据不可用');
  const bytes=Buffer.from(data,'base64');
  if(bytes.length<33||bytes.toString('base64')!==data||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
    bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')fail('POSTER_FORMAT','需要 PNG 图片');
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20);
  if(w<320||w>960||h<120||h>2600)fail('POSTER_SIZE','图片尺寸超出节选范围');
  const image=decode(bytes),size=image.getSize();
  if(image.isEmpty()||size.width!==w||size.height!==h)fail('POSTER_FORMAT','图片无法解码');
  const clean=image.toPNG();
  if(!clean.length||clean.length>600000)fail('POSTER_SIZE','图片超出保存上限');
  return clean;
}

export async function savePoster(runtime,rooms,payload,{choose,active,decode,write=durableFile}){
  object(payload,['source','fingerprint','base64']);
  const current=()=>{
    if(!active())fail('STATE_CHANGED','应用状态已变化，请重新核对');
    const review=reviewPoster(runtime,rooms,payload.source);
    if(review.fingerprint!==payload.fingerprint)fail('POSTER_STALE','图片来源已变化，请重新打开节选');
    return review;
  };
  const review=current(),bytes=pngBytes(payload.base64,decode);
  const name=basename(review.title).replace(/\.(md|txt)$/i,'').replace(/[^\p{L}\p{N} _-]/gu,'-').slice(0,60).trim()||'Iris';
  const selected=await choose({title:'保存图片节选',defaultPath:name+'-节选.png',filters:[{name:'PNG',extensions:['png']}]});
  if(selected.canceled)return {cancelled:true};
  current();
  if(typeof selected.filePath!=='string'||!selected.filePath.toLowerCase().endsWith('.png'))fail('POSTER_FORMAT','请保存为 PNG 文件');
  write(selected.filePath,bytes);
  return {saved:true,filename:basename(selected.filePath),bytes:bytes.length};
}
