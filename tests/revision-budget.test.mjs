import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../core/store.mjs';
import {Runtime} from '../core/runtime.mjs';
import {revisionBudgetUsage,revisionMcpAttempts} from '../core/revision-budget.mjs';
import {id,time} from '../core/util.mjs';

function setup(t) {
 const directory=mkdtempSync(join(tmpdir(),'iris-revision-budget-'));
 let store=new Store(directory);
 t.after(()=>{
  store.close();
  rmSync(directory,{recursive:true,force:true});
 });
 return {
  get store(){return store;},
  reopen(){store.close();store=new Store(directory);return store;},
 };
}

function rootRun(store,{conversationId='iris',parent=null,root=null}={}) {
 const runId=id();
 const sourceId=store.message(conversationId,'user','合成预算任务');
 const conversation=store.conversation(conversationId);
 store.run(`INSERT INTO runs(id,root_id,conversation_id,source_message,parent_run,state,
  epoch,segment,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
  runId,root??runId,conversationId,sourceId,parent,'completed',
  conversation.epoch,conversation.segment,time(),time());
 return store.get('SELECT * FROM runs WHERE id=?',runId);
}

function roleConversation(store) {
 const conversationId=id();
 store.run('INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,?,?,?,?)',
  conversationId,'合成角色','role','独立任务的合成角色',1,time());
 return conversationId;
}

function revise(store,previous,revision) {
 const current=rootRun(store,{conversationId:previous.conversation_id});
 store.run('INSERT INTO meta VALUES(?,?)','work_revision:'+current.id,JSON.stringify({
  format:1,previousRunId:previous.id,revision,goal:'合成预算任务',changes:'合成修订',
 }));
 store.run('INSERT INTO meta VALUES(?,?)','work_superseded:'+previous.id,JSON.stringify({
  newRunId:current.id,revision,reason:'用户已确认新的任务版本',at:time(),
 }));
 return current;
}

function request(store,run,{state='settled',upper=200,cost=120,input=100,output=10,
 inputBound=100,outputBound=50}={}) {
 store.run(`INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,
  upper_cost,input_tokens,output_tokens,cost,profile_hash,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,id(),run.id,run.root_id,time().slice(0,7),state,
  inputBound,outputBound,upper,state==='settled'?input:null,state==='settled'?output:null,
  state==='settled'?cost:null,'synthetic-profile',time());
}

const profile={inputPrice:1,outputPrice:2,outputTokens:256};

test('five model states aggregate across revisions and children without counting unsent consumption',t=>{
 const fixture=setup(t);
 const store=fixture.store;
 const original=rootRun(store);
 const roleId=roleConversation(store);
 const child=rootRun(store,{conversationId:roleId,parent:original.id,root:original.id});
 const second=revise(store,original,2);
 const third=revise(store,second,3);
 const independent=rootRun(store);
 request(store,original);
 request(store,child,{state:'reserved',upper:200,inputBound:100,outputBound:50});
 request(store,child,{state:'claimed',upper:300,inputBound:150,outputBound:50});
 request(store,second,{state:'unknown',upper:400,inputBound:200,outputBound:50});
 request(store,second,{state:'not_sent',upper:9999999});
 request(store,third,{cost:50,input:15,output:5});
 request(store,independent,{cost:9999999,input:999999,output:999999});
 const independentChild=rootRun(store,{conversationId:roleId,parent:independent.id,root:independent.id});
 request(store,independentChild,{cost:9999999,input:999999,output:999999});

 const usage=revisionBudgetUsage(store,third.id);

 assert.deepEqual({...usage},{calls:6,committed:1070,held:900,tokens:730,unknown:1});
 assert.equal(store.get('SELECT root_id FROM runs WHERE id=?',third.id).root_id,third.id);
 assert.equal(store.get('SELECT root_id FROM runs WHERE id=?',child.id).root_id,original.id);

 const reopened=fixture.reopen();
 const recovered=revisionBudgetUsage(reopened,third.id);
 assert.equal(recovered.calls,6);
 assert.equal(recovered.committed,870);
 assert.equal(recovered.held,700);
 assert.equal(recovered.tokens,580);
 assert.equal(recovered.unknown,2);
});

