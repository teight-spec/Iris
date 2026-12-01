import {constants,copyFileSync,existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {generateIcon,shaFile} from './mac-icon.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
function run(){
  const args=process.argv.slice(2);
  if(args.length===2&&args[0]==='--output')return generateIcon(root,resolve(args[1]));
  if(args.length)throw Error('Usage: node scripts/build-icon.mjs [--output /new/icon-directory]');
  const temp=mkdtempSync(join(tmpdir(),'iris-icon-'));
  try{
    const output=join(temp,'generated');
    generateIcon(root,output);
    const names=['icon1024.png','Iris.icns'];
    for(const name of names){
      const target=join(root,'assets',name);
      if(existsSync(target)&&shaFile(target)!==shaFile(join(output,name)))
        throw Error('Existing icon preserved. Choose a fresh --output directory.');
    }
    for(const name of names){
      const target=join(root,'assets',name);
      if(!existsSync(target))copyFileSync(join(output,name),target,constants.COPYFILE_EXCL);
    }
    return {path:join(root,'assets','Iris.icns')};
  }finally{rmSync(temp,{recursive:true,force:true});}
}
try{console.log(JSON.stringify(run()));}catch(error){console.error(error.message);process.exitCode=1;}
