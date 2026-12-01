import {execFileSync,spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join,resolve,dirname,relative,isAbsolute} from 'node:path';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,lstatSync,cpSync,rmSync,renameSync,symlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildCopyVerifier} from './build-copy-verifier.mjs';
import {generateIcon,shaFile} from './mac-icon.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),require=createRequire(import.meta.url);
const run=(exe,args,options={})=>{try{return execFileSync(exe,args,{encoding:'utf8',timeout:180000,stdio:['ignore','pipe','pipe'],...options}).trim();}catch(error){throw Error('Local build command failed: '+exe+' '+args.join(' ')+'\n'+String(error.stdout??'').slice(-6000)+'\n'+String(error.stderr??error.message).slice(-6000));}};
const hash=value=>createHash('sha256').update(value).digest('hex');
function tree(folder){
 const result={};
 function walk(path){for(const name of readdirSync(path).sort()){
  const file=join(path,name),state=lstatSync(file);
  if(state.isSymbolicLink()||!state.isDirectory()&&!state.isFile())throw Error('Unexpected link or special source file: '+file);
  if(state.isDirectory())walk(file);else result[relative(folder,file)]=shaFile(file);
 }}
 walk(folder);return result;
}
function sameTree(folder,manifest){
 const actual=tree(folder),keys=Object.keys(actual).sort(),expected=Object.keys(manifest).sort();
 if(JSON.stringify(keys)!==JSON.stringify(expected)||keys.some(key=>actual[key]!==manifest[key]))throw Error('Payload manifest differs from recorded bytes');
}

