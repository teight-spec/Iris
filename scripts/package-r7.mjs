import {execFileSync,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {join,resolve,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,existsSync,mkdirSync,cpSync,readFileSync,writeFileSync,readdirSync,renameSync,rmdirSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';

const require=createRequire(import.meta.url);
const root=fileURLToPath(new URL('../',import.meta.url));
const deliver=join(root,'deliverables');
const receipt=join(deliver,'package-receipt-R7.json');
if (process.platform!=='darwin'||process.arch!=='arm64') throw Error('This package is for Apple Silicon.');
if(existsSync(receipt)){
  const previous=JSON.parse(readFileSync(receipt,'utf8'));
  if(previous.path && existsSync(previous.path))throw Error('Existing reviewed application preserved');
}
const resume=process.argv[2];
if(resume && !/^\.r7-build-[A-Za-z0-9]{6}$/.test(resume))throw Error('Expected an existing R7 staging directory name');
const workspace=mkdtempSync(join(tmpdir(),'iris-r7-local-package-'));
const staging=workspace;
console.log('Private R7 staging: '+workspace);
const bundle=join(staging,'Iris.app');
const electronDir=join(require.resolve('electron'),'..','dist');
const run=(exe,args)=>execFileSync(exe,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
// Sign in a private native directory. Synced Documents attaches Finder metadata to nested bundles.
if(resume){
  const previous=join(deliver,resume),candidate=join(previous,'Iris.app');
  const info=join(candidate,'Contents/Info.plist');
  if(!lstatSync(previous).isDirectory() || lstatSync(previous).uid!==process.getuid() ||
      !lstatSync(candidate).isDirectory() || readdirSync(previous).join(',')!=='Iris.app' ||
      run('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw',info])!=='local.iris.thread' ||
      run('/usr/bin/plutil',['-extract','CFBundleVersion','raw',info])!=='20261129.1')throw Error('Staged candidate identity mismatch');
  renameSync(candidate,bundle);rmdirSync(previous);
} else run('/bin/cp',['-cR',join(electronDir,'Electron.app'),bundle]);
const resources=join(bundle,'Contents','Resources'),target=join(resources,'app');
mkdirSync(target,{recursive:true});
const files={};
function copyVerified(src,dest) {
  if (lstatSync(src).isSymbolicLink()) throw Error('Unexpected symbolic link in app source');
  if (lstatSync(src).isDirectory()){
    mkdirSync(dest,{recursive:true});
    for (const f of readdirSync(src)) copyVerified(join(src,f),join(dest,f));
  } else {
    cpSync(src,dest);
    const sha=digest(src);
    if (digest(dest)!==sha) throw Error('Packaged byte mismatch');
    files[relative(target,dest)]=sha;
  }
}
for(const name of ['core','electron','dist']) copyVerified(join(root,name),join(target,name));
const metadata=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
writeFileSync(join(target,'package.json'),JSON.stringify({name:metadata.name,productName:'Iris',version:metadata.version,
  type:'module',main:'electron/main.cjs'})+'\n');
files['package.json']=digest(join(target,'package.json'));
cpSync(join(root,'assets','Iris.icns'),join(resources,'Iris.icns'));
const licenses=join(resources,'licenses');mkdirSync(licenses,{recursive:true});
for(const name of ['react','react-dom','scheduler']){
  const metadataPath=(name==='scheduler'?createRequire(require.resolve('react-dom')):require).resolve(name+'/package.json');
  let license=join(metadataPath,'..','LICENSE');
  if(name==='scheduler' && lstatSync(license).size>0 && lstatSync(license).blocks===0){
    // The local 0.28.0 pnpm store and React notice were independently compared byte for byte.
    // A dataless iCloud placeholder must not make a local package depend on hydration.
    const sameNotice=join(require.resolve('react/package.json'),'..','LICENSE');
    if(JSON.parse(readFileSync(metadataPath,'utf8')).version!=='0.28.0' || digest(sameNotice)!=='da6d3703ed11cbe42bd212c725957c98da23cbff1998c05fa4b3d976d1a58e93')throw Error('A resident matching scheduler notice is required');
    license=sameNotice;
  }
  cpSync(license,join(licenses,name+'-LICENSE'));
  if(digest(license)!==digest(join(licenses,name+'-LICENSE')))throw Error('Packaged notice mismatch');
}
for (const name of ['LICENSE','LICENSES.chromium.html']) if(existsSync(join(electronDir,name)))cpSync(join(electronDir,name),join(licenses,'Electron-'+name));
const plist=join(bundle,'Contents','Info.plist');
const identifier='local.iris.thread',build='20261129.1';
for(const [key,value] of Object.entries({CFBundleIconFile:'Iris.icns',CFBundleName:'Iris',CFBundleDisplayName:'Iris',
  CFBundleIdentifier:identifier,CFBundleShortVersionString:'1.0.0',CFBundleVersion:build,
  ...JSON.parse(readFileSync(join(root,'electron/app-metadata.json'),'utf8'))})){
  run('/usr/bin/plutil',['-replace',key,'-string',value,plist]);
}
for (const attr of ['com.apple.FinderInfo','com.apple.ResourceFork']) {
  try { run('/usr/bin/xattr',['-dr',attr,bundle]); } catch {}
}
run('/usr/bin/codesign',['--force','--deep','--sign','-',bundle]);
run('/usr/bin/codesign',['--verify','--strict','--deep',bundle]);
const app=bundle;
const packagedList=readdirSync(target,{recursive:true}).filter(p=>!lstatSync(join(target,p)).isDirectory()).sort();
if(JSON.stringify(packagedList)!==JSON.stringify(Object.keys(files).sort()))throw Error('Unexpected packaged application contents');
for(const [name,sha] of Object.entries(files))if(digest(join(target,name))!==sha)throw Error('Packaged file mismatch');
const signature=spawnSync('/usr/bin/codesign',['-d','--verbose=4',app],{encoding:'utf8'});
const codeDirectoryHash=/^CDHash=([a-f0-9]+)$/m.exec(signature.stderr)?.[1];
if(signature.status!==0||!codeDirectoryHash)throw Error('Local signature identity unavailable');
const result={identifier,build,version:metadata.version,codeDirectoryHash,adHocSignatureVerified:true,developerIdSigned:false,
  notarized:false,arch:process.arch,path:app,storage:'private local temporary directory',files,sourceTreeSha256:createHash('sha256').update(JSON.stringify(files)).digest('hex'),
  licenseSha256:Object.fromEntries(readdirSync(licenses).map(name=>[name,digest(join(licenses,name))]))};
writeFileSync(receipt,JSON.stringify(result,null,2)+'\n');
console.log('Verified standalone local application: '+app);
