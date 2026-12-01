import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Recovery,decryptBackup,inspectDatabase} from '../core/recovery.mjs';
import {Runtime} from '../core/runtime.mjs';

const password='synthetic backup passphrase';
function fixture(t,checkpoint=()=>{}){
 const root=mkdtempSync(join(tmpdir(),'backup-cleanup-'));
 const recovery=new Recovery(root,{checkpoint});
 const runtime=new Runtime(recovery.storePath(),{fixture:true});
 t.after(async()=>{await runtime.close();rmSync(root,{recursive:true,force:true});});
 return {root,recovery,runtime,target:join(root,'saved.irisbackup')};
}

test('normal export removes only its own temporary directory and preserves sibling snapshots',t=>{
 const f=fixture(t);
 const previous=join(f.root,'backup-staging','previous-snapshot');
 mkdirSync(previous,{recursive:true});
 writeFileSync(join(previous,'preserve.txt'),'older synthetic snapshot');
 const result=f.recovery.export(f.runtime.store,f.target,password);
 assert.equal(result.saved,true);
 assert.equal(result.cleanupPending,undefined);
 assert.deepEqual(readdirSync(join(f.root,'backup-staging')),['previous-snapshot']);
 assert.equal(readFileSync(join(previous,'preserve.txt'),'utf8'),'older synthetic snapshot');
 const bytes=decryptBackup(readFileSync(f.target),password);
 const restored=join(f.root,'verified.sqlite');
 writeFileSync(restored,bytes);
 bytes.fill(0);
 assert.doesNotThrow(()=>inspectDatabase(restored));
});

test('published encrypted backup remains successful when temporary plaintext cleanup fails',t=>{
 const f=fixture(t,phase=>{
  if(phase==='backup_staging_cleanup')throw Object.assign(new Error('synthetic cleanup unavailable'),{code:'SYNTHETIC_CLEANUP'});
 });
 const result=f.recovery.export(f.runtime.store,f.target,password);
 assert.equal(result.saved,true);
 assert.equal(result.cleanupPending,true);
 assert.equal(existsSync(f.target),true);
 assert.ok(result.cleanupPath.startsWith(join(f.root,'backup-staging')+'/'));
 assert.equal(existsSync(join(result.cleanupPath,'iris.sqlite')),true);
 assert.ok(result.cleanupMessage.includes(result.cleanupPath));
 assert.ok(result.cleanupMessage.includes('明文'));
 const bytes=decryptBackup(readFileSync(f.target),password);
 assert.ok(bytes.length>0);
 bytes.fill(0);
});

test('existing encrypted destination is never overwritten and cleanup succeeds normally',t=>{
 const f=fixture(t);
 writeFileSync(f.target,'existing synthetic backup');
 assert.throws(()=>f.recovery.export(f.runtime.store,f.target,password),{code:'TARGET_EXISTS'});
 assert.equal(readFileSync(f.target,'utf8'),'existing synthetic backup');
 assert.deepEqual(readdirSync(join(f.root,'backup-staging')),[]);
});

test('original export error retains its identity and describes residual plaintext on cleanup failure',t=>{
 const original=Object.assign(new Error('synthetic snapshot failure'),{code:'SYNTHETIC_SNAPSHOT'});
 const f=fixture(t,phase=>{
  if(phase==='snapshot_verified')throw original;
  if(phase==='backup_staging_cleanup')throw new Error('synthetic cleanup failure');
 });
 assert.throws(()=>f.recovery.export(f.runtime.store,f.target,password),error=>{
  assert.equal(error,original);
  assert.equal(error.code,'SYNTHETIC_SNAPSHOT');
  assert.equal(error.cleanupPending,true);
  assert.ok(error.message.startsWith('synthetic snapshot failure'));
  assert.ok(error.message.includes(error.cleanupPath));
  assert.equal(existsSync(join(error.cleanupPath,'iris.sqlite')),true);
  return true;
 });
 assert.equal(existsSync(f.target),false);
});

test('target-exists error stays accurate even when its temporary cleanup also fails',t=>{
 const f=fixture(t,phase=>{if(phase==='backup_staging_cleanup')throw new Error('synthetic cleanup failure');});
 writeFileSync(f.target,'keep existing bytes');
 assert.throws(()=>f.recovery.export(f.runtime.store,f.target,password),error=>error.code==='TARGET_EXISTS'&&error.cleanupPending===true&&error.message.includes('明文'));
 assert.equal(readFileSync(f.target,'utf8'),'keep existing bytes');
});
