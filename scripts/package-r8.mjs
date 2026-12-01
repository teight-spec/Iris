import {existsSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageMac} from './package-mac.mjs';

// Older native QA clients read the bundle path from this receipt.
async function run(){
  const args=process.argv.slice(2);
  if(args.includes('--output'))return packageMac(args);
  const root=fileURLToPath(new URL('../',import.meta.url));
  const deliver=join(root,'deliverables'),receipt=join(deliver,'package-receipt-R8.json');
  if(existsSync(receipt))throw Error('Existing R8 package receipt preserved. Use package:mac with a new --output directory.');
  const stage=mkdtempSync(join(tmpdir(),'iris-r8-local-package-')),output=join(stage,'release');
  const result=await packageMac(['--output',output,...args]);
  mkdirSync(deliver,{recursive:true});
  writeFileSync(receipt,JSON.stringify({...result,identifier:'local.iris.compose',path:join(output,'Iris.app')},null,2)+'\n',{flag:'wx'});
}
run().catch(error=>{console.error('Packaging stopped: '+error.message);process.exitCode=1;});
