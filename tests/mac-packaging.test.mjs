import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,cpSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {assertLocalSvg} from '../scripts/mac-icon.mjs';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {packageMac,sourceProjection} from '../scripts/package-mac.mjs';

test('icon admits tracked self-contained SVG and local gradients only',()=>{
 assert.doesNotThrow(()=>assertLocalSvg(readFileSync(new URL('../assets/icon.svg',import.meta.url),'utf8')));
 assert.doesNotThrow(()=>assertLocalSvg('<svg><path fill="url(#local)"/></svg>'));
 for(const svg of ['<svg><image href="external.png"/></svg>','<svg><script/></svg>','<svg><path fill="url(https://example.invalid/pattern)"/></svg>','<!DOCTYPE svg><svg/>'])assert.throws(()=>assertLocalSvg(svg));
});

test('packaging refuses missing output and preserves existing output before runtime discovery',{skip:process.platform!=='darwin'||process.arch!=='arm64'},async t=>{
 const directory=mkdtempSync(join(tmpdir(),'iris-package-preflight-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const marker=join(directory,'preserve.txt');writeFileSync(marker,'existing reviewed files');
 await assert.rejects(()=>packageMac([]),/absolute new --output/);
 await assert.rejects(()=>packageMac(['--output',directory]),/already exists/);
 assert.equal(readFileSync(marker,'utf8'),'existing reviewed files');
});

test('packaging fails closed on absent runtime without importing its installer',{skip:process.platform!=='darwin'||process.arch!=='arm64'},async t=>{
 const parent=mkdtempSync(join(tmpdir(),'iris-package-missing-'));
 t.after(()=>rmSync(parent,{recursive:true,force:true}));
 await assert.rejects(()=>packageMac(['--output',join(parent,'new-output'),'--runtime-app',join(parent,'not-installed.app')]),/no runtime will be downloaded/);
});


test('only tracked product sources enter projection; local notes stay out and dirty bytes never claim HEAD',t=>{
 const base=mkdtempSync(join(tmpdir(),'iris-source-projection-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const copy=join(base,'source');mkdirSync(copy);
 const product=['core/runtime.mjs','electron/main.cjs','ui/main.tsx','assets/icon.svg',
   'package.json','package-lock.json','index.html','tsconfig.json','vite.config.ts',
   'scripts/package-mac.mjs','scripts/mac-icon.mjs','scripts/render-icon.swift',
   'scripts/verify-icon.swift','scripts/publish-mac.swift','native/verify-copy.c','scripts/build-copy-verifier.mjs'];
 const git=(...args)=>execFileSync('/usr/bin/git',['-C',copy,'-c','core.hooksPath=/dev/null',
   '-c','commit.gpgsign=false','-c','user.name=Iris Fixture','-c','user.email=fixture@invalid',...args],
   {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','--quiet');
 for(const name of product){
   mkdirSync(join(copy,name,'..'),{recursive:true});
   writeFileSync(join(copy,name),'synthetic content for '+name);
 }
 git('add','--',...product);git('commit','-qm','Synthetic release fixture');
 const expected=git('rev-parse','HEAD');
 writeFileSync(join(copy,'core','private-untracked.mjs'),'SYNTHETIC PRIVATE NOTE');
 assert.equal(sourceProjection(copy).sourceCommit,expected);
 writeFileSync(join(copy,'core/runtime.mjs'),'deliberately changed synthetic runtime');
 const projection=sourceProjection(copy);
 assert.equal(projection.sourceCommit,null);assert.equal(projection.projectionMatchesHead,false);
 assert.ok(!projection.files.includes('core/private-untracked.mjs'));
 assert.ok(!Object.hasOwn(projection.hashes,'core/private-untracked.mjs'));
 const manifest=join(base,'public-source-manifest.json');
 writeFileSync(manifest,JSON.stringify({format:1,files:projection.hashes}));
 const archiveRoot=join(base,'archive');mkdirSync(archiveRoot);
 for(const name of projection.files){mkdirSync(join(archiveRoot,name,'..'),{recursive:true});cpSync(join(copy,name),join(archiveRoot,name));}
 const archive=sourceProjection(archiveRoot,manifest);
 assert.equal(archive.sourceCommit,null);assert.deepEqual(archive.hashes,projection.hashes);
 writeFileSync(join(archiveRoot,'core/runtime.mjs'),'changed synthetic archived source');
 assert.throws(()=>sourceProjection(archiveRoot,manifest),/byte mismatch/);
});


test('native atomic publication never replaces a racing destination',{skip:process.platform!=='darwin'||process.env.IRIS_NATIVE_PACKAGING_TEST!=='1'},t=>{
 const base=mkdtempSync(join(tmpdir(),'iris-atomic-publication-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const source=join(base,'ready'),existing=join(base,'existing');mkdirSync(source);mkdirSync(existing);
 writeFileSync(join(source,'new.txt'),'new artifact');writeFileSync(join(existing,'keep.txt'),'existing artifact');
 const helper=fileURLToPath(new URL('../scripts/publish-mac.swift',import.meta.url));
 const invoke=target=>spawnSync('/usr/bin/swift',['-module-cache-path',join(base,'module-cache'),helper,source,target],{encoding:'utf8'});
 const denied=invoke(existing);assert.equal(denied.status,1);assert.ok(existsSync(join(source,'new.txt')));assert.equal(readFileSync(join(existing,'keep.txt'),'utf8'),'existing artifact');
 const target=join(base,'published'),published=invoke(target);assert.equal(published.status,0,published.stderr);assert.equal(existsSync(source),false);assert.equal(readFileSync(join(target,'new.txt'),'utf8'),'new artifact');
});
