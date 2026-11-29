import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../core/store.mjs';
import {decisionNoticesFor, taskRecord} from '../core/conversation-records.mjs';

const interrupted = (requests, actions = []) => decisionNoticesFor({
  state:'interrupted', requests:requests.map(state => ({state})), actions:actions.map(state => ({state}))
});
const keys = notes => notes.map(note => note.key);

test('settled and unsent requests retain their individual dispositions after interruption', () => {
  assert.deepEqual(keys(interrupted(['settled'])), ['settled']);
  assert.deepEqual(keys(interrupted(['reserved','settled','not_sent'])), ['settled','notSent']);
  assert.deepEqual(keys(interrupted(['not_sent'])), ['notSent']);
  assert.deepEqual(keys(interrupted([])), ['interrupted']);
  assert.deepEqual(keys(decisionNoticesFor({state:'interrupted',actions:[{type:'mcp_call',state:'approved'}]})), ['remoteReceived']);
});

test('a missing usage report and an uncertain remote tool result are distinct', () => {
  const notes = interrupted(['claimed','unknown','settled'], ['remote_unknown','remote_not_sent','revoked']);
  assert.deepEqual(keys(notes), ['remoteUnknown','usageUnknown','approvedNotSent','revoked','settled']);
  assert.match(notes[0].text, /工具回执/);
  assert.match(interrupted(['unknown'])[0].text, /用量待核实/);
  assert.deepEqual(keys(interrupted(['settled'], ['remote_not_sent'])), ['approvedNotSent','settled']);
});

test('a correction and outstanding remote effects are both visible', () => {
  const evidence = {reason:'来源已更正或撤回，旧工作停止', actions:[{state:'revoked'}, {state:'remote_unknown'}]};
  assert.deepEqual(keys(decisionNoticesFor({state:'cancelled', ...evidence})), ['correction','remoteUnknown','revoked']);
  assert.deepEqual(decisionNoticesFor({state:'running', ...evidence}), []);
});

test('the conversation, its history and its task record agree on the scoped ledger', t => {
  const dir = mkdtempSync(join(tmpdir(),'iris-ledger-test-'));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir,{recursive:true,force:true}); });
  const at = new Date().toISOString();
  store.run("INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES('helper','合成角色','role','合成任务',2,?)",at);
  function addRun(id,cid,parent = null) {
    const source = store.message(cid,'user','合成任务 '+id);
    store.run(`INSERT INTO runs(id,root_id,conversation_id,source_message,parent_run,state,epoch,segment,created_at,updated_at)
      VALUES(?,?,?,?,?,'interrupted',0,0,?,?)`,id,parent ?? id,cid,source,parent,at,at);
    return source;
  }
  function addRequest(runId,rootId,state) {
    store.run(`INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,upper_cost,
      input_tokens,output_tokens,cost,profile_hash,created_at) VALUES(?,?,?,'2026-01',?,5,2,10,5,2,1,'fixture',?)`,
      'q-'+runId,runId,rootId,state,at);
  }
  const source = addRun('parent','iris');
  addRun('child','helper','parent');
  addRun('unrelated','prices');
  addRequest('parent','parent','settled');
  addRequest('child','parent','unknown');
  addRequest('unrelated','unrelated','not_sent');
  const record = (cid,id) => keys(taskRecord(store,{conversationId:cid,runId:id}).decisionNotes);
  assert.deepEqual(record('iris','parent'), ['usageUnknown','settled']);
  assert.deepEqual(record('helper','child'), ['usageUnknown']);
  assert.deepEqual(record('prices','unrelated'), ['notSent']);
  assert.throws(() => record('helper','parent'), {code:'RECORD_SCOPE'});
  const recent = store.snapshot('iris');
  assert.deepEqual(keys(recent.runs[0].decisionNotes), record('iris','parent'));
  for(let n=0;n<86;n++) store.message('iris','system','合成历史 '+n);
  const older = store.history('iris',store.snapshot('iris').messages[0].sequence);
  assert.deepEqual(keys(older.items.find(m=>m.id===source).outcome.decisionNotes), record('iris','parent'));
});
