import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,appendFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {RemoteMCP,hasBuiltInDispatchProtocol} from '../core/mcp.mjs';
import {remoteReceipt} from '../core/remote-receipt.mjs';
import {id,hash,time} from '../core/util.mjs';

const rawConfig={endpoint:'http://127.0.0.1:43001/mcp',tool:{name:'lookup',
 inputSchema:{type:'object',properties:{item:{type:'string'}},required:['item']}}};
const rawProfile={endpoint:'http://127.0.0.1:43002/chat/completions',model:'synthetic',
 inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:256};

// Real RemoteMCP call/session/post code, with only its HTTP socket factory replaced.
// No server, DNS, real network, retry or provider is involved.
function socketFixture(onMethod=()=>{}) {
 const methods=[];
 const requestHTTP=(options,respond)=>{
  const request=new EventEmitter();
  request.setTimeout=()=>request;
  request.destroy=error=>{queueMicrotask(()=>request.emit('error',error??new Error('synthetic stop')));};
  const abort=()=>request.destroy(new Error('synthetic cancellation'));
  options.signal?.addEventListener('abort',abort,{once:true});
  request.end=body=>{
   const message=JSON.parse(body);
   methods.push(message.method);
   queueMicrotask(()=>{
    try {
     onMethod(message.method,message);
     if(options.signal?.aborted)return;
     const response=new EventEmitter();
     response.statusCode=message.id===undefined?202:200;
     response.headers={'content-type':'application/json'};
     response.destroy=()=>{};
     respond(response);
     let result;
     if(message.method==='initialize')result={protocolVersion:'2025-06-18',capabilities:{tools:{}}};
     else if(message.method==='tools/list')result={tools:[rawConfig.tool]};
     else if(message.method==='tools/call')result={content:[{type:'text',text:'synthetic returned'}],isError:false};
     if(message.id!==undefined)response.emit('data',Buffer.from(JSON.stringify({jsonrpc:'2.0',id:message.id,result})));
     options.signal?.removeEventListener('abort',abort);
     response.emit('end');
    }catch(error){request.emit('error',error);}
   });
  };
  return request;
 };
 return {client:new RemoteMCP({fixture:true,requestHTTP}),methods};
}

