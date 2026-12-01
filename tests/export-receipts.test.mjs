import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Recovery} from '../core/recovery.mjs';
import {Runtime} from '../core/runtime.mjs';
import {handleArtifactCopy} from '../core/artifact-copies.mjs';
import {exportHistory, exportReview, validateExportReceipts} from '../core/export-receipts.mjs';
import {hash,id,time} from '../core/util.mjs';

const original='合成日程：周四上午';
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'iris-copy-test-'));
  const data=join(root,'data');
  let runtime=new Runtime(data,{fixture:true});
  const mid=runtime.store.message('iris','user','整理合成日程'),rid=id(),aid=id(),now=time();
  runtime.store.run("INSERT INTO runs(id,root_id,conversation_id,source_message,state,epoch,segment,created_at,updated_at) VALUES(?,?,'iris',?,'completed',0,0,?,?)",rid,rid,mid,now,now);
  runtime.store.run("INSERT INTO artifacts VALUES(?,'iris',?,'日程.md',?,?,?)",aid,rid,original,hash(original),now);
  const ref=()=>({conversationId:'iris',artifactId:aid,reviewKey:exportReview(runtime.artifact(aid,'iris'))});
  const request=(kind,payload,options={})=>handleArtifactCopy(kind,payload,{
    currentRuntime:()=>runtime,available:()=>true,
    saveDialog:()=>assert.fail('unexpected save picker'),openDialog:()=>assert.fail('unexpected open picker'),
    verify:()=>assert.fail('unexpected read'),...options});
  const history=before=>exportHistory(runtime.store,runtime.artifact(aid,'iris'),before);
  t.after(async()=>{await runtime.close();rmSync(root,{recursive:true,force:true});});
  return {root,data,aid,ref,request,history,get runtime(){return runtime;},
    reopen(){runtime=new Runtime(data,{fixture:true});}};
}
const selected=filePath=>({canceled:false,filePath});

test('only a completed external write produces a successful local receipt; the same operation never writes again',async t=>{
  const f=fixture(t),target=join(f.root,'留在本机.md');
  const op={...f.ref(),operationId:id()};
  assert.deepEqual(f.history().items,[]);
  await f.request('artifact.save',op,{saveDialog:()=>({canceled:true})});
  assert.deepEqual(f.history().items,[]);
  const saved=await f.request('artifact.save',op,{saveDialog:()=>selected(target)});
  assert.ok(saved.saved);assert.equal(saved.filename,'留在本机.md');assert.equal(readFileSync(target,'utf8'),original);
  const replay=await f.request('artifact.save',op);assert.ok(replay.repeated);
  const entry=f.history().items[0];assert.equal(entry.state,'saved');assert.equal(entry.at,saved.at);
  assert.deepEqual(Object.keys(entry).sort(),['at','filename','state']);
  assert.ok(!JSON.stringify(f.runtime.store.all("SELECT value FROM meta WHERE key GLOB 'export-receipt:*'")).includes(f.root));
  assert.ok(!JSON.stringify(f.runtime.snapshot('iris')).includes(saved.filename));
  await assert.rejects(()=>f.request('artifact.save',{...op,operationId:id()},{saveDialog:()=>selected(target)}),{code:'TARGET_EXISTS'});
  assert.equal(f.history().items.length,1);assert.equal(readFileSync(target,'utf8'),original);
});

test('review binds original, owner, current source and active store across the native sheet',async t=>{
  const f=fixture(t),ref=f.ref(),target=join(f.root,'no-write.md');
  await assert.rejects(()=>f.request('artifact.save',{...ref,operationId:id(),path:target}),{code:'INVALID_INPUT'});
  await assert.rejects(()=>f.request('artifact.verifyCopy',{...ref,conversationId:'prices'}),{code:'ARTIFACT_CHANGED'});
  await assert.rejects(()=>f.request('artifact.save',{...ref,operationId:id()},{saveDialog:()=>{
    f.runtime.store.run("UPDATE artifacts SET filename='新名称.md' WHERE id=?",f.aid);return selected(target);
  }}),{code:'EXPORT_CHANGED'});
  let active=true;
  await assert.rejects(()=>f.request('artifact.verifyCopy',f.ref(),{available:()=>active,openDialog:()=>{
    active=false;return {canceled:false,filePaths:[target]};
  }}),{code:'EXPORT_CHANGED'});
  assert.equal(existsSync(target),false);assert.equal(f.history().items.length,0);
});

