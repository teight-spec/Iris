import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createProbeController} from '../electron/address-check.cjs';
import {saveLedger} from '../electron/save-ledger.cjs';
import {Store} from '../core/store.mjs';
import * as ledger from '../core/ledger.mjs';
import {durableFile} from '../core/secure-io.mjs';
import {Recovery, encryptBackup} from '../core/recovery.mjs';

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'iris-desktop-operations-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  return root;
}

function ledgerRuntime(t) {
  const root = scratch(t);
  const store = new Store(join(root,'state'));
  const runtime = {store};
  return {root, runtime, close:() => store.close(), args:{
    kind:'ledger.saveMonth', payload:{}, currentRuntime:() => runtime,
    available:() => true, ops:ledger, write:durableFile
  }};
}

test('only the active address check can be cancelled and a later check starts independently', async () => {
  const controller = createProbeController();
  const first = {probeId:randomUUID(),endpoint:'http://127.0.0.1:8765/v1',allowLoopback:true};
  const next = {...first,probeId:randomUUID()};
  const interrupted = controller.start(first, (_endpoint,{signal}) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve('stopped'), {once:true});
  }));
  assert.deepEqual(controller.cancel({probeId:next.probeId}),{cancelled:false});
  await assert.rejects(controller.start(next,()=>{}),{code:'PROBE_BUSY'});
  assert.deepEqual(controller.cancel({probeId:first.probeId}),{cancelled:true});
  assert.equal(await interrupted,'stopped');
  assert.equal(await controller.start(next,(_endpoint,{signal}) => signal.aborted),false);
  assert.deepEqual(controller.cancel({probeId:first.probeId}),{cancelled:false});
  await assert.rejects(controller.start({...first,headers:{}},()=>{}),{code:'INVALID_INPUT'});
  assert.throws(()=>controller.cancel({probeId:'-'.repeat(36)}),{code:'INVALID_INPUT'});
});

test('month ledger checks scope after the save sheet, honors cancel and exclusively creates the selected file', async t => {
  const {root,args,close} = ledgerRuntime(t);
  const target = join(root,'month.md');
  try {
    assert.deepEqual(await saveLedger({...args,choose:async()=>({canceled:true})}),{cancelled:true});
    await assert.rejects(saveLedger({...args,payload:{path:target},choose:()=>assert.fail()}),{code:'INVALID_INPUT'});
    let stale = false;
    await assert.rejects(saveLedger({...args,currentRuntime:()=>stale?null:args.currentRuntime(),
      choose:async()=>{stale=true;return {filePath:target};}}),{code:'LEDGER_CHANGED'});
    assert.deepEqual(readdirSync(root),['state']);
    const saved=await saveLedger({...args,choose:async options=>{
      assert.equal(options.title,'保存本月账本');return {filePath:target};
    }});
    assert.equal(saved.saved,true);
    const first=readFileSync(target,'utf8');
    assert.match(first,/^# 本月账本/);
    await assert.rejects(saveLedger({...args,choose:async()=>({filePath:target})}),{code:'TARGET_EXISTS'});
    assert.equal(readFileSync(target,'utf8'),first);
  } finally { close(); }
});

test('task ledger generated after the picker sees a source withdrawn while the sheet was open', async t => {
  const {root,runtime,args,close}=ledgerRuntime(t);
  const store=runtime.store, rid=randomUUID(), cid='iris', target=join(root,'task.md');
  try {
    const message=store.message(cid,'user','SYNTHETIC_ORIGINAL_GOAL');
    const c=store.conversation(cid),at=new Date().toISOString();
    store.run('INSERT INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',rid,rid,cid,message,null,'completed',c.epoch,c.segment,1,0,'',at,at);
    const task={...args,kind:'ledger.save',payload:{conversationId:cid,runId:rid}};
    await assert.rejects(saveLedger({...task,payload:{conversationId:'prices',runId:rid},choose:()=>assert.fail()}),{code:'RECORD_SCOPE'});
    await saveLedger({...task,choose:async()=>{
      store.run('INSERT INTO suppressed VALUES(?,?,?)',message,'fixture withdrawal',at);
      return {filePath:target};
    }});
    const markdown=readFileSync(target,'utf8');
    assert.match(markdown,/历史任务/);
    assert.doesNotMatch(markdown,/SYNTHETIC_ORIGINAL_GOAL/);
    await assert.rejects(saveLedger({...task,choose:async()=>{
      store.run('UPDATE conversations SET epoch=epoch+1 WHERE id=?',cid);
      return {filePath:join(root,'stale.md')};
    }}),{code:'LEDGER_CHANGED'});
  } finally { close(); }
});

test('an exclusive export race preserves the competing file and removes its own plaintext staging file', t=>{
  const root=scratch(t),target=join(root,'ledger.md');
  assert.throws(()=>durableFile(target,Buffer.from('synthetic ledger'),{checkpoint:phase=>{
    if(phase==='file_synced')writeFileSync(target,'existing user-selected file',{flag:'wx'});
  }}),{code:'EEXIST'});
  assert.equal(readFileSync(target,'utf8'),'existing user-selected file');
  assert.deepEqual(readdirSync(root),['ledger.md']);
});

test('encrypted export and legacy restore preserve drafts without transferring local connection authority', t=>{
  const root=scratch(t),recovery=new Recovery(root),store=new Store(recovery.storePath());
  const marker='SYNTHETIC_LOCAL_BINDING_AUTHORITY',passphrase='isolated backup fixture passphrase';
  const legacyDatabase=join(root,'legacy.sqlite');
  const candidate=(restoreId)=>join(root,'restores',restoreId,'iris.sqlite');
  const check=(path,expectedBinding)=>{
    const db=new DatabaseSync(path,{readOnly:true});
    try {
      assert.equal(db.prepare("SELECT value FROM meta WHERE key='local_model_bindings'").get()?.value,expectedBinding);
      assert.equal(db.prepare("SELECT body FROM drafts WHERE conversation_id='iris'").get().body,'fixture draft');
    } finally { db.close(); }
  };
  try {
    store.run("INSERT INTO meta VALUES('local_model_bindings',?)",marker);
    store.run("UPDATE drafts SET body=? WHERE conversation_id='iris'",'fixture draft');
    const target=join(root,'current.irisbackup');
    recovery.export(store,target,passphrase);
    const sanitized=recovery.prepare(target,passphrase);
    check(candidate(sanitized.restoreId),undefined);
    assert.equal(readFileSync(candidate(sanitized.restoreId)).includes(marker),false);
    store.db.prepare('VACUUM INTO ?').run(legacyDatabase);
    check(legacyDatabase,marker);
    const legacy=join(root,'legacy.irisbackup');
    durableFile(legacy,encryptBackup(readFileSync(legacyDatabase),passphrase));
    const old=recovery.prepare(legacy,passphrase);
    check(candidate(old.restoreId),marker);
    assert.equal(recovery.activate(old.restoreId).activated,true);
    check(join(recovery.storePath(),'iris.sqlite'),undefined);
    assert.equal(recovery.activate(old.restoreId).repeated,true);
    assert.equal(store.get("SELECT value FROM meta WHERE key='local_model_bindings'").value,marker);
  } finally { store.close(); }
});
