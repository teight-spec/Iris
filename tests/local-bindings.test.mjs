import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {Rooms} from '../core/rooms.mjs';
import {localEndpoint} from '../core/local-bindings.mjs';

async function wait(predicate) {
 for(let attempt=0;attempt<500;attempt++){
  if(predicate())return;
  await new Promise(resolve=>setTimeout(resolve,5));
 }
 throw new Error('bounded synthetic wait expired');
}

async function server(t,{models=['synthetic-eliza'],wrongModel=false,delayModels=null,slowChat=null,redirect=false}={}) {
 const requests=[];
 const service=createServer(async(request,response)=>{
  let body='';
  for await(const chunk of request)body+=chunk;
  requests.push({method:request.method,url:request.url,authorization:request.headers.authorization,
   body:body?JSON.parse(body):null});
  if(request.url==='/v1/models'){
   if(delayModels)await delayModels;
   if(redirect){response.writeHead(302,{location:'http://127.0.0.1:1/forbidden'}).end();return;}
   response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({data:models.map(id=>({id}))}));
   return;
  }
  const input=JSON.parse(body);
  const responseModel=wrongModel?'unbound-model':input.model;
  response.writeHead(200,{'content-type':'text/event-stream'});
  const emit=value=>response.write('data: '+JSON.stringify(value)+'\n\n');
  emit({id:'local-response',model:responseModel,choices:[{index:0,delta:{content:'合成模型 '+input.model},finish_reason:null}]});
  if(slowChat){await slowChat;emit({id:'local-response',model:responseModel,
   choices:[{index:0,delta:{content:'LATE_MUST_NOT_COMMIT'},finish_reason:null}]});}
  emit({id:'local-response',model:responseModel,choices:[{index:0,delta:{},finish_reason:'stop'}]});
  emit({id:'local-response',model:responseModel,choices:[],usage:{prompt_tokens:10,completion_tokens:5}});
  response.end('data: [DONE]\n\n');
 });
 await new Promise((resolve,reject)=>{service.once('error',reject);service.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{service.closeAllConnections();await new Promise(resolve=>service.close(resolve));});
 const endpoint='http://127.0.0.1:'+service.address().port+'/v1/chat/completions';
 return {endpoint,requests};
}

function runtime(t,options={}) {
 const directory=mkdtempSync(join(tmpdir(),'iris-local-binding-'));
 const app=new Runtime(directory,options);
 t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
 return {app,rooms:new Rooms(app),directory};
}

const binding=(endpoint,model='synthetic-eliza',identityId='future:eliza')=>({identityId,endpoint,model});
const room=(rooms,participants=['future:eliza'],extra={})=>rooms.create({name:'明确本机讨论',topic:'仅这份合成共享主题',
 participants,localOnly:true,inviteIris:false,rounds:1,...extra});

test('loopback aliases normalize without DNS and private or credential-bearing endpoints are refused',()=>{
 assert.equal(localEndpoint('http://localhost:1234/v1/chat/completions'),
  'http://127.0.0.1:1234/v1/chat/completions');
 assert.equal(localEndpoint('http://127.1:1234/v1/chat/completions'),
  'http://127.0.0.1:1234/v1/chat/completions');
 for(const endpoint of ['https://public.example/v1/chat/completions','http://192.168.1.2/v1/chat/completions',
  'http://localhost.evil.invalid/v1/chat/completions','http://user:secret@localhost/v1/chat/completions',
  'http://127.0.0.1/v1/chat/completions?key=secret','http://127.0.0.1/arbitrary'])
  assert.throws(()=>localEndpoint(endpoint),{code:'LOCAL_ENDPOINT'});
});

test('explicit catalog binding enables only one identity; exact model IDs cannot impersonate multiple names',async t=>{
 const service=await server(t);
 const {rooms}=runtime(t);
 assert.equal(rooms.bindings().bindings.length,4);
 assert.ok(rooms.roster().filter(item=>item.kind==='future_local').every(item=>!item.available));
 await rooms.bind(binding(service.endpoint.replace('127.0.0.1','localhost')));
 assert.equal(service.requests.length,1);
 assert.equal(service.requests[0].url,'/v1/models');
 assert.equal(service.requests[0].method,'GET');
 assert.equal(service.requests[0].authorization,undefined);
 assert.equal(service.requests[0].body,null);
 assert.deepEqual(rooms.roster().filter(item=>item.kind==='future_local'&&item.available).map(item=>item.id),['future:eliza']);
 await assert.rejects(()=>rooms.bind(binding(service.endpoint,'synthetic-eliza','future:sarah')),
  {code:'LOCAL_MODEL_DUPLICATE'});
 await assert.rejects(()=>rooms.bind(binding(service.endpoint,'not-listed','future:vesper')),{code:'LOCAL_MODEL_MISSING'});
 assert.equal(rooms.roster().find(item=>item.id==='future:sarah').available,false);
});

