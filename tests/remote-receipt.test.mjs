import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../core/store.mjs';
import {profileInput} from '../core/provider.mjs';
import {mcpConfig} from '../core/mcp.mjs';
import {operationKey,remoteIdentity,remoteReceipt} from '../core/remote-receipt.mjs';
import {id,hash,time} from '../core/util.mjs';

const originalText='SYNTHETIC_REMOTE_RECEIPT_PRIVATE';
const inputProfile={endpoint:'https://model.example/chat/completions',model:'synthetic',
 inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:256};
const inputConfig={endpoint:'https://tools.example/mcp',tool:{name:'lookup',
 inputSchema:{type:'object',properties:{item:{type:'string'},count:{type:'number'}},required:['item']}}};

function fixture(t,{legacy=false,fixtureMode=false,isError=false}={}) {
 const directory=mkdtempSync(join(tmpdir(),'iris-remote-receipt-'));
 const store=new Store(directory);
 t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
 const options={fixture:fixtureMode};
 const profile=profileInput(fixtureMode?{...inputProfile,endpoint:'http://127.0.0.1:42001/chat/completions'}:inputProfile,options);
 const config=mcpConfig(fixtureMode?{...inputConfig,endpoint:'http://127.0.0.1:42002/mcp'}:inputConfig,options);
 store.run('INSERT INTO meta VALUES(?,?)','profile',JSON.stringify(profile));
 store.run('INSERT INTO meta VALUES(?,?)','mcp_config',JSON.stringify(config));
 const sourceId=store.message('iris','user','合成任务');
 const runId=id();
 store.run(`INSERT INTO runs(id,root_id,conversation_id,source_message,state,epoch,segment,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?)`,runId,runId,'iris',sourceId,'interrupted',0,0,time(),time());
 const requestId=id();
 store.run(`INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,upper_cost,
  input_tokens,output_tokens,cost,profile_hash,created_at,profile_snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  requestId,runId,runId,time().slice(0,7),'settled',200,100,400,100,20,140,profile.fingerprint,time(),JSON.stringify(profile));
 const assistantId=store.message('iris','assistant','合成工具提议',{runId,status:'complete',requestId});
 store.audit(runId,'ContextAssembled',{requestId,profileFingerprint:profile.fingerprint});
 store.audit(runId,'RequestClaimed',{requestId});
 store.audit(runId,'ResponseCompleted',{requestId,usageKnown:true});
 const actionId=id();
 const args={toolName:'lookup',inputJson:'{ "count": 2, "item": "synthetic" }',
  endpoint:config.endpoint,configFingerprint:config.fingerprint,input:{item:'synthetic',count:2}};
 const result={untrustedRemoteText:true,endpoint:config.endpoint,tool:'lookup',isError,text:originalText};
 store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',actionId,runId,'iris','call-synthetic',
  'mcp_call',JSON.stringify(args),'approved',0,hash({type:'mcp_call',args}),JSON.stringify(result),time());
 store.audit(runId,'ActionProposed',{actionId,type:'mcp_call',...(legacy?{}:{requestId})});
 store.audit(runId,'MCPAttemptClaimed',{actionId,rootId:runId,endpoint:config.endpoint,tool:'lookup'});
 const messageId=store.message('iris','system','合成远程返回',{runId,attachment:{type:'mcp_result',
  endpoint:config.endpoint,tool:'lookup',text:originalText,isError,untrusted:true,...(legacy?{}:{actionId})}});
 store.audit(runId,'MCPReturned',{actionId,...(legacy?{}:{messageId,resultHash:hash(result)})});
 return {store,profile,config,options,args,result,runId,sourceId,requestId,assistantId,messageId,actionId,
  action:()=>store.get('SELECT * FROM actions WHERE id=?',actionId)};
}

function noText(receipt) {
 assert.ok(!Object.hasOwn(receipt,'text'),'unverified or unauthorized original text must remain absent');
 assert.ok(!JSON.stringify(receipt).includes(originalText),'private original must not enter status output');
}

function updateArgs(value,change) {
 const args={...value.args,...change};
 value.store.run('UPDATE actions SET args=?,signature=? WHERE id=?',
  JSON.stringify(args),hash({type:'mcp_call',args}),value.actionId);
}

test('operation identity is stable across flat input key order and validates its signed proposal',t=>{
 const value=fixture(t);
 assert.equal(operationKey(value.config.endpoint,'lookup',{count:2,item:'synthetic'}),
  operationKey(value.config.endpoint,'lookup',{item:'synthetic',count:2}));
 assert.equal(remoteIdentity(value.action()).operationKey,operationKey(value.config.endpoint,'lookup',value.args.input));
 for(const input of [null,[],{nested:{}},{bad:null},{bad:Infinity},{bad:'x'.repeat(2001)}])
  assert.throws(()=>operationKey(value.config.endpoint,'lookup',input));
 value.store.run('UPDATE actions SET signature=? WHERE id=?','invalid',value.actionId);
 assert.equal(remoteIdentity(value.action()),null);
});

test('new bound receipt and unambiguous legacy receipt disclose only independently verified original text',t=>{
 for(const legacy of [false,true]){
  const value=fixture(t,{legacy});
  const receipt=remoteReceipt(value.store,value.action(),value.profile);
  assert.equal(receipt.state,'returned');
  assert.equal(hash(receipt.text),hash(originalText));
  assert.deepEqual(Object.keys(receipt),['id','tool','host','state','text']);
  const parsed={...value.action(),args:JSON.parse(value.action().args),result:JSON.parse(value.action().result)};
  assert.equal(hash(remoteReceipt(value.store,parsed,value.profile).text),hash(originalText));
 }
 const error=fixture(t,{isError:true});
 assert.equal(remoteReceipt(error.store,error.action(),error.profile).state,'error');
});

test('null profile, different receiver and changed persisted profile cannot disclose text',t=>{
 const value=fixture(t);
 noText(remoteReceipt(value.store,value.action(),null));
 const different=profileInput({...inputProfile,endpoint:'https://other.example/chat/completions'});
 noText(remoteReceipt(value.store,value.action(),different));
 value.store.run('UPDATE meta SET value=? WHERE key=?',JSON.stringify(different),'profile');
 noText(remoteReceipt(value.store,value.action(),value.profile));
});

test('only explicit fixture options admit synthetic loopback profiles and MCP endpoints',t=>{
 const value=fixture(t,{fixtureMode:true});
 assert.equal(remoteIdentity(value.action()),null);
 noText(remoteReceipt(value.store,value.action(),value.profile));
 assert.ok(remoteIdentity(value.action(),value.options));
 const receipt=remoteReceipt(value.store,value.action(),value.profile,value.options);
 assert.equal(receipt.state,'returned');
 assert.equal(hash(receipt.text),hash(originalText));
});

test('inputJson versus input mismatch, nested data and changed tool config invalidate disclosure',t=>{
 for(const change of [
  {inputJson:'{"item":"different","count":2}'},
  {input:{item:'synthetic',count:{nested:true}}},
  {configFingerprint:'0'.repeat(64)},
 ]){
  const value=fixture(t);
  updateArgs(value,change);
  noText(remoteReceipt(value.store,value.action(),value.profile));
 }
 const value=fixture(t);
 value.store.run('UPDATE meta SET value=? WHERE key=?','null','mcp_config');
 noText(remoteReceipt(value.store,value.action(),value.profile));
});

test('wrong source conversation, new context and connection floor deny original text',t=>{
 for(const mutate of [
  value=>value.store.run('UPDATE actions SET conversation_id=? WHERE id=?','prices',value.actionId),
  value=>value.store.run('UPDATE conversations SET segment=1 WHERE id=?','iris'),
  value=>value.store.run('INSERT INTO meta VALUES(?,?)','connection_floor:iris','1'),
  value=>value.store.run('UPDATE messages SET conversation_id=? WHERE id=?','prices',value.sourceId),
 ]){
  const value=fixture(t);
  mutate(value);
  noText(remoteReceipt(value.store,value.action(),value.profile));
 }
});

test('proposal must bind a real completed model request with a valid snapshot and assistant row',t=>{
 for(const mutate of [
  value=>value.store.run('UPDATE requests SET profile_snapshot=? WHERE id=?','{}',value.requestId),
  value=>value.store.run('UPDATE requests SET profile_hash=? WHERE id=?','wrong',value.requestId),
  value=>value.store.run('UPDATE requests SET run_id=? WHERE id=?','missing-run',value.requestId),
  value=>value.store.run('DELETE FROM audits WHERE type=?','ActionProposed'),
  value=>value.store.run('DELETE FROM audits WHERE type=?','ResponseCompleted'),
  value=>value.store.run('DELETE FROM audits WHERE type=?','RequestClaimed'),
  value=>value.store.run('DELETE FROM audits WHERE type=?','ContextAssembled'),
  value=>value.store.run('UPDATE messages SET request_id=NULL WHERE id=?',value.assistantId),
 ]){
  const value=fixture(t);
  if(mutate.toString().includes('missing-run'))value.store.db.exec('PRAGMA foreign_keys=OFF');
  mutate(value);
  noText(remoteReceipt(value.store,value.action(),value.profile));
 }
});

test('claim return result hash and matching system message must all agree',t=>{
 for(const mutate of [
  value=>value.store.run('DELETE FROM audits WHERE type=?','MCPAttemptClaimed'),
  value=>value.store.run('DELETE FROM audits WHERE type=?','MCPReturned'),
  value=>value.store.run('UPDATE actions SET result=? WHERE id=?',
   JSON.stringify({...value.result,text:'changed'}),value.actionId),
  value=>value.store.run('UPDATE messages SET role=? WHERE id=?','user',value.messageId),
  value=>value.store.run('UPDATE messages SET attachment=? WHERE id=?','{}',value.messageId),
  value=>value.store.run('UPDATE messages SET run_id=? WHERE id=?','another-run',value.messageId),
 ]){
  const value=fixture(t);
  mutate(value);
  const receipt=remoteReceipt(value.store,value.action(),value.profile);
  assert.equal(receipt.state,'unverified');
  noText(receipt);
 }
});

test('unknown and not-sent states never disclose a result; denial requires actual denial evidence',t=>{
 for(const state of ['remote_claimed','remote_unknown']){
  const value=fixture(t);
  value.store.run('UPDATE actions SET state=? WHERE id=?',state,value.actionId);
  const receipt=remoteReceipt(value.store,value.action(),value.profile);
  assert.equal(receipt.state,'unknown');
  noText(receipt);
 }
 for(const state of ['revoked','pending','approved_remote','remote_not_sent']){
  const value=fixture(t);
  value.store.run('DELETE FROM audits WHERE type IN(?,?)','MCPAttemptClaimed','MCPReturned');
  value.store.run('UPDATE actions SET state=?,result=NULL WHERE id=?',state,value.actionId);
  const receipt=remoteReceipt(value.store,value.action(),value.profile);
  assert.equal(receipt.state,'not_sent');
  noText(receipt);
 }
 const denied=fixture(t);
 denied.store.run('DELETE FROM audits WHERE type IN(?,?)','MCPAttemptClaimed','MCPReturned');
 denied.store.run('UPDATE actions SET state=?,result=? WHERE id=?','denied','{"denied":true}',denied.actionId);
 assert.equal(remoteReceipt(denied.store,denied.action(),denied.profile).state,'unverified');
 denied.store.audit(denied.runId,'ActionDenied',{actionId:denied.actionId,type:'mcp_call',signature:denied.action().signature});
 assert.equal(remoteReceipt(denied.store,denied.action(),denied.profile).state,'denied');
});

test('memory and price revisions, source withdrawal and missing provenance block disclosure',t=>{
 for(const dependency of ['memory-revision','memory-source','price-revision','price-floor']){
  const value=fixture(t);
  if(dependency.startsWith('memory')){
   const memoryId=id();
   value.store.run('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',memoryId,'iris','合成记忆',
    value.sourceId,hash('合成任务'),'personal_chat',1,'active',time());
   value.store.run('UPDATE messages SET memory_refs=? WHERE id=?',
    JSON.stringify([{id:memoryId,revision:1}]),value.assistantId);
   assert.equal(hash(remoteReceipt(value.store,value.action(),value.profile).text),hash(originalText));
   if(dependency==='memory-revision')
    value.store.run('UPDATE memories SET revision=2 WHERE id=?',memoryId);
   else value.store.run('UPDATE messages SET body=? WHERE id=?','合成来源已更正',value.sourceId);
  }else{
   const priceSource=value.store.message('prices','user','合成购买');
   const priceId=id();
   value.store.run('INSERT INTO prices VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',priceId,
    '合成商品',null,null,100,'CNY',null,null,null,null,priceSource,1,'active',time(),'{}');
   value.store.run('UPDATE messages SET price_refs=? WHERE id=?',
    JSON.stringify([{id:priceId,revision:1}]),value.assistantId);
   assert.equal(hash(remoteReceipt(value.store,value.action(),value.profile).text),hash(originalText));
   if(dependency==='price-revision')
    value.store.run('UPDATE prices SET revision=2 WHERE id=?',priceId);
   else{
    value.store.run('UPDATE conversations SET segment=1 WHERE id=?','prices');
    value.store.run('INSERT INTO meta VALUES(?,?)','connection_floor:prices','1');
   }
  }
  noText(remoteReceipt(value.store,value.action(),value.profile));
 }
});

test('bounded receipt originals are complete, oversized and ambiguous old records are never silently clipped',t=>{
 const value=fixture(t);
 const text='合'.repeat(5333);
 const result={...value.result,text};
 value.store.run('UPDATE actions SET result=? WHERE id=?',JSON.stringify(result),value.actionId);
 const attachment={type:'mcp_result',endpoint:value.config.endpoint,tool:'lookup',
  text,isError:false,untrusted:true,actionId:value.actionId};
 value.store.run('UPDATE messages SET attachment=? WHERE id=?',JSON.stringify(attachment),value.messageId);
 value.store.run('UPDATE audits SET detail=? WHERE run_id=? AND type=?',
  JSON.stringify({actionId:value.actionId,messageId:value.messageId,resultHash:hash(result)}),value.runId,'MCPReturned');
 const receipt=remoteReceipt(value.store,value.action(),value.profile);
 assert.equal(Buffer.byteLength(receipt.text),15999);
 assert.equal(hash(receipt.text),hash(text));
 value.store.run('UPDATE actions SET result=? WHERE id=?',JSON.stringify({...result,text:text+'合'}),value.actionId);
 noText(remoteReceipt(value.store,value.action(),value.profile));

 const legacy=fixture(t,{legacy:true});
 const original=legacy.action();
 legacy.store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),original.run_id,original.conversation_id,
  'another-call','mcp_call',original.args,'approved',original.epoch,original.signature,original.result,time());
 noText(remoteReceipt(legacy.store,legacy.action(),legacy.profile));
});

test('partial new binding, duplicate claim and duplicate request completion cannot authorize text',t=>{
 for(const mutate of [
  value=>value.store.run('UPDATE audits SET detail=? WHERE type=?',
   JSON.stringify({actionId:value.actionId,messageId:value.messageId}),'MCPReturned'),
  value=>value.store.audit(value.runId,'MCPAttemptClaimed',{
   actionId:value.actionId,rootId:value.runId,endpoint:value.config.endpoint,tool:'lookup'}),
  value=>value.store.audit(value.runId,'ResponseCompleted',{requestId:value.requestId}),
  value=>value.store.run('UPDATE actions SET epoch=1 WHERE id=?',value.actionId),
 ]){
  const value=fixture(t);
  mutate(value);
  noText(remoteReceipt(value.store,value.action(),value.profile));
 }
});


test('a caller-supplied row cannot substitute a different signed input for the stored action',t=>{
 const value=fixture(t);
 const args={...value.args,inputJson:'{"item":"different"}',input:{item:'different'}};
 const forged={...value.action(),args:JSON.stringify(args),signature:hash({type:'mcp_call',args})};
 noText(remoteReceipt(value.store,forged,value.profile));
});