function signature(app){
 run('/usr/bin/codesign',['--verify','--strict','--deep',app]);
 const result=spawnSync('/usr/bin/codesign',['-d','--verbose=4',app],{encoding:'utf8'});
 if(result.status!==0)throw Error('Runtime signature descriptor unavailable');
 const cdHash=/^CDHash=([a-f0-9]+)$/m.exec(result.stderr)?.[1];
 if(!cdHash)throw Error('Runtime has no verifiable code directory hash');
 return {cdHash,description:result.stderr};
}
function admitRuntime(app,kind,receiptFile,expectedVersion){
 if(!isAbsolute(app)||!existsSync(app)||!lstatSync(app).isDirectory()||lstatSync(app).isSymbolicLink())throw Error('Supply an existing absolute --runtime-app path; no runtime will be downloaded');
 if(existsSync(join(app,'Contents/Resources/app.asar')))throw Error('Runtime contains an unreviewed app.asar entry');
 const signed=signature(app),plist=join(app,'Contents/Info.plist');
 const executable=run('/usr/bin/plutil',['-extract','CFBundleExecutable','raw',plist]);
 if(!/^[A-Za-z0-9 _.-]+$/.test(executable)||executable.includes('..'))throw Error('Unexpected runtime executable');
 const arch=run('/usr/bin/lipo',['-archs',join(app,'Contents/MacOS',executable)]);
 if(arch!=='arm64')throw Error('This entry currently admits arm64-only runtimes');
 const framework=join(app,'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist');
 const version=run('/usr/bin/plutil',['-extract','CFBundleVersion','raw',framework]);
 if(version!==expectedVersion)throw Error('Runtime does not match pinned Electron '+expectedVersion);
 const helpers=join(app,'Contents/Helpers'),helperDirectory=lstatSync(helpers,{throwIfNoEntry:false});
 if(helperDirectory&&!helperDirectory.isDirectory())throw Error('Unexpected runtime Helpers directory');
 const reader=join(helpers,'iris-copy-check'),readerState=lstatSync(reader,{throwIfNoEntry:false});
 let receipt=null;
 if(kind==='sdk'){
  if(!receiptFile||!isAbsolute(receiptFile))throw Error('SDK shell requires absolute --runtime-receipt');
  receipt=JSON.parse(readFileSync(receiptFile,'utf8'));
  if((receipt.cdHash??receipt.codeDirectoryHash)!==signed.cdHash||receipt.arch!=='arm64'||!(receipt.adHocVerified??receipt.adHocSignatureVerified))throw Error('SDK shell signature or architecture differs from its receipt');
  sameTree(join(app,'Contents/Resources/app'),receipt.productFiles??receipt.files??{});
  if(readerState||receipt.copyVerifierSha256){
   if(!readerState?.isFile()||shaFile(reader)!==receipt.copyVerifierSha256)throw Error('Copy verifier differs from reviewed SDK receipt');
  }
  const notices=receipt.licenses??receipt.licenseSha256;
  if(!notices||!Object.keys(notices).length)throw Error('SDK shell license manifest is missing');
  sameTree(join(app,'Contents/Resources/licenses'),notices);
 }else{
  if(readerState)throw Error('Unexpected copy verifier in stock runtime');
  if(existsSync(join(app,'Contents/Resources/app')))throw Error('Application payload present: use reviewed SDK mode and receipt');
  if(!/^Authority=Developer ID Application:/m.test(signed.description)||!/^TeamIdentifier=[A-Z0-9]+$/m.test(signed.description))throw Error('Standard Electron must retain its valid Developer ID signature; adhoc shells require reviewed SDK mode');
 }
 return {app,kind,arch,version,executable,cdHash:signed.cdHash,receiptSha256:receiptFile?shaFile(receiptFile):null,signatureDescription:signed.description};
}
export function allowedProductFile(name){
 return /^(core\/[a-z][a-z0-9-]*\.mjs|core\/schema\.sql|electron\/[a-z][a-z0-9-]*\.(cjs|json)|ui\/[a-z][a-z0-9-]*\.(tsx|ts|css)|ui\/env\.d\.ts|assets\/icon\.svg|native\/verify-copy\.c|scripts\/(build-copy-verifier\.mjs|package-mac\.mjs|mac-icon\.mjs|render-icon\.swift|verify-icon\.swift|publish-mac\.swift)|package\.json|package-lock\.json|index\.html|tsconfig\.json|vite\.config\.ts)$/.test(name);
}
export function sourceProjection(root,manifestFile){
 let files,head=null,headEntries=new Map();
 if(manifestFile){
  const manifest=JSON.parse(readFileSync(manifestFile,'utf8'));
  if(manifest.format!==1||!manifest.files||typeof manifest.files!=='object'||Array.isArray(manifest.files))throw Error('Source manifest format: {"format":1,"files":{"core/runtime.mjs":"<sha256>",...}}; obtain the complete public product paths from git ls-files at the public commit and SHA256 each exact file');
  files=Object.keys(manifest.files).filter(allowedProductFile).sort();
  for(const file of files){const path=join(root,file);if(!lstatSync(path).isFile()||lstatSync(path).isSymbolicLink()||lstatSync(dirname(path)).isSymbolicLink()||!/^[a-f0-9]{64}$/.test(manifest.files[file])||shaFile(path)!==manifest.files[file])throw Error('Public source manifest byte mismatch: '+file);}
 }else{
  try{files=run('/usr/bin/git',['-C',root,'ls-files','-z']).split('\0').filter(allowedProductFile).sort();head=run('/usr/bin/git',['-C',root,'rev-parse','HEAD']);
   for(const entry of run('/usr/bin/git',['-C',root,'ls-tree','-rz',head]).split('\0').filter(Boolean)){const match=/^[0-9]+ blob ([a-f0-9]+)\t(.+)$/.exec(entry);if(match)headEntries.set(match[2],match[1]);}
  }catch{throw Error('No Git provenance. Supply --source-manifest /public-product-manifest.json: {format:1,files:{relativeProductPath:sha256}} generated from a reviewed public git ls-files list and exact archive bytes');}
 }
 for(const required of ['core/runtime.mjs','electron/main.cjs','ui/main.tsx','assets/icon.svg','package.json','package-lock.json','index.html','tsconfig.json','vite.config.ts','scripts/mac-icon.mjs','scripts/render-icon.swift','scripts/verify-icon.swift','scripts/publish-mac.swift','native/verify-copy.c','scripts/build-copy-verifier.mjs'])if(!files.includes(required))throw Error('Product source list is incomplete: '+required+' (stage intended new product source, or supply a complete public manifest)');
 const hashes={};let matchesHead=!!head;
 for(const file of files){const path=join(root,file);if(!lstatSync(path).isFile()||lstatSync(path).isSymbolicLink()||lstatSync(dirname(path)).isSymbolicLink())throw Error('Product source must be a regular file: '+file);const bytes=readFileSync(path);hashes[file]=hash(bytes);
  const blob=createHash('sha1').update(Buffer.from('blob '+bytes.length+'\0')).update(bytes).digest('hex');if(headEntries.get(file)!==blob)matchesHead=false;
 }
 if(head&&run('/usr/bin/git',['-C',root,'status','--porcelain','--untracked-files=no']))matchesHead=false;
 if(head){const expected=[...headEntries.keys()].filter(allowedProductFile).sort();if(JSON.stringify(expected)!==JSON.stringify(files))matchesHead=false;}
 return {files,hashes,sourceHead:head,sourceCommit:matchesHead?head:null,projectionMatchesHead:matchesHead,sourceManifestSha256:manifestFile?shaFile(manifestFile):null};
}
export async function packageMac(argv=process.argv.slice(2)){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Mac packaging currently supports Apple Silicon only');
 const args={};
 for(let i=0;i<argv.length;i+=2){if(!['--output','--runtime-app','--runtime-kind','--runtime-receipt','--build','--source-manifest'].includes(argv[i])||!argv[i+1]||args[argv[i]])throw Error('Usage: npm run package:mac -- --output /new/path [--runtime-app /existing/Electron.app --runtime-kind electron|sdk --runtime-receipt /receipt.json] [--build 20261201.10]');args[argv[i]]=argv[i+1];}
 if(!args['--output']||!isAbsolute(args['--output']))throw Error('An absolute new --output directory is required');
 const output=resolve(args['--output']);
 if(existsSync(output))throw Error('Output already exists and was preserved: '+output);
 const projection=sourceProjection(root,args['--source-manifest']);
 const metadata=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
 const version=metadata.devDependencies.electron;
 const kind=args['--runtime-kind']??'electron';if(!['sdk','electron'].includes(kind))throw Error('Unknown runtime kind');
 // Resolving package metadata does not execute Electron's lazy-download index.js.
 let runtime=args['--runtime-app'];
 if(!runtime){try{runtime=join(dirname(require.resolve('electron/package.json')),'dist/Electron.app');}catch{throw Error('Pinned dependencies/runtime are not present; provide an existing verified runtime. No installation was attempted');}}
 const admitted=admitRuntime(runtime,kind,args['--runtime-receipt'],version);
 const build=args['--build']??'20261201.10';if(!/^\d{8}\.\d+$/.test(build))throw Error('Build must be a numeric YYYYMMDD.sequence');
 const dependencies={};
 for(const name of ['typescript','vite','react','react-dom','scheduler']){
  const resolver=name==='scheduler'?createRequire(require.resolve('react-dom/package.json')):require;
  const path=resolver.resolve(name+'/package.json'),data=JSON.parse(readFileSync(path,'utf8'));
  const pinned=metadata.dependencies?.[name]??metadata.devDependencies?.[name];
  if(pinned&&data.version!==pinned)throw Error('Installed '+name+' differs from pinned dependency');
  dependencies[name]={version:data.version,metadataSha256:shaFile(path),path:dirname(path)};
 }
 const staging=mkdtempSync(join(tmpdir(),'iris-mac-build-'));
 let result,error;
 try{
  const source=join(staging,'source');mkdirSync(source);
  // Only explicitly tracked/manifested product files: never enumerate private/untracked notes.
  for(const file of projection.files){const destination=join(source,file);mkdirSync(dirname(destination),{recursive:true});cpSync(join(root,file),destination);if(shaFile(destination)!==projection.hashes[file])throw Error('Source changed while projecting: '+file);}
  symlinkSync(join(root,'node_modules'),join(source,'node_modules'));
  const sourceFiles=projection.hashes;
  run(process.execPath,[join(dependencies.typescript.path,'bin/tsc'),'--noEmit'],{cwd:source});
  run(process.execPath,[join(dependencies.vite.path,'bin/vite.js'),'build'],{cwd:source});
  const icon=generateIcon(source,join(staging,'icon'));
  const app=join(staging,'Iris.app');run('/bin/cp',['-cR',admitted.app,app]);
  const resources=join(app,'Contents/Resources'),payload=join(resources,'app');
  if(existsSync(payload))renameSync(payload,join(staging,'retained-sdk-payload'));
  mkdirSync(payload);
  for(const name of ['core','electron','dist'])cpSync(join(source,name),join(payload,name),{recursive:true});
  writeFileSync(join(payload,'package.json'),JSON.stringify({name:metadata.name,productName:'Iris',version:metadata.version,type:'module',main:'electron/main.cjs'})+'\n',{flag:'wx'});
  cpSync(icon.path,join(resources,'Iris.icns'));
  const licenses=join(resources,'licenses');if(existsSync(licenses))renameSync(licenses,join(staging,'retained-sdk-licenses'));mkdirSync(licenses);
  for(const name of ['react','react-dom','scheduler']){
   let license=join(dependencies[name].path,'LICENSE');
   // Only the exact reviewed scheduler 0.28.0 / React MIT notice may avoid a dataless placeholder.
   if(name==='scheduler'&&lstatSync(license).size>0&&lstatSync(license).blocks===0){
    const resident=join(dependencies.react.path,'LICENSE');
    if(dependencies.scheduler.version!=='0.28.0'||shaFile(resident)!=='da6d3703ed11cbe42bd212c725957c98da23cbff1998c05fa4b3d976d1a58e93')throw Error('Resident scheduler notice required');
    license=resident;
   }
   cpSync(license,join(licenses,name+'-LICENSE'));
  }
  for(const [input,name]of [['LICENSE','Electron-LICENSE'],['LICENSES.chromium.html','Electron-LICENSES.chromium.html']]){
   const original=kind==='sdk'?join(staging,'retained-sdk-licenses',name):join(dirname(admitted.app),input);
   if(!existsSync(original))throw Error('Required Electron license missing: '+name);
   cpSync(original,join(licenses,name));
  }
  const plist=join(app,'Contents/Info.plist');
  for(const [key,value]of Object.entries({CFBundleName:'Iris',CFBundleDisplayName:'Iris',CFBundleIdentifier:'local.iris.compose',CFBundleIconFile:'Iris.icns',CFBundleVersion:build,CFBundleShortVersionString:'1.0.0',...JSON.parse(readFileSync(join(source,'electron/app-metadata.json'),'utf8'))}))run('/usr/bin/plutil',['-replace',key,'-string',value,plist]);
  for(const attr of ['com.apple.FinderInfo','com.apple.ResourceFork'])try{run('/usr/bin/xattr',['-dr',attr,app]);}catch{}
  const verifier=join(app,'Contents/Helpers/iris-copy-check'),builtVerifier=join(staging,'reader/iris-copy-check');
  buildCopyVerifier(join(source,'native/verify-copy.c'),builtVerifier);
  mkdirSync(dirname(verifier),{recursive:true});
  if(!lstatSync(dirname(verifier)).isDirectory())throw Error('Unexpected staged Helpers directory');
  renameSync(builtVerifier,verifier);
  const files=tree(payload),licenseSha256=tree(licenses);
  run('/usr/bin/codesign',['--force','--deep','--sign','-',app]);const signed=signature(app);sameTree(payload,files);
  result={format:1,copyVerifierSha256:shaFile(verifier),sourceCommit:projection.sourceCommit,sourceHead:projection.sourceHead,projectionMatchesHead:projection.projectionMatchesHead,sourceManifestSha256:projection.sourceManifestSha256,sourceFiles,sourceTreeSha256:hash(JSON.stringify(sourceFiles)),build,version:metadata.version,arch:'arm64',entry:'electron/main.cjs',files,licenseSha256,icon:{svgSha256:icon.svgSha256,pngSha256:icon.pngSha256,icnsSha256:icon.icnsSha256,renderer:icon.renderer},runtime:{kind:admitted.kind,arch:admitted.arch,version:admitted.version,executable:admitted.executable,cdHash:admitted.cdHash,receiptSha256:admitted.receiptSha256},dependencies:Object.fromEntries(Object.entries(dependencies).map(([name,{path,...data}])=>[name,data])),codeDirectoryHash:signed.cdHash,adHocSignatureVerified:true,developerIdSigned:false,notarized:false,distributionReady:false};
  // Build is complete before any visible output exists. A sibling directory permits atomic no-replace rename.
  const publication=mkdtempSync(join(dirname(output),'.iris-publish-'));
  try{
   run('/bin/cp',['-cR',app,join(publication,'Iris.app')]);signature(join(publication,'Iris.app'));sameTree(join(publication,'Iris.app/Contents/Resources/app'),files);
   if(shaFile(join(publication,'Iris.app/Contents/Helpers/iris-copy-check'))!==result.copyVerifierSha256)throw Error('Published copy verifier differs');
   writeFileSync(join(publication,'receipt.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
   run('/usr/bin/swift',['-module-cache-path',join(staging,'publish-module-cache'),join(source,'scripts/publish-mac.swift'),publication,output]);
  }finally{if(existsSync(publication))rmSync(publication,{recursive:true,force:true});}
 }catch(cause){error=cause;}
 try{rmSync(staging,{recursive:true,force:true});}catch(cause){if(error)error.message+='; temporary build cleanup failed: '+staging;else {result.cleanupWarning='Temporary build files remain: '+staging;writeFileSync(join(output,'receipt.json'),JSON.stringify(result,null,2)+'\n');}}
 if(error)throw error;
 console.log('Verified local adhoc application: '+join(output,'Iris.app'));return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))packageMac().catch(error=>{console.error('Packaging stopped: '+error.message);process.exitCode=1;});