test('two genuinely separate bound local routes run without Iris connection or key using real SSE',async t=>{
 const eliza=await server(t,{models:['synthetic-eliza']});
 const vesper=await server(t,{models:['synthetic-vesper']});
 let keyReads=0;
 const {app,rooms}=runtime(t,{key:()=>{keyReads++;throw new Error('Iris key must not be read');}});
 assert.equal(app.profile,null);
 await rooms.bind(binding(eliza.endpoint));
 await rooms.bind(binding(vesper.endpoint,'synthetic-vesper','future:vesper'));
 const discussion=room(rooms,['future:eliza','future:vesper']);
 rooms.start(discussion.id,{acknowledged:true});
 await wait(()=>discussion.state==='completed'||discussion.state==='failed');
 assert.equal(discussion.state,'completed',discussion.reason);
 assert.equal(keyReads,0);
 assert.deepEqual(discussion.transcript.map(entry=>entry.model.id),['synthetic-eliza','synthetic-vesper']);
 assert.ok(discussion.transcript.every(entry=>entry.complete&&entry.model.responseVerified));
 for(const [service,model] of [[eliza,'synthetic-eliza'],[vesper,'synthetic-vesper']]){
  const request=service.requests.find(request=>request.method==='POST');
  assert.equal(request.body.model,model);
  assert.equal(request.authorization,undefined);
  assert.equal(request.body.tools,undefined);
 }
 assert.equal(new Set(app.store.all('SELECT root_id FROM requests').map(request=>request.root_id)).size,1);
});

test('mismatched real response model yields no visible attributed response and never falls back',async t=>{
 const service=await server(t,{wrongModel:true});
 const {rooms,app}=runtime(t);
 await rooms.bind(binding(service.endpoint));
 const discussion=room(rooms);
 rooms.start(discussion.id,{acknowledged:true});
 await wait(()=>discussion.state==='failed');
 assert.equal(discussion.transcript[0].body,'');
 assert.equal(discussion.transcript[0].complete,false);
 assert.equal(service.requests.filter(request=>request.method==='POST').length,1);
 assert.equal(app.store.get('SELECT state FROM requests').state,'unknown');
});

test('binding redirects and concurrent stale verification never activate a model',async t=>{
 const redirect=await server(t,{redirect:true});
 const first=runtime(t);
 await assert.rejects(()=>first.rooms.bind(binding(redirect.endpoint)),{code:'LOCAL_BINDING_REDIRECT'});
 assert.ok(first.rooms.bindings().bindings.every(value=>!value.available));
 let release;
 const pending=new Promise(resolve=>{release=resolve;});
 const service=await server(t,{delayModels:pending});
 const second=runtime(t);
 const checking=second.rooms.bind(binding(service.endpoint));
 await wait(()=>service.requests.length===1);
 assert.equal(second.rooms.bindings().bindings.find(value=>value.identityId==='future:eliza').checking,true);
 second.rooms.unbind({identityId:'future:eliza'});
 release();
 await assert.rejects(()=>checking,{code:'LOCAL_BINDING_CHANGED'});
 assert.equal(second.rooms.roster().find(value=>value.id==='future:eliza').available,false);
});

test('unbind aborts an in-flight local turn and late old-model text cannot commit',async t=>{
 let release;
 const pending=new Promise(resolve=>{release=resolve;});
 const service=await server(t,{slowChat:pending});
 const {rooms,app}=runtime(t);
 await rooms.bind(binding(service.endpoint));
 const discussion=room(rooms);
 rooms.start(discussion.id,{acknowledged:true});
 await wait(()=>discussion.transcript[0]?.body);
 rooms.unbind({identityId:'future:eliza'});
 release();
 await wait(()=>rooms.active.size===0);
 assert.equal(discussion.state,'paused');
 assert.equal(discussion.transcript[0].complete,false);
 assert.ok(!discussion.transcript[0].body.includes('LATE_MUST_NOT_COMMIT'));
 assert.equal(app.store.get('SELECT state FROM requests').state,'unknown');
 assert.throws(()=>rooms.start(discussion.id,{resume:true,acknowledged:true}),{code:'LOCAL_MODELS_UNAVAILABLE'});
});

