import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {readDraft} from '../core/composition.mjs';
import {id} from '../core/util.mjs';

const profile = {
  endpoint:'https://api.deepseek.com/chat/completions', model:'deepseek-flash',
  inputPrice:0, outputPrice:0, contextTokens:32000, outputTokens:256
};
const secret = 'SYNTHETIC_PRIVATE_REPLAY_DO_NOT_PERSIST';
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const command = (r, kind, payload) => r.command({id:id(), kind, payload});
const send = (r, text, conversationId='iris') => command(r, 'send', {conversationId, text});

async function waitFor(check) {
  for (let n=0; n<800; n++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw Error('synthetic Runtime journey did not settle');
}
async function ended(r, runId) {
  await waitFor(() => terminal.has(r.store.get('SELECT state FROM runs WHERE id=?', runId)?.state));
  return r.store.get('SELECT * FROM runs WHERE id=?', runId);
}
function fixture(t, transport, selected=profile) {
  const directory=mkdtempSync(join(tmpdir(), 'iris-flash-continuity-'));
  let runtime=new Runtime(directory, {fixture:true, transport});
  runtime.profileSet(selected);
  t.after(async () => {
    await runtime.close();
    rmSync(directory, {recursive:true, force:true});
  });
  return {
    get r() { return runtime; }, directory,
    async reopen() {
      await runtime.close();
      runtime=new Runtime(directory, {fixture:true, transport});
      // Reconnect without modifying persisted profile or connection segments.
      runtime.connected=true;
      return runtime;
    }
  };
}
function complete(options, content, calls=[]) {
  assert.equal(typeof options.onProtocolAssistant, 'function', 'Runtime must claim the private callback');
  options.onProtocolAssistant({role:'assistant', content,
    reasoning_content:secret, ...(calls.length ? {tool_calls:calls.map(call => ({
      id:call.id, type:'function', function:{name:call.name, arguments:JSON.stringify(call.args)}
    }))} : {})});
}
async function* reply(_profile, ctx, options) {
  if (_profile.endpoint===profile.endpoint) complete(options, '公开结果');
  yield {type:'text', text:'公开结果'};
  yield {type:'usage', input:20, output:3};
  yield {type:'done'};
}
function assertNotPersisted(r, directory) {
  for (const table of ['messages', 'audits', 'commands', 'meta', 'requests', 'actions']) {
    assert.equal(JSON.stringify(r.store.all('SELECT * FROM '+table)).includes(secret), false, table);
  }
  assert.equal(JSON.stringify(r.snapshot('iris')).includes(secret), false);
  assert.equal(JSON.stringify(r.snapshot('prices')).includes(secret), false);
  r.store.db.exec('PRAGMA wal_checkpoint(FULL)');
  assert.equal(readFileSync(join(directory, 'iris.sqlite')).includes(Buffer.from(secret)), false);
}

test('private replay remains resident only, is conversation scoped, and restart requires explicit context recovery', async t => {
  const observed=[];
  const f=fixture(t, async function* (p, ctx, options) {
    observed.push(structuredClone(ctx.messages));
    yield* reply(p, ctx, options);
  });
  let r=f.r;
  assert.equal((await ended(r, send(r, '主会话独有事实').runId)).state, 'completed');
  assert.equal((await ended(r, send(r, '继续本会话').runId)).state, 'completed');
  assert.ok(observed[1].some(m => m.role==='assistant' && m.reasoning_content===secret));
  assert.equal((await ended(r, send(r, '价格独有问题', 'prices').runId)).state, 'completed');
  assert.equal(JSON.stringify(observed[2]).includes('主会话独有事实'), false);
  assert.equal(observed[2].some(m => Object.hasOwn(m, 'reasoning_content')), false);
  assertNotPersisted(r, f.directory);
  r=await f.reopen();
  command(r, 'draft', {conversationId:'iris', body:'重启后保留的草稿'});
  const before=readDraft(r.store, 'iris');
  const epoch=r.store.conversation('iris').epoch;
  assert.throws(() => command(r, 'draft.send', {conversationId:'iris',
    expectedRevision:before.revision, expectedEpoch:epoch}), {code:'FLASH_CONTEXT_MISSING'});
  assert.deepEqual(readDraft(r.store, 'iris'), before);
  assert.equal(observed.length, 3, 'reopen cannot silently send or replay');
  assert.throws(() => command(r, 'new_context', {conversationId:'iris', expectedEpoch:epoch-1}),
    {code:'DRAFT_CHANGED'});
  const recovery={id:id(), kind:'new_context', payload:{conversationId:'iris', expectedEpoch:epoch}};
  const recovered=r.command(recovery);
  assert.deepEqual(r.command(recovery), recovered);
  assert.equal(r.store.conversation('iris').epoch, epoch+1);
  assert.deepEqual(readDraft(r.store, 'iris'), before);
  assert.equal(observed.length, 3, 'starting fresh is not send');
  const sent=command(r, 'draft.send', {conversationId:'iris', expectedRevision:before.revision,
    expectedEpoch:epoch+1});
  assert.equal((await ended(r, sent.runId)).state, 'completed');
  assert.equal(observed[3].some(m => Object.hasOwn(m, 'reasoning_content')), false);
  assertNotPersisted(r, f.directory);
});

test('same model at another endpoint cannot receive the previous private or visible history', async t => {
  const observed=[];
  const f=fixture(t, async function* (p, ctx, options) {
    observed.push({endpoint:p.endpoint, messages:structuredClone(ctx.messages)});
    yield* reply(p, ctx, options);
  });
  const r=f.r;
  assert.equal((await ended(r, send(r, '原端点私有日程').runId)).state, 'completed');
  r.profileSet({...profile, endpoint:'https://other.synthetic.example/chat/completions'});
  assert.equal((await ended(r, send(r, '新端点问题').runId)).state, 'completed');
  assert.equal(observed[1].messages.some(m => Object.hasOwn(m, 'reasoning_content')), false);
  assert.equal(JSON.stringify(observed[1].messages).includes('原端点私有日程'), false);
  assertNotPersisted(r, f.directory);
});

test('partial tools and semantic duplicate writes cannot acquire a second approval or side effect', async t => {
  let physical=0;
  const call={type:'tool', id:'first-call', name:'create_artifact',
    args:{filename:'合成.md', body:'唯一成果'}};
  const f=fixture(t, async function* (_p, _ctx, options) {
    physical++;
    if (physical===1) {
      // An executable-looking event without complete response must never propose an action.
      yield call;
      return;
    }
    const current={...call, id:physical===2 ? 'first-complete-call' : 'retry-new-id',
      args:physical===2 ? call.args : {body:'唯一成果', filename:'合成.md'}};
    complete(options, '', [current]);
    yield current;
    yield {type:'usage', input:20, output:3};
    yield {type:'done'};
  });
  const r=f.r;
  assert.equal((await ended(r, send(r, '第一次残缺响应').runId)).state, 'failed');
  assert.equal(r.store.get('SELECT count(*) n FROM actions').n, 0);
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n, 0);
  command(r, 'new_context', {conversationId:'iris', expectedEpoch:r.store.conversation('iris').epoch});
  const sent=send(r, '保存一份成果');
  await waitFor(() => r.snapshot('iris').actions.length===1);
  const action=r.snapshot('iris').actions[0];
  const busyEpoch=r.store.conversation('iris').epoch;
  command(r, 'draft', {conversationId:'iris', body:'审批期间的新草稿'});
  const busyDraft=readDraft(r.store, 'iris');
  assert.throws(() => command(r, 'new_context', {conversationId:'iris', expectedEpoch:busyEpoch}),
    {code:'CONVERSATION_BUSY'});
  assert.equal(r.store.conversation('iris').epoch, busyEpoch);
  assert.deepEqual(readDraft(r.store, 'iris'), busyDraft);
  const approve={id:id(), kind:'approve', payload:{actionId:action.id, approved:true,
    originConversationId:'iris', expectedSignature:action.signature}};
  const result=r.command(approve);
  assert.deepEqual(r.command(approve), result);
  const final=await ended(r, sent.runId);
  assert.equal(final.state, 'failed');
  assert.match(final.reason, /DUPLICATE_TOOL_CALL/);
  assert.equal(r.store.get('SELECT count(*) n FROM actions WHERE run_id=?', sent.runId).n, 1);
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n, 1);
  assert.equal(r.snapshot('iris').actions.length, 0);
  assert.equal(physical, 3);
  assertNotPersisted(r, f.directory);
});