test('overlapping selection, cancelled verification and explicit content checks do not change export history',async t=>{
  const f=fixture(t),ref=f.ref(),file=join(f.root,'所选.md');
  let release;
  const first=f.request('artifact.save',{...ref,operationId:id()},{saveDialog:()=>new Promise(done=>{release=done;})});
  await assert.rejects(()=>f.request('artifact.verifyCopy',ref),{code:'COPY_BUSY'});
  release({canceled:true});await first;
  await assert.rejects(()=>f.request('artifact.verifyCopy',ref,{canVerify:false}),{code:'COPY_READER_UNAVAILABLE'});
  await assert.rejects(()=>f.request('artifact.verifyCopy',ref,{openDialog:()=>{throw Error(file);}}), e=>e.code==='COPY_PICKER'&&!e.message.includes(f.root));
  const cancel=await f.request('artifact.verifyCopy',ref,{openDialog:()=>({canceled:true})});
  assert.deepEqual(cancel,{cancelled:true});
  const result=await f.request('artifact.verifyCopy',ref,{openDialog:()=>({canceled:false,filePaths:[file]}),
    verify:(path,bytes,sha)=>{assert.equal(path,file);assert.equal(bytes,Buffer.byteLength(original));assert.equal(sha,hash(original));return 'different';}});
  assert.equal(result.state,'different');assert.equal(result.filename,'所选.md');assert.equal(f.history().items.length,0);
});

test('history pages stay inside the artifact, and restore rejects location-bearing or misattributed receipts',async t=>{
  const f=fixture(t);
  for(let i=0;i<7;i++)await f.request('artifact.save',{...f.ref(),operationId:id()},{saveDialog:()=>selected(join(f.root,'副本'+i+'.md'))});
  const first=f.history();assert.equal(first.items.length,5);assert.equal(first.items[0].filename,'副本6.md');
  const second=f.history(first.next);assert.deepEqual(second.items.map(v=>v.filename),['副本1.md','副本0.md']);assert.equal(second.next,null);
  validateExportReceipts(f.runtime.store.db);
  const key='synthetic receipt recovery phrase', backup=join(f.root,'portable.irisbackup');
  const recovery=new Recovery(join(f.root,'recovery'));recovery.export(f.runtime.store,backup,key);
  const candidate=recovery.prepare(backup,key);recovery.activate(candidate.restoreId,{chargeHold:0});
  const restored=new Runtime(recovery.storePath(),{fixture:true});
  try {assert.deepEqual(exportHistory(restored.store,restored.artifact(f.aid)),first);} finally {await restored.close();}
  await f.runtime.close();f.reopen();assert.deepEqual(f.history(),first);
  const row=f.runtime.store.get("SELECT key,value FROM meta WHERE key GLOB 'export-receipt:*' LIMIT 1"),value=JSON.parse(row.value);
  for(const delta of [{filename:join(f.root,'location.md')},{artifactId:'another'},{sha256:'0'.repeat(64)}]){
    f.runtime.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify({...value,...delta}),row.key);
    assert.throws(()=>validateExportReceipts(f.runtime.store.db),{code:'EXPORT_HISTORY'});
  }
  assert.equal(f.runtime.artifact(f.aid).body,original);
});

test('an actual process exit after publication leaves an unconfirmed attempt and recovery does not redo the write',async t=>{
  const f=fixture(t),p={...f.ref(),operationId:id()},target=join(f.root,'已写.md');
  await f.runtime.close();
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
   import {Runtime} from './core/runtime.mjs';import {handleArtifactCopy} from './core/artifact-copies.mjs';
   import {durableFile} from './core/secure-io.mjs';
   const [dir,ref,path]=process.argv.slice(1),r=new Runtime(dir,{fixture:true});
   await handleArtifactCopy('artifact.save',JSON.parse(ref),{currentRuntime:()=>r,available:()=>true,
    saveDialog:()=>({canceled:false,filePath:path}),write:(dest,data)=>{durableFile(dest,data);process.exit(41);}});
  `,f.data,JSON.stringify(p),target],{encoding:'utf8',timeout:8000});
  assert.equal(child.status,41,child.stderr);f.reopen();
  assert.equal(readFileSync(target,'utf8'),original);assert.equal(f.history().items[0].state,'unconfirmed');
  await assert.rejects(()=>f.request('artifact.save',p),{code:'EXPORT_UNCONFIRMED'});
  assert.equal(f.history().items.length,1);
});