test('unknown cost across a prior revision blocks the actual model admission entry',t=>{
 const {store}=setup(t);
 const original=rootRun(store);
 request(store,original,{state:'unknown',upper:19999999});
 const current=revise(store,original,2);
 const independent=rootRun(store);
 const runtime={store};

 assert.throws(()=>Runtime.prototype.checkRequestBudget.call(runtime,current,profile,100),
  {code:'BUDGET_EXCEEDED'});
 assert.doesNotThrow(()=>Runtime.prototype.checkRequestBudget.call(runtime,independent,profile,100));
});

test('historical unknown tokens and unsent attempt counts cannot reset through a revision',t=>{
 const {store}=setup(t);
 const original=rootRun(store);
 request(store,original,{state:'unknown',upper:1,inputBound:63600,outputBound:300});
 const revised=revise(store,original,2);
 assert.throws(()=>Runtime.prototype.checkRequestBudget.call({store},revised,profile,100),
  {code:'TURN_LIMIT'});

 const counted=rootRun(store);
 for(let attempt=0;attempt<24;attempt++)request(store,counted,{state:'not_sent'});
 const countedRevision=revise(store,counted,2);
 assert.equal(revisionBudgetUsage(store,countedRevision.id).committed,0);
 assert.throws(()=>Runtime.prototype.checkRequestBudget.call({store},countedRevision,profile,100),
  {code:'TURN_LIMIT'});
});

test('MCP physical claims aggregate over revision roots, persist on restart and isolate other tasks',async t=>{
 const fixture=setup(t);
 const store=fixture.store;
 const original=rootRun(store);
 const roleId=roleConversation(store);
 const child=rootRun(store,{conversationId:roleId,parent:original.id,root:original.id});
 const second=revise(store,original,2);
 const third=revise(store,second,3);
 const independent=rootRun(store);
 for(const run of [original,child,second,third])
  store.audit(run.id,'MCPAttemptClaimed',{actionId:id(),rootId:run.root_id});
 for(let attempt=0;attempt<7;attempt++)
  store.audit(independent.id,'MCPAttemptClaimed',{actionId:id(),rootId:independent.id});

 assert.equal(revisionMcpAttempts(store,third.id),4);
 assert.equal(revisionMcpAttempts(store,independent.id),7);
 const reopened=fixture.reopen();
 assert.equal(revisionMcpAttempts(reopened,third.id),4);
 let physicalCalls=0;
 const runtime={store:reopened,mcp:{fingerprint:'synthetic'},
  mcpClient:{call(){physicalCalls++;}},controllers:new Map()};
 await assert.rejects(()=>Runtime.prototype.executeRemote.call(runtime,third,
  {remote:{actionId:'not-needed',args:{configFingerprint:'synthetic'}}}),{code:'MCP_TURN_LIMIT'});
 assert.equal(physicalCalls,0);
});

test('untrusted missing or broken revision links fail closed rather than reset the budget',t=>{
 const {store}=setup(t);
 assert.throws(()=>revisionBudgetUsage(store,'missing-root'));
 const original=rootRun(store);
 const current=revise(store,original,2);
 store.run('DELETE FROM meta WHERE key=?','work_superseded:'+original.id);
 assert.throws(()=>revisionBudgetUsage(store,current.id));
 assert.throws(()=>revisionMcpAttempts(store,current.id));
});


test('larger ledgers stay in SQL aggregation rather than materializing request rows',t=>{
 const {store}=setup(t);
 const original=rootRun(store);
 request(store,original);
 const current=revise(store,original,2);
 const independent=rootRun(store);
 store.tx(()=>{
  for(let index=0;index<10000;index++)request(store,independent);
 });
 let requestAggregations=0;
 const get=store.get.bind(store);
 store.get=(sql,...args)=>{
  if(sql.includes('FROM requests')){
   requestAggregations++;
   assert.ok(sql.includes('SUM('));
  }
  return get(sql,...args);
 };
 const all=store.all.bind(store);
 store.all=(sql,...args)=>{
  assert.ok(!sql.includes('FROM requests'),'request rows must not be materialized');
  return all(sql,...args);
 };

 const usage=revisionBudgetUsage(store,current.id);

 assert.equal(usage.calls,1);
 assert.equal(usage.committed,120);
 assert.equal(requestAggregations,1);
});