test('context byte limit keeps entire recent turns and never a historical orphan instruction', async t => {
  const observed=[];
  const f=fixture(t, async function* (p, ctx, options) {
    observed.push(structuredClone(ctx.messages));
    const last=ctx.messages.findLast(m => m.role==='user').content;
    const content='结果-'+last.slice(0,2)+'-'+ 'y'.repeat(700);
    complete(options, content);
    yield {type:'text', text:content};
    yield {type:'usage', input:20, output:3};
    yield {type:'done'};
  }, {...profile, contextTokens:16000});
  const r=f.r;
  for (let n=0; n<9; n++) {
    const result=await ended(r, send(r, '轮'+n+'-'+ 'x'.repeat(700)).runId);
    assert.equal(result.state, 'completed', result.reason);
  }
  const messages=observed.at(-1).slice(1);
  assert.equal(messages.at(-1).role, 'user');
  assert.ok(messages.filter(m => m.role==='user').length < 9, 'fixture must force actual pruning');
  for (let n=0; n<messages.length-1; n+=2) {
    assert.equal(messages[n].role, 'user');
    assert.equal(messages[n+1].role, 'assistant');
    assert.equal(messages[n+1].reasoning_content, secret);
    assert.ok(messages[n+1].content.startsWith('结果-'+messages[n].content.slice(0,2)));
  }
});

