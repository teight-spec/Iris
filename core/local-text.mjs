import {constants,openSync,closeSync,fstatSync,readSync} from 'node:fs';
import {basename} from 'node:path';
import {checkedAttachment} from './composition.mjs';
import {fail} from './util.mjs';

const limit=128000;
export function readSelectedText(path){
  let fd;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const info=fstatSync(fd);
    if(!info.isFile()||info.size>limit)fail('ATTACHMENT_LIMIT','请选择 128 KB 以内的普通文本文件');
    const bytes=Buffer.alloc(limit+1);
    let count=0;
    while(count<bytes.length){
      const n=readSync(fd,bytes,count,bytes.length-count,null);
      if(n===0)break;
      count+=n;
    }
    if(count>limit)fail('ATTACHMENT_LIMIT','文件超过 128 KB');
    let text;
    try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count));}
    catch{fail('ATTACHMENT_FORMAT','文件不是 UTF-8 文本');}
    return checkedAttachment({filename:basename(path),text});
  }catch(e){
    if(e.code?.startsWith('ATTACHMENT_'))throw e;
    fail('ATTACHMENT_READ','无法读取所选文件，请重新选择本机普通文本文件');
  }finally{if(fd!==undefined)closeSync(fd);}
}
