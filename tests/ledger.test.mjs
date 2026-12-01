import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../core/store.mjs';
import {buildRunLedger,buildPeriodLedger} from '../core/ledger.mjs';
import {id,time,json,hash} from '../core/util.mjs';

function seed(){
  const directory=mkdtempSync(join(tmpdir(),'iris-ledger-'));
  const store=new Store(directory);
  const source=store.message('iris','user','整理这次出差的费用\n第二行不该出现在标题里');
  const runId=id();
  const now=time();
  store.run('INSERT INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',runId,runId,'iris',source,null,'completed',0,0,2,1,'',now,now);
  const request=(state,extra={})=>{
    const requestId=id();
    store.run('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',requestId,runId,runId,'2026-12',state,
      extra.input_bound??1000,extra.output_bound??200,extra.upper_cost??500,
      extra.input_tokens??null,extra.output_tokens??null,extra.cost??null,
      'profile-hash',now,json({endpoint:'https://api.example.com/v1/chat/completions',model:extra.model??'gpt-example'}));
    return requestId;
  };
  request('settled',{input_tokens:1200,output_tokens:300,cost:500});
  request('unknown',{upper_cost:400,model:'gpt-example'});
  request('reserved',{upper_cost:300,model:'gpt-small'});
  request('not_sent',{upper_cost:900});
  store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),runId,'iris','call-1','create_artifact',json({filename:'出差费用.md'}),'remote_unknown',0,'sig',null,now);
  store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),runId,'iris','call-2','remember',json({body:'偏好高铁'}),'approved',0,'sig2',json({ok:true}),now);
  store.run('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)',id(),'iris',runId,'出差费用.md','# 出差费用\n\n- 高铁 553 元\n','a'.repeat(64),now);
  return {store,directory,runId};
}

test('ledger states what is settled, what is bounded and what cannot be confirmed',()=>{
  const {store,directory,runId}=seed();
  try{
    const ledger=buildRunLedger(store,{conversationId:'iris',runId,now:new Date('2026-12-01T04:05:00Z'),appVersion:'1.0.0-test'});
    assert.match(ledger.filename,/^Iris账本-20261201-\d{4}-[0-9a-f]{8}\.md$/);
    assert.deepEqual(ledger.counts,{requests:4,settled:1,unknown:2,measuredCost:500,upperCost:700,
      inputTokens:1200,outputTokens:300,actions:2,artifacts:1});

    const markdown=ledger.markdown;
    assert.match(markdown,/^# 任务账本 · 整理这次出差的费用$/m,'the first line of the task is the title');
    assert.equal(markdown.includes('第二行不该出现在标题里'),false,'the ledger title stays one line');
    assert.match(markdown,/共 4 次模型请求：1 次已结算，2 次无法核实。/);
    assert.match(markdown,/已确认费用 ¥0\.0005（输入 1200 \/ 输出 300 token）；未确认部分按上限 ¥0\.0007/);
    assert.match(markdown,/`?已结算`?/);
    assert.match(markdown,/确认未发送/,'a request that never left must stay distinguishable from an unknown one');
    assert.match(markdown,/结果未知/);
    assert.match(markdown,/## 无法确认的部分[\s\S]*第 2 次模型请求[\s\S]*未收到完整回执/);
    assert.match(markdown,/第 3 次模型请求[\s\S]*已预留额度/);
    assert.equal(markdown.includes('第 4 次模型请求'),false,'a confirmed unsent request is not an uncertainty');
    assert.match(markdown,/操作「保存附件」[\s\S]*远端可能已经执行/);
    assert.match(markdown,/出差费用\.md/);
    assert.match(markdown,/aaaaaaaa…/);
    assert.match(markdown,/不是账单/);
  }finally{
    store.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('ledger refuses a run that belongs to another conversation',()=>{
  const {store,directory,runId}=seed();
  try{
    assert.throws(()=>buildRunLedger(store,{conversationId:'prices',runId}),{code:'RECORD_SCOPE'});
  }finally{
    store.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('monthly ledger reuses the usage accounting and names every pending request',()=>{
  const {store,directory,runId}=seed();
  try{
    // A request from another month must not leak into this month's totals.
    store.run('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id(),runId,runId,'2026-11','settled',
      1000,200,600,10,10,600,'profile-hash',time(),json({model:'gpt-example'}));
    const ledger=buildPeriodLedger(store,{now:new Date('2026-12-15T00:00:00Z'),appVersion:'1.0.0-test'});
    assert.equal(ledger.filename,'Iris月账-202612.md');
    assert.deepEqual(ledger.counts,{period:'2026-12',requests:4,unknown:2,unresolved:1,committed:1200,measured:500});
    assert.match(ledger.markdown,/^# 本月账本 · 2026-12$/m);
    assert.match(ledger.markdown,/仍有 2 项待核实（其中 1 项结果完全未知），按上限 ¥0\.0007/);
    assert.match(ledger.markdown,/\| 结果未知 \| ≤ ¥0\.0004 \|/);
    assert.match(ledger.markdown,/\| 已预留 · 未确认是否发送 \| ≤ ¥0\.0003 \|/);
    assert.equal(ledger.markdown.includes('确认未发送'),false,'a confirmed unsent request is not pending');
    assert.match(ledger.markdown,/\| iris \| 1 \| 2 \| ¥0\.0005 \| ¥0\.0007 \|/);
    assert.equal(ledger.markdown.includes('2026-11'),false,'other months stay out of the export');
  }finally{
    store.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('ledger records the memories a task read and wrote, and flags later corrections',()=>{
  const {store,directory,runId}=seed();
  try{
    const source=store.get('SELECT source_message FROM runs WHERE id=? LIMIT 1',runId).source_message;
    // The runtime stamps the source message with its run; the seed helper inserts
    // it first, so mirror that here.
    store.run('UPDATE messages SET run_id=? WHERE id=?',runId,source);
    const memoryId=id();
    store.run('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',memoryId,'iris','偏好高铁而不是飞机',source,hash(store.get('SELECT body FROM messages WHERE id=?',source).body),'任务',1,'active',time());
    store.message('iris','assistant','已记下：偏好高铁。',{runId,memoryRefs:[{id:memoryId,revision:1}]});
    // A later correction bumps the revision; the ledger must keep the version the
    // task actually used and say that it changed afterwards.
    store.run('UPDATE memories SET body=?,revision=2 WHERE id=?','偏好高铁，其次是夜班飞机',memoryId);

    const ledger=buildRunLedger(store,{conversationId:'iris',runId,now:new Date('2026-12-01T04:05:00Z'),appVersion:'1.0.0-test'});
    assert.match(ledger.markdown,/## 记忆/);
    assert.match(ledger.markdown,/正文不随账本导出/);
    assert.ok(ledger.markdown.includes(memoryId));
    assert.match(ledger.markdown,/第 1 版 \| 之后被更正，现为第 2 版/);
    assert.equal(ledger.markdown.includes('偏好高铁，其次是夜班飞机'),false);
    assert.equal(ledger.markdown.includes('偏好高铁而不是飞机'),false);
    store.run("UPDATE memories SET state='deleted' WHERE id=?",memoryId);
    const withdrawn=buildRunLedger(store,{conversationId:'iris',runId});
    assert.match(withdrawn.markdown,/已撤回或失效/);
    assert.equal(withdrawn.markdown.includes('偏好高铁'),false);
  }finally{
    store.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