test('a changed original source fails closed before transport and preserves the unsent draft', async t => {
  let physical=0;
  const f=fixture(t, async function* (p, ctx, options) {
    physical++;
    yield* reply(p, ctx, options);
  });
  const r=f.r;
  const original=send(r, '核验来源原文');
  assert.equal((await ended(r, original.runId)).state, 'completed');
  // Only an isolated synthetic DB is damaged: the packet must not validate by run id alone.
  r.store.run('UPDATE messages SET body=? WHERE id=?', '被改动的来源', original.messageId);
  command(r, 'draft', {conversationId:'iris', body:'不要遗失的下一次问题'});
  const draft=readDraft(r.store, 'iris');
  const beforeRuns=r.store.get('SELECT count(*) n FROM runs').n;
  assert.throws(() => command(r, 'draft.send', {conversationId:'iris',
    expectedRevision:draft.revision, expectedEpoch:r.store.conversation('iris').epoch}),
  {code:'FLASH_CONTEXT_MISSING'});
  assert.equal(physical, 1);
  assert.equal(r.store.get('SELECT count(*) n FROM runs').n, beforeRuns, 'failed admission is transactional');
  assert.deepEqual(readDraft(r.store, 'iris'), draft);
  assertNotPersisted(r, f.directory);
});

test('legacy assistant without a verifiable run keeps the draft local until an explicit new context', async t => {
  let calls=0;
  const {r}=fixture(t, async function* (p,ctx,options) {
    calls++;
    yield* reply(p,ctx,options);
  });
  r.store.message('iris','assistant','旧版本留下的回复');
  command(r,'draft',{conversationId:'iris',body:'仍需人工发送'});
  const draft=readDraft(r.store,'iris'),epoch=r.store.conversation('iris').epoch;
  assert.equal(r.contextStatus('iris').preview.needsNewContext,true);
  assert.throws(()=>command(r,'draft.send',{conversationId:'iris',expectedRevision:draft.revision,expectedEpoch:epoch}),
    {code:'FLASH_CONTEXT_MISSING'});
  assert.equal(calls,0);
  assert.deepEqual(readDraft(r.store,'iris'),draft);
  command(r,'new_context',{conversationId:'iris',expectedEpoch:epoch});
  assert.equal(r.contextStatus('iris').preview.available,true);
  assert.equal(calls,0);
});

test('a denied write stays denied when the provider proposes it again under a new call id', async t => {
  let calls=0;
  const {r}=fixture(t, async function* (_p,ctx,options) {
    const call={type:'tool',id:'proposed-'+(++calls),name:'create_artifact',args:{filename:'核对.md',body:'合成正文'}};
    if(calls===2){
      const last=ctx.messages.at(-1);
      assert.equal(last.role,'tool');
      assert.equal(last.tool_call_id,'proposed-1');
      assert.equal(JSON.parse(last.content).denied,true);
    }
    complete(options,'',[call]);
    yield call;
    yield {type:'usage',input:20,output:3};
    yield {type:'done'};
  });
  const run=send(r,'提议保存一份文件');
  await waitFor(()=>r.snapshot('iris').actions.length===1);
  const action=r.snapshot('iris').actions[0];
  command(r,'approve',{actionId:action.id,approved:false,originConversationId:'iris',expectedSignature:action.signature});
  const final=await ended(r,run.runId);
  assert.equal(final.state,'failed');
  assert.match(final.reason,/DUPLICATE_TOOL_CALL/);
  assert.equal(calls,2);
  assert.deepEqual(r.store.all('SELECT state FROM actions WHERE run_id=?',run.runId).map(row=>row.state),['denied']);
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n,0);
  assert.equal(r.store.get("SELECT count(*) n FROM requests WHERE run_id=? AND state='settled'",run.runId).n,2);
});
