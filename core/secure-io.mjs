import {openSync,closeSync,fsyncSync,writeFileSync,lstatSync,existsSync,mkdirSync,renameSync,realpathSync,linkSync,unlinkSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';import {fail} from './util.mjs';
export function regular(path){if(!existsSync(path)||lstatSync(path).isSymbolicLink()||!lstatSync(path).isFile())fail('UNSAFE_PATH','文件路径需要核验');}
export function directory(path){const absolute=resolve(path);let cursor=absolute;for(;;){if(existsSync(cursor)&&!(process.platform==='darwin'&&((cursor==='/var'&&realpathSync(cursor)==='/private/var')||(cursor==='/tmp'&&realpathSync(cursor)==='/private/tmp')))&&(!lstatSync(cursor).isDirectory()||lstatSync(cursor).isSymbolicLink()))fail('UNSAFE_PATH','目录路径需要核验');const parent=dirname(cursor);if(parent===cursor)break;cursor=parent;}mkdirSync(absolute,{recursive:true,mode:0o700});return absolute;}
export function syncDirectory(path){const fd=openSync(path,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
export function durableFile(path,bytes,{replace=false,checkpoint=()=>{}}={}) {
  const parent=directory(dirname(path));
  if(existsSync(path)){
    regular(path);
    if(!replace)fail('TARGET_EXISTS','目标已存在，未覆盖');
  }
  const temp=join(parent,'.pending-'+randomUUID());
  const fd=openSync(temp,'wx',0o600);
  let pending=true;
  try{
    try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
    checkpoint('file_synced');
    if(replace)renameSync(temp,path);
    else {
      // A target that appears while the sheet or write is in flight wins.
      linkSync(temp,path);
      unlinkSync(temp);
    }
    pending=false;
    syncDirectory(parent);
    checkpoint('published');
    return path;
  }finally{
    if(pending) {
      try{unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw error;}
    }
  }
}
