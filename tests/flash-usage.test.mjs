import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {Store} from '../core/store.mjs';
import {id} from '../core/util.mjs';
import {messageRecord} from '../core/conversation-records.mjs';
import {reportedCache} from '../core/request-usage.mjs';
import {inspectDatabase} from '../core/recovery.mjs';

const profile = {
  endpoint:'http://127.0.0.1:7000/v1/chat/completions', model:'synthetic',
  inputPrice:null, outputPrice:null, contextTokens:32000, outputTokens:256
};

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'iris-cache-usage-'));
  const runtime = new Runtime(directory, {fixture:true, transport:async function* () {
    yield {type:'text', text:'合成回复'};
    yield {type:'usage', input:20, output:3};
    yield {type:'done'};
  }});
  // Zero is only the fixture's configured rate; the test below separately marks cost unknown.
  runtime.profileSet({...profile, inputPrice:0, outputPrice:0});
  t.after(async () => {
    await runtime.close();
    rmSync(directory, {recursive:true, force:true});
  });
  const sent = runtime.command({id:id(), kind:'send', payload:{conversationId:'iris', text:'合成问题'}});
  for (let n=0; n<600; n++) {
    if (runtime.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state === 'completed') break;
    await new Promise(resolve => setTimeout(resolve, 3));
  }
  assert.equal(runtime.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state, 'completed');
  const row = runtime.store.get("SELECT * FROM messages WHERE run_id=? AND role='assistant'", sent.runId);
  const request = runtime.store.get('SELECT * FROM requests WHERE id=?', row.request_id);
  const selection = {conversationId:'iris', messageId:row.id};
  const receipt = detail => {
    runtime.store.run("DELETE FROM audits WHERE run_id=? AND type='ResponseCompleted'", request.run_id);
    runtime.store.audit(request.run_id, 'ResponseCompleted', {requestId:request.id, usageKnown:true, ...detail});
  };
  return {runtime, directory, request, selection, receipt};
}

test('cache is a request-level receipt, including a real zero hit; missing legacy metadata preserves shape', async t => {
  const {runtime:r, request:q, selection, receipt} = await fixture(t);
  receipt({});
  assert.deepEqual(messageRecord(r.store, selection).usage, {input:20, output:3});
  assert.equal(reportedCache(r.store, q), null);
  receipt({cache:{hit:0, miss:20}});
  assert.deepEqual(reportedCache(r.store, q), {hit:0, miss:20});
  assert.deepEqual(messageRecord(r.store, selection).usage, {input:20, output:3, cache:{hit:0, miss:20}});
  // Unknown monetary charge does not invalidate independently reported token counts.
  r.store.run('UPDATE requests SET cost=NULL WHERE id=?', q.id);
  assert.deepEqual(messageRecord(r.store, selection).usage.cache, {hit:0, miss:20});
  receipt({cache:{hit:12, miss:8}});
  assert.deepEqual(reportedCache(r.store, q), {hit:12, miss:8});
});

test('wrong request/run, uncertainty, corrupt counts and ambiguous receipts cannot invent cache usage', async t => {
  const {runtime:r, request:q, selection, receipt} = await fixture(t);
  for (const cache of [null, {}, {hit:-1, miss:21}, {hit:0.5, miss:19.5},
    {hit:'2', miss:18}, {hit:2, miss:17}, {hit:Number.MAX_SAFE_INTEGER, miss:1}]) {
    receipt({cache});
    assert.equal(reportedCache(r.store, q), null, JSON.stringify(cache));
    assert.deepEqual(messageRecord(r.store, selection).usage, {input:20, output:3});
  }
  receipt({usageKnown:false, cache:{hit:2, miss:18}});
  assert.equal(reportedCache(r.store, q), null);
  receipt({requestId:'different-request', cache:{hit:2, miss:18}});
  assert.equal(reportedCache(r.store, q), null);
  receipt({cache:{hit:2, miss:18}});
  assert.equal(reportedCache(r.store, {...q, run_id:'different-run'}), null);
  assert.equal(reportedCache(r.store, {...q, state:'unknown'}), null);
  r.store.audit(q.run_id, 'ResponseCompleted', {requestId:q.id, usageKnown:true, cache:{hit:2, miss:18}});
  assert.equal(reportedCache(r.store, q), null);
  r.store.run("UPDATE requests SET state='unknown' WHERE id=?", q.id);
  assert.equal(messageRecord(r.store, selection).usage, null);
});

test('protocol requires original verified profile; receipt survives restart and old-layout database inspection', async t => {
  const {runtime:r, directory, request:q, selection, receipt} = await fixture(t);
  const contextEvent = r.store.get("SELECT rowid,detail FROM audits WHERE run_id=? AND type='ContextAssembled'", q.run_id);
  const original = JSON.parse(contextEvent.detail);
  const setContext = changes => r.store.run('UPDATE audits SET detail=? WHERE rowid=?',
    JSON.stringify({...original, ...changes}), contextEvent.rowid);
  assert.equal(Object.hasOwn(messageRecord(r.store, selection).model, 'protocol'), false);
  setContext({protocol:'deepseek-flash', profileFingerprint:'wrong'});
  assert.equal(Object.hasOwn(messageRecord(r.store, selection).model, 'protocol'), false);
  setContext({protocol:'deepseek-flash', profileFingerprint:q.profile_hash});
  assert.equal(messageRecord(r.store, selection).model.protocol, 'deepseek-flash');
  const savedProfile = q.profile_snapshot;
  r.store.run("UPDATE requests SET profile_snapshot='{}' WHERE id=?", q.id);
  assert.equal(messageRecord(r.store, selection).model, null);
  r.store.run('UPDATE requests SET profile_snapshot=? WHERE id=?', savedProfile, q.id);
  receipt({cache:{hit:5, miss:15}});
  await r.close();
  assert.ok(inspectDatabase(join(directory, 'iris.sqlite')));
  const reopened = new Store(directory);
  try {
    assert.deepEqual(messageRecord(reopened, selection).usage.cache, {hit:5, miss:15});
    reopened.run("DELETE FROM audits WHERE type='ResponseCompleted'");
    assert.deepEqual(messageRecord(reopened, selection).usage, {input:20, output:3});
    assert.ok(inspectDatabase(join(directory, 'iris.sqlite')));
  } finally { reopened.close(); }
});
