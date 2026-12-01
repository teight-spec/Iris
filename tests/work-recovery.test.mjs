import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import {Runtime} from '../core/runtime.mjs';import {inspectDatabase} from '../core/recovery.mjs';
function fixture(t){const root=mkdtempSync(join(tmpdir(),'iris-work-recovery-')),r=new Runtime(root,{fixture:true});t.after(async()=>{await r.close();rmSync(root,{recursive:true,force:true});});const source=r.store.message('iris','user','合成周末任务'),first=r.store.tx(()=>r.newRun('iris',source));r.store.run("UPDATE runs SET state='completed' WHERE id=?",first);const nextSource=r.store.message('iris','user','合成修订任务'),next=r.store.tx(()=>r.newRun('iris',nextSource));r.store.run("UPDATE runs SET state='completed' WHERE id=?",next);const value={format:1,goal:'合成周末任务',revision:2,previousRunId:first,changes:'改在室内',approvedFingerprint:'a'.repeat(64)};r.store.run('INSERT INTO meta VALUES(?,?)','work_revision:'+next,JSON.stringify(value));return {r,root,first,next,value};}
test('recovery admits valid bounded work lineage but rejects malformed/cross-conversation revision metadata',async t=>{const {r,root,next,value}=fixture(t);r.store.db.exec('PRAGMA wal_checkpoint(FULL)');assert.ok(inspectDatabase(join(root,'iris.sqlite')));r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify({...value,goal:{not:'text'}}),'work_revision:'+next);r.store.db.exec('PRAGMA wal_checkpoint(FULL)');assert.throws(()=>inspectDatabase(join(root,'iris.sqlite')),{code:'RESTORE_WORK'});r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(value),'work_revision:'+next);const source=r.store.message('prices','user','其他会话'),other=r.store.tx(()=>r.newRun('prices',source));r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify({...value,previousRunId:other}),'work_revision:'+next);r.store.db.exec('PRAGMA wal_checkpoint(FULL)');assert.throws(()=>inspectDatabase(join(root,'iris.sqlite')),{code:'RESTORE_WORK'});});
test('recovery rejects unbounded synthesis records and malformed app-owned dependency arrays',async t=>{const {r,root,next}=fixture(t);r.store.run('INSERT INTO meta VALUES(?,?)','synthesis:'+next,JSON.stringify({state:'active',calls:3,maxCalls:100}));r.store.db.exec('PRAGMA wal_checkpoint(FULL)');assert.throws(()=>inspectDatabase(join(root,'iris.sqlite')),{code:'RESTORE_WORK'});r.store.run('DELETE FROM meta WHERE key=?','synthesis:'+next);r.store.run('INSERT INTO meta VALUES(?,?)','run_inputs:'+next,JSON.stringify({sourceRefs:'not-an-array',memoryRefs:[],priceRefs:[]}));r.store.db.exec('PRAGMA wal_checkpoint(FULL)');assert.throws(()=>inspectDatabase(join(root,'iris.sqlite')),{code:'RESTORE_WORK'});});

test('older schema-3 backups without optional indexes remain admissible and are left untouched',async t=>{
 const {r,root}=fixture(t),db=r.store.db;
 for(const name of ['audits_run_type','runs_context_roots','messages_assistant_turns','requests_work_root',
   'runs_work_root','actions_work_run','artifacts_work_run','messages_work_run','audits_mcp_attempt','artifacts_conversation_filename']){
   db.exec('DROP INDEX '+name);
 }
 const file=join(root,'iris.sqlite');
 db.exec('PRAGMA wal_checkpoint(FULL)');
 assert.ok(inspectDatabase(file));
 assert.equal(r.store.get("SELECT count(*) n FROM sqlite_master WHERE name='audits_run_type'").n,0);
 db.exec('CREATE INDEX audits_run_type ON messages(body)');
 assert.throws(()=>inspectDatabase(file),{code:'RESTORE_SCHEMA'});
});

test('restore admits receipt consent linked to its own prior commission and rejects malformed or foreign selections',async t=>{
 const {r,root,first,next,value}=fixture(t);
 r.store.run('INSERT INTO meta VALUES(?,?)','work_superseded:'+first,JSON.stringify({newRunId:next,revision:2}));
 const addAction=(id,run,cid)=>r.store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',
   id,run,cid,'synthetic-tool-id','mcp_call','{}','approved',1,'b'.repeat(64),'{}','2026-01-01');
 addAction('own',first,'iris');
 const source=r.store.message('prices','user','合成独立任务'),foreign=r.newRun('prices',source);
 addAction('outside',foreign,'prices');
 const inspect=consent=>{
   r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify({...value,receiptConsent:consent}),'work_revision:'+next);
   r.store.db.exec('PRAGMA wal_checkpoint(FULL)');
   return inspectDatabase(join(root,'iris.sqlite'));
 };
 const selection={id:'own',digest:'a'.repeat(64)},receiver='c'.repeat(64);
 assert.ok(inspect({receiver,items:[selection]}));
 for(const consent of [{receiver,items:[selection,selection]},{receiver,items:[{...selection,id:'outside'}]},
   {receiver,items:[{...selection,text:'unexpected extra material'}]},{receiver:'invalid',items:[selection]}]){
   assert.throws(()=>inspect(consent),{code:'RESTORE_WORK'});
 }
});
