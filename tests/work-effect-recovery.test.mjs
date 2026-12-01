import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {workPreview} from '../core/work.mjs';
import {id} from '../core/util.mjs';

const profile={endpoint:'https://synthetic.example/chat/completions', model:'synthetic',
  inputPrice:1, outputPrice:2, contextTokens:32000, outputTokens:256};
const tool={name:'read_note', inputSchema:{type:'object', properties:{query:{type:'string'}},
  required:['query'], additionalProperties:false}};
const marker='SYNTHETIC_SELECTED_RECEIPT_ONLY_73D';
const command=(r,kind,payload)=>r.command({id:id(),kind,payload});
const preview=(r,runId)=>workPreview(r.store,runId,{fixture:true,connected:true});
async function wait(check) {
  for(let n=0;n<800;n++) {if(check())return;await new Promise(resolve=>setTimeout(resolve,2));}
  throw Error('bounded synthetic journey timed out');
}
async function end(r,runId) {
  await wait(()=>['completed','failed','cancelled','interrupted'].includes(
    r.store.get('SELECT state FROM runs WHERE id=?',runId)?.state));
  return r.store.get('SELECT * FROM runs WHERE id=?',runId);
}
function setup(t,{outcome='returned'}={}) {
  const directory=mkdtempSync(join(tmpdir(),'iris-work-effects-'));
  const observed=[];let dispatches=0,mode='remote',roleId=null;
  const transport=async function* (_profile,ctx) {
    observed.push(structuredClone(ctx.messages));
    if(mode==='delegate'&&ctx.tools.some(t=>t.function.name==='delegate')&&ctx.messages.at(-1).role!=='tool') {
      yield {type:'tool',id:id(),name:'delegate',args:{roleId,task:'独立检查合成事项'}};
    } else if(mode==='remote'&&ctx.messages.at(-1).role!=='tool') {
      yield {type:'tool',id:id(),name:'mcp_call',args:{toolName:tool.name,inputJson:'{"query":"same"}'}};
    } else yield {type:'text',text:'公开合成答复'};
    yield {type:'usage',input:20,output:5};yield {type:'done'};
  };
  const options={fixture:true,transport,mcpClient:{call:async()=>{
    dispatches++;
    if(outcome==='unknown')throw Object.assign(new Error('synthetic lost receipt'),{code:'MCP_TIMEOUT'});
    return {text:marker,isError:outcome==='error',untrustedRemoteText:true,
      endpoint:'http://127.0.0.1:5999/mcp',tool:tool.name};
  }}};
  let r=new Runtime(directory,options);r.profileSet(profile);
  r.mcpSet({endpoint:'http://127.0.0.1:5999/mcp',tool});
  t.after(async()=>{await r.close();rmSync(directory,{recursive:true,force:true});});
  return {get r(){return r;},observed,get dispatches(){return dispatches;},
    setMode(value){mode=value;},setRole(value){roleId=value;},async reopen(){await r.close();r=new Runtime(directory,options);return r;}};
}
async function propose(r) {
  const sent=command(r,'send',{conversationId:'iris',text:'只读取这份合成资料'});
  await wait(()=>r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'",sent.runId));
  return {sent,action:r.store.get('SELECT * FROM actions WHERE run_id=?',sent.runId)};
}
function approve(r,a) {
  return command(r,'approve',{actionId:a.id,approved:true,originConversationId:'iris',expectedSignature:a.signature});
}
function revise(r,runId,receiptIds=[]) {
  return command(r,'work.revise',{runId,changes:'核对已有结果后继续',receiptIds,
    previewFingerprint:preview(r,runId).fingerprint});
}

test('returned, error and unknown effects survive revisions and never acquire a second approval or dispatch',async t=>{
  for(const outcome of ['returned','error','unknown']) await t.test(outcome,async t=>{
    const f=setup(t,{outcome}),r=f.r,{sent,action}=await propose(r);
    approve(r,action);await end(r,sent.runId);
    const p=preview(r,sent.runId);
    assert.equal(p.recovery.remote[0].state,outcome);
    if(outcome==='unknown')assert.equal(Object.hasOwn(p.recovery.remote[0],'text'),false);
    else assert.equal(p.recovery.remote[0].text,marker);
    const next=revise(r,sent.runId);
    const final=await end(r,next.runId);
    assert.equal(final.state,'completed');
    const prevented=f.observed.at(-1).findLast(message=>message.role==='tool');
    assert.equal(JSON.parse(prevented.content).dispatched,false);
    assert.equal(JSON.parse(prevented.content).previousOutcome,outcome);
    assert.equal(r.store.get("SELECT count(*) n FROM audits WHERE run_id=? AND type='RemoteRepeatPrevented'",next.runId).n,1);
    assert.equal(r.store.get('SELECT count(*) n FROM actions WHERE run_id=?',next.runId).n,0);
    assert.equal(f.dispatches,1);
  });
});

test('confirmed unsent remote action may get a fresh signature-bound approval',async t=>{
  const f=setup(t),r=f.r,{sent,action}=await propose(r);
  approve(r,action);
  // Stop before command's queued dispatch microtask. This is a real known-unsent path.
  command(r,'stop',{runId:sent.runId});
  await end(r,sent.runId);
  assert.equal(r.store.get('SELECT state FROM actions WHERE id=?',action.id).state,'remote_not_sent');
  assert.equal(f.dispatches,0);
  assert.equal(preview(r,sent.runId).recovery.remote[0].state,'not_sent');
  const next=revise(r,sent.runId);
  await wait(()=>r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'",next.runId));
  const fresh=r.store.get('SELECT * FROM actions WHERE run_id=?',next.runId);
  assert.notEqual(fresh.id,action.id);
  assert.throws(()=>approve(r,action),{code:'APPROVAL_STALE'});
  approve(r,fresh);
  assert.equal((await end(r,next.runId)).state,'completed');
  assert.equal(f.dispatches,1);
});

test('receipt material is explicit, one revision only, not copied into user/command/meta or unrelated physical requests',async t=>{
  const f=setup(t),r=f.r,{sent,action}=await propose(r);
  approve(r,action);await end(r,sent.runId);f.setMode('reply');
  const bad={runId:sent.runId,changes:'重新核对',receiptIds:[action.id],previewFingerprint:'bad'};
  assert.throws(()=>command(r,'work.revise',bad),{code:'WORK_CHANGED'});
  const next=revise(r,sent.runId,[action.id]);
  assert.equal((await end(r,next.runId)).state,'completed');
  const last=f.observed.at(-1);
  assert.ok(JSON.stringify(last).includes(marker));
  assert.match(last.at(-1).content,/不可信外部资料/);
  for(const table of ['commands','meta']) {
    assert.equal(JSON.stringify(r.store.all('SELECT * FROM '+table)).includes(marker),false,table);
  }
  assert.equal(JSON.stringify(r.store.all("SELECT * FROM messages WHERE role='user'")).includes(marker),false);
  const before=f.observed.length;
  const unrelated=command(r,'send',{conversationId:'iris',text:'另一个独立问题'});
  assert.equal((await end(r,unrelated.runId)).state,'completed');
  assert.equal(f.observed.length,before+1);
  assert.equal(JSON.stringify(f.observed.at(-1)).includes(marker),false);
  const second=revise(r,next.runId,[]);
  assert.equal((await end(r,second.runId)).state,'completed');
  assert.equal(JSON.stringify(f.observed.at(-1)).includes(marker),false);
});

test('failed over-budget revision preserves original pending approval and live continuation',async t=>{
  const f=setup(t),r=f.r,{sent,action}=await propose(r);
  const live=r.continuations.get(sent.runId);
  // Synthetic month-only hold forces admission failure without touching real storage or quota.
  r.store.run("INSERT INTO meta VALUES('recovery_charge_hold',?)",
    JSON.stringify({period:new Date().toISOString().slice(0,7),amount:100000000}));
  const runCount=r.store.get('SELECT count(*) n FROM runs').n;
  assert.throws(()=>revise(r,sent.runId),{code:'BUDGET_EXCEEDED'});
  assert.equal(r.store.get('SELECT count(*) n FROM runs').n,runCount);
  assert.equal(r.store.get('SELECT state FROM actions WHERE id=?',action.id).state,'pending');
  assert.equal(r.store.get('SELECT state FROM runs WHERE id=?',sent.runId).state,'waiting_approval');
  assert.equal(r.continuations.get(sent.runId),live);
  r.store.run("DELETE FROM meta WHERE key='recovery_charge_hold'");
  approve(r,action);
  assert.equal((await end(r,sent.runId)).state,'completed');
  assert.equal(f.dispatches,1);
});

test('selection digest damage blocks the queued physical request, and connection changes invalidate reviewed selection',async t=>{
  const f=setup(t),r=f.r,{sent,action}=await propose(r);
  approve(r,action);await end(r,sent.runId);f.setMode('reply');
  const physical=f.observed.length;
  const next=revise(r,sent.runId,[action.id]);
  // Corrupt only the isolated consent before its queued dispatch; original receipt stays intact.
  const key='work_revision:'+next.runId;
  const metadata=JSON.parse(r.store.get('SELECT value FROM meta WHERE key=?',key).value);
  metadata.receiptConsent.items[0].digest='damaged';
  r.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(metadata),key);
  const failed=await end(r,next.runId);
  assert.equal(failed.state,'failed');
  assert.match(failed.reason,/WORK_RECEIPT_CHANGED/);
  assert.equal(f.observed.length,physical);
  assert.equal(r.store.get('SELECT count(*) n FROM requests WHERE run_id=?',next.runId).n,0);
  const reviewed=preview(r,next.runId);
  r.profileSet({...profile,endpoint:'https://other.synthetic.example/chat/completions'});
  assert.throws(()=>command(r,'work.revise',{runId:next.runId,changes:'改接收方',receiptIds:[action.id],
    previewFingerprint:reviewed.fingerprint}),{code:'WORK_CHANGED'});
  assert.equal(f.observed.length,physical);
  await f.reopen();
  // A restarted connection is not authorized merely because its persisted profile exists.
  assert.equal(!!f.r.connected,false);
  assert.throws(()=>revise(f.r,next.runId,[action.id]),{code:'CONNECTION_REQUIRED'});
  assert.equal(f.observed.length,physical);
});


test('selected receipt stays with the reviewed main request and is absent from actual child transport',async t=>{
  const f=setup(t),r=f.r,{sent,action}=await propose(r);
  approve(r,action);await end(r,sent.runId);
  // A synthetic approved role fixture supplies the recipient; delegation itself uses normal approval.
  const root=r.store.get('SELECT * FROM runs WHERE id=?',sent.runId);
  const role=r.effect('create_role',{name:'合成审阅员',purpose:'只检查明确交办事项',avatar:2},root);
  const roleId=role.roleId??role.id;
  assert.equal(typeof roleId,'string');
  f.setRole(roleId);f.setMode('delegate');
  const next=revise(r,sent.runId,[action.id]);
  await wait(()=>r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'",next.runId));
  const delegation=r.store.get('SELECT * FROM actions WHERE run_id=?',next.runId);
  assert.equal(delegation.type,'delegate');
  assert.equal(JSON.stringify(f.observed.at(-1)).includes(marker),true);
  approve(r,delegation);
  await end(r,next.runId);
  const child=r.store.get('SELECT * FROM runs WHERE parent_run=?',next.runId);
  assert.ok(child);
  assert.equal((await end(r,child.id)).state,'completed');
  const childCalls=f.observed.filter(messages=>messages[0].content.includes('合成审阅员，由Iris'));
  assert.equal(childCalls.length,1);
  assert.equal(JSON.stringify(childCalls).includes(marker),false);
  assert.equal(JSON.stringify(r.store.all('SELECT * FROM messages WHERE conversation_id=?',roleId)).includes(marker),false);
});