test('explicit Iris invitation routes its own key only to its own connection, never to named models',async t=>{
 const named=await server(t,{models:['synthetic-eliza']});
 const iris=await server(t,{models:['synthetic-iris']});
 const {rooms,app}=runtime(t,{key:()=> 'SYNTHETIC_IRIS_KEY'});
 app.profileSet({endpoint:iris.endpoint,model:'synthetic-iris',allowLoopback:true,
  inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:1024});
 await rooms.bind(binding(named.endpoint));
 const discussion=room(rooms,['future:eliza'],{inviteIris:true});
 rooms.start(discussion.id,{acknowledged:true});
 await wait(()=>discussion.state==='completed'||discussion.state==='failed');
 assert.equal(discussion.state,'completed',discussion.reason);
 assert.equal(named.requests.find(request=>request.method==='POST').authorization,undefined);
 assert.equal(iris.requests.find(request=>request.method==='POST').authorization,'Bearer SYNTHETIC_IRIS_KEY');
 assert.deepEqual(discussion.transcript.map(entry=>entry.model.id),['synthetic-eliza','synthetic-iris']);
});

test('normal restart preserves explicit bindings without probing or auto-running; restored removal stays unavailable',async t=>{
 const service=await server(t);
 const {rooms,app,directory}=runtime(t);
 await rooms.bind(binding(service.endpoint));
 await app.close();
 const reopened=new Runtime(directory);
 try{
  const restored=new Rooms(reopened);
  assert.equal(restored.roster().find(value=>value.id==='future:eliza').available,true);
  assert.equal(service.requests.length,1);
  reopened.store.run('DELETE FROM meta WHERE key=?','local_model_bindings');
 }finally{await reopened.close();}
 const afterRecovery=new Runtime(directory);
 try{
  assert.ok(new Rooms(afterRecovery).bindings().bindings.every(value=>!value.available));
  assert.equal(service.requests.length,1);
 }finally{await afterRecovery.close();}
});


test('catalog bytes stay bounded and concurrent duplicate bindings never activate two names',async t=>{
 const huge=await server(t,{models:Array.from({length:128},(_,index)=>'huge-'+index+'x'.repeat(1000))});
 const first=runtime(t);
 await assert.rejects(()=>first.rooms.bind(binding(huge.endpoint)),{code:'LOCAL_BINDING_LIMIT'});
 assert.ok(first.rooms.bindings().bindings.every(value=>!value.available));
 let release;
 const delayed=new Promise(resolve=>{release=resolve;});
 const service=await server(t,{delayModels:delayed});
 const second=runtime(t);
 const attempts=[second.rooms.bind(binding(service.endpoint,'synthetic-eliza','future:eliza')),
  second.rooms.bind(binding(service.endpoint,'synthetic-eliza','future:sarah'))];
 await wait(()=>service.requests.length===2);
 release();
 const outcomes=await Promise.allSettled(attempts);
 assert.equal(outcomes.filter(value=>value.status==='fulfilled').length,1);
 assert.equal(outcomes.filter(value=>value.status==='rejected'&&value.reason.code==='LOCAL_MODEL_DUPLICATE').length,1);
 assert.equal(second.rooms.bindings().bindings.filter(value=>value.available).length,1);
});

test('explicit rebind versions invalidate prior room snapshots and never adopt a replacement silently',async t=>{
 let release;
 const pending=new Promise(resolve=>{release=resolve;});
 const service=await server(t,{models:['synthetic-eliza','synthetic-replacement'],slowChat:pending});
 const {rooms}=runtime(t);
 await rooms.bind(binding(service.endpoint));
 const discussion=room(rooms);
 const oldFingerprint=discussion.participants[0].bindingFingerprint;
 rooms.start(discussion.id,{acknowledged:true});
 await wait(()=>discussion.transcript[0]?.body);
 await rooms.bind(binding(service.endpoint,'synthetic-replacement'));
 release();
 await wait(()=>rooms.active.size===0);
 assert.equal(discussion.state,'paused');
 assert.equal(discussion.transcript[0].complete,false);
 assert.ok(!discussion.transcript[0].body.includes('LATE_MUST_NOT_COMMIT'));
 assert.notEqual(rooms.bindings().bindings.find(value=>value.identityId==='future:eliza').fingerprint,oldFingerprint);
 assert.throws(()=>rooms.start(discussion.id,{resume:true,acknowledged:true}),{code:'ROOM_BINDING_CHANGED'});
});