function prepare(directory,client) {
 const runtime=new Runtime(directory,{fixture:true,mcpClient:client});
 runtime.profileSet(rawProfile);
 runtime.mcpSet(rawConfig);
 const sourceId=runtime.store.message('iris','user','合成远程任务');
 const runId=runtime.newRun('iris',sourceId);
 const run=runtime.store.get('SELECT * FROM runs WHERE id=?',runId);
 const requestId=id();
 runtime.store.run(`INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,upper_cost,
  input_tokens,output_tokens,cost,profile_hash,created_at,profile_snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  requestId,runId,runId,time().slice(0,7),'settled',200,100,400,100,20,140,runtime.profile.fingerprint,
  time(),JSON.stringify(runtime.profile));
 runtime.store.message('iris','assistant','合成工具提议',{runId,requestId,status:'tool_call'});
 runtime.store.audit(runId,'ContextAssembled',{requestId,profileFingerprint:runtime.profile.fingerprint});
 runtime.store.audit(runId,'RequestClaimed',{requestId});
 runtime.store.audit(runId,'ResponseCompleted',{requestId,usageKnown:true});
 const args={endpoint:runtime.mcp.endpoint,configFingerprint:runtime.mcp.fingerprint,
  toolName:'lookup',input:{item:'synthetic'},inputJson:'{"item":"synthetic"}'};
 const actionId=id();
 runtime.store.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',actionId,runId,'iris','synthetic-call',
  'mcp_call',JSON.stringify(args),'approved_remote',run.epoch,hash({type:'mcp_call',args}),null,time());
 runtime.store.audit(runId,'ActionProposed',{actionId,type:'mcp_call',requestId});
 const state={remote:{actionId,args},append:[],calls:[{id:'synthetic-call'}],index:0};
 return {runtime,run,state,actionId,action:()=>runtime.store.get('SELECT * FROM actions WHERE id=?',actionId)};
}

function setup(t,client) {
 const directory=mkdtempSync(join(tmpdir(),'iris-mcp-phase-'));
 const value=prepare(directory,client);
 t.after(async()=>{await value.runtime.close();rmSync(directory,{recursive:true,force:true});});
 return {...value,directory};
}

async function hardStopWorker(directory,phase) {
 let value;
 const socket=socketFixture(method=>{
  appendFileSync(join(directory,'methods.txt'),method+'\n');
  if(phase==='preparing'&&method==='initialize')process.kill(process.pid,'SIGKILL');
 });
 value=prepare(directory,socket.client);
 writeFileSync(join(directory,'action-id.txt'),value.actionId);
 if(phase==='claimed'){
  const original=value.runtime.store.tx.bind(value.runtime.store);
  value.runtime.store.tx=callback=>{
   const result=original(callback);
   if(value.runtime.store.get("SELECT id FROM audits WHERE type='MCPDispatchClaimed'"))
    process.kill(process.pid,'SIGKILL');
   return result;
  };
 }
 await value.runtime.executeRemote(value.run,value.state);
 if(phase==='returned')process.kill(process.pid,'SIGKILL');
 throw new Error('synthetic worker did not reach kill checkpoint');
}

if(process.argv[2]==='--mcp-phase-worker'){
 await hardStopWorker(process.argv[3],process.argv[4]);
}else{
 test('only unchanged branded built-in clients may claim two-phase precision',()=>{
  const {client}=socketFixture();
  assert.equal(hasBuiltInDispatchProtocol(client),true);
  assert.equal(hasBuiltInDispatchProtocol({call:client.call,supportsDispatchPhases:true}),false);
  class Subclass extends RemoteMCP {}
  assert.equal(hasBuiltInDispatchProtocol(new Subclass({fixture:true})),false);
  client.post=async()=>({});
  assert.equal(hasBuiltInDispatchProtocol(client),false);
 });

 test('built-in handshake is preparing; tools/call is claimed only after durable dispatch audit',async t=>{
  let value;
  const observed=[];
  const socket=socketFixture(method=>{
   const action=value.action();
   observed.push({method,state:action.state,
    dispatched:!!value.runtime.store.get("SELECT id FROM audits WHERE type='MCPDispatchClaimed'")});
  });
  value=setup(t,socket.client);

  await value.runtime.executeRemote(value.run,value.state);

  assert.deepEqual(observed.map(row=>[row.method,row.state,row.dispatched]),[
   ['initialize','remote_preparing',false],
   ['notifications/initialized','remote_preparing',false],
   ['tools/list','remote_preparing',false],
   ['tools/call','remote_claimed',true],
  ]);
  assert.equal(value.action().state,'approved');
  const receipt=remoteReceipt(value.runtime.store,value.action(),value.runtime.profile,{fixture:true});
  assert.equal(receipt.state,'returned');
  assert.equal(receipt.text,'synthetic returned');
  assert.equal(value.runtime.store.get("SELECT COUNT(*) n FROM audits WHERE type='MCPAttemptClaimed'").n,1);
 });

 test('preparation failure and cancellation are definitely tools-not-sent, not unknown',async t=>{
  for(const stop of [false,true]){
   let value;
   const socket=socketFixture(method=>{
    if(method!=='initialize')return;
    if(stop)value.runtime.stop(value.run.id,'合成准备时停止');
    else throw new Error('synthetic handshake failure');
   });
   value=setup(t,socket.client);

   await assert.rejects(()=>value.runtime.executeRemote(value.run,value.state));

   assert.equal(value.action().state,'remote_not_sent');
   assert.ok(!socket.methods.includes('tools/call'));
   assert.equal(remoteReceipt(value.runtime.store,value.action(),value.runtime.profile,{fixture:true}).state,'not_sent');
   assert.equal(value.runtime.store.get("SELECT COUNT(*) n FROM audits WHERE type='MCPDispatchClaimed'").n,0);
  }
 });

 test('generic injected clients stay conservatively claimed before call even if they advertise phases',async t=>{
  let value;
  const client={supportsDispatchPhases:true,async call(){
   assert.equal(value.action().state,'remote_claimed');
   throw new Error('synthetic uncertain client');
  }};
  value=setup(t,client);

  await assert.rejects(()=>value.runtime.executeRemote(value.run,value.state));

  assert.equal(value.action().state,'remote_unknown');
  const detail=JSON.parse(value.runtime.store.get("SELECT detail FROM audits WHERE type='MCPAttemptClaimed'").detail);
  assert.equal(detail.phase,'legacy_claimed');
 });

 test('four preparation attempts still exhaust the same attempt budget before a fifth handshake',async t=>{
  const socket=socketFixture();
  const value=setup(t,socket.client);
  for(let attempt=0;attempt<4;attempt++)value.runtime.store.audit(value.run.id,'MCPAttemptClaimed',{
   actionId:id(),rootId:value.run.root_id,phase:'preparing'});

  await assert.rejects(()=>value.runtime.executeRemote(value.run,value.state),{code:'MCP_TURN_LIMIT'});

  assert.equal(socket.methods.length,0);
 });

 test('asynchronous or failed dispatch gates cannot send tools/call',async()=>{
  for(const beforeDispatch of [async()=>{},()=>{throw new Error('synthetic gate refused');}]){
   const socket=socketFixture();
   const config=(await import('../core/mcp.mjs')).mcpConfig(rawConfig,{fixture:true});
   await assert.rejects(()=>socket.client.call(config,{item:'synthetic'},undefined,{beforeDispatch}));
   assert.ok(!socket.methods.includes('tools/call'));
  }
 });

 test('graceful close during preparation preserves definitely-not-sent state',async t=>{
  let ready;
  const preparing=new Promise(resolve=>{ready=resolve;});
  const socket=socketFixture(method=>{if(method==='initialize')ready();});
  const directory=mkdtempSync(join(tmpdir(),'iris-mcp-phase-close-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const value=prepare(directory,socket.client);
  const operation=value.runtime.executeRemote(value.run,value.state);
  operation.catch(()=>{});
  value.runtime.tasks.set(value.run.id,operation);
  await preparing;

  const closed=await value.runtime.close();

  assert.equal(closed.closed,true);
  assert.ok(!socket.methods.includes('tools/call'));
  const reopened=new Runtime(directory,{fixture:true});
  try{
   assert.equal(reopened.store.get('SELECT state FROM actions WHERE id=?',value.actionId).state,'remote_not_sent');
  }finally{await reopened.close();}
 });

 test('actual hard stops recover preparing as not_sent, dispatch as unknown, and returned as known',async t=>{
  for(const phase of ['preparing','claimed','returned']){
   const directory=mkdtempSync(join(tmpdir(),'iris-mcp-phase-kill-'));
   t.after(()=>rmSync(directory,{recursive:true,force:true}));
   const child=spawnSync(process.execPath,[new URL(import.meta.url).pathname,'--mcp-phase-worker',directory,phase],
    {encoding:'utf8',timeout:10000});
   assert.equal(child.signal,'SIGKILL',child.stderr);
   const actionId=readFileSync(join(directory,'action-id.txt'),'utf8');
   let unintendedCalls=0;
   const runtime=new Runtime(directory,{fixture:true,mcpClient:{async call(){unintendedCalls++;}}});
   try{
    const action=runtime.store.get('SELECT * FROM actions WHERE id=?',actionId);
    assert.equal(action.state,{preparing:'remote_not_sent',claimed:'remote_unknown',returned:'approved'}[phase]);
    const methods=existsSync(join(directory,'methods.txt'))?readFileSync(join(directory,'methods.txt'),'utf8'):'';
    assert.equal(methods.includes('tools/call'),phase==='returned');
    assert.equal(unintendedCalls,0);
    const receipt=remoteReceipt(runtime.store,action,null,{fixture:true});
    assert.equal(receipt.state,{preparing:'not_sent',claimed:'unknown',returned:'returned'}[phase]);
    assert.ok(!Object.hasOwn(receipt,'text'));
   }finally{await runtime.close();}
  }
 });
}
