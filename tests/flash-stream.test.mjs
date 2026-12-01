import test from 'node:test';
import assert from 'node:assert/strict';
import {chatStream} from '../core/provider.mjs';
import {isDeepSeekFlash} from '../core/deepseek-protocol.mjs';
import {hash} from '../core/util.mjs';

const profile={endpoint:'https://api.deepseek.com/chat/completions',model:'deepseek-flash',outputTokens:1024};
const privateMarker='SYNTHETIC_PRIVATE_PROTOCOL_ONLY';
const tools=[{type:'function',function:{name:'query_prices',parameters:{type:'object'}}}];
const frame=value=>'data: '+(typeof value==='string'?value:JSON.stringify(value))+'\n\n';
const delta=(value,finish=null)=>({id:'synthetic-response',model:'deepseek-flash',
 choices:[{index:0,delta:value,finish_reason:finish}]});
const usage={choices:[],usage:{prompt_tokens:120,completion_tokens:25,total_tokens:145,
 prompt_cache_hit_tokens:80,prompt_cache_miss_tokens:40,
 completion_tokens_details:{reasoning_tokens:15}}};
const firstTool={index:0,id:'call-one',type:'function',
 function:{name:'query_prices',arguments:'{ "query" : "'}};
const remainderTool={index:0,function:{arguments:'牛奶" }'}};
const completeTool=[delta({reasoning_content:privateMarker}),
 delta({content:'正在查找。',tool_calls:[firstTool]}),
 delta({tool_calls:[remainderTool]}),delta({},'tool_calls'),usage,'[DONE]'];

async function collect(parts,{selectedProfile=profile,fixture=false,request={messages:[],tools},
 onProtocolAssistant,fragmented=false,signal,fetchImpl}={}) {
 const events=[];
 let sent;
 const wire=parts.map(frame).join('');
 const transport=fetchImpl??(async(_url,options)=>{
  sent=JSON.parse(options.body);
  const bytes=new TextEncoder().encode(wire);
  const body=fragmented?new ReadableStream({start(controller){
   for(let index=0;index<bytes.length;index++)controller.enqueue(bytes.slice(index,index+1));
   controller.close();
  }}):wire;
  return new Response(body,{headers:{'content-type':'text/event-stream'}});
 });
 for await(const event of chatStream(selectedProfile,request,
  {fixture,onProtocolAssistant,signal,fetchImpl:transport}))events.push(event);
 return {events,sent};
}

async function rejectsWithoutTools(parts,options={}) {
 const events=[];
 let privateCallbacks=0;
 await assert.rejects(async()=>{
  const wire=parts.map(frame).join('');
  for await(const event of chatStream(profile,{messages:[],tools},{
   ...options,
   onProtocolAssistant(){privateCallbacks++;},
   fetchImpl:async()=>new Response(wire),
  }))events.push(event);
 },error=>typeof error.code==='string'&&!error.message.includes(privateMarker));
 assert.equal(events.filter(event=>event.type==='tool').length,0);
 assert.equal(privateCallbacks,0);
 assert.ok(!JSON.stringify(events).includes(privateMarker),'private protocol must not enter public events');
}

test('exact Flash detector admits only official paths and explicit local fixtures',()=>{
 for(const endpoint of ['https://api.deepseek.com/chat/completions','https://api.deepseek.com/v1/chat/completions'])
  assert.equal(isDeepSeekFlash({...profile,endpoint}),true);
 for(const endpoint of [
  'https://proxy.example/chat/completions',
  'https://api.deepseek.com.evil.invalid/chat/completions',
  'https://api.deepseek.com:444/chat/completions',
  'http://api.deepseek.com/chat/completions',
  'https://api.deepseek.com/chat/completions/',
  'https://api.deepseek.com/chat/completions?key=synthetic',
  'https://api.deepseek.com/chat/completions#fragment',
  'https://api.deepseek.com/chat/completions?',
  'https://api.deepseek.com/chat/completions#',
  'https://@api.deepseek.com/chat/completions',
  'https://user:synthetic@api.deepseek.com/chat/completions',
  'http://localhost:1234/chat/completions',
  'not a URL',
 ])assert.equal(isDeepSeekFlash({...profile,endpoint},{fixture:true}),false);
 assert.equal(isDeepSeekFlash({...profile,model:'deepseek-v4-flash'}),false);
 const local={...profile,endpoint:'http://127.0.0.1:1234/v1/chat/completions'};
 assert.equal(isDeepSeekFlash(local),false);
 assert.equal(isDeepSeekFlash(local,{fixture:true}),true);
});

test('fragmented UTF8 tools preserve original argument bytes privately before executable events',async()=>{
 let privateAssistant;
 const result=await collect(completeTool,{
  fragmented:true,
  onProtocolAssistant(assistant){privateAssistant=assistant;},
 });
 const expected={role:'assistant',content:'正在查找。',reasoning_content:privateMarker,
  tool_calls:[{id:'call-one',type:'function',function:{name:'query_prices',arguments:'{ "query" : "牛奶" }'}}]};
 assert.equal(hash(privateAssistant),hash(expected),'private assistant must preserve exact wire values');
 assert.ok(!JSON.stringify(result.events).includes(privateMarker));
 assert.deepEqual(result.events.filter(event=>event.type==='tool'),[
  {type:'tool',id:'call-one',name:'query_prices',args:{query:'牛奶'}},
 ]);
 assert.equal(result.events.at(-1).type,'done');
 assert.deepEqual(result.sent.thinking,{type:'enabled'});
 assert.deepEqual(result.events.find(event=>event.type==='usage'),
  {type:'usage',input:120,output:25,cacheHit:80,cacheMiss:40,reasoning:15});
});

test('all assistant turns including final no-tool turns receive private replay records',async()=>{
 let assistant;
 const result=await collect([delta({reasoning_content:privateMarker}),
  delta({content:'合成答复。'}),delta({},'stop'),'[DONE]'],{
  onProtocolAssistant(value){assistant=value;},
 });
 assert.equal(hash(assistant),hash({role:'assistant',content:'合成答复。',reasoning_content:privateMarker}));
 assert.ok(!JSON.stringify(result.events).includes(privateMarker));
 const history=[{role:'user',content:'合成问题'},assistant,{role:'user',content:'继续'}];
 const replay=await collect([delta({content:'合成后续'}),delta({},'stop'),'[DONE]'],
  {request:{messages:history,tools}});
 assert.equal(hash(replay.sent.messages),hash(history),'transport must not delete or rewrite replay fields');
});

test('no callback never makes reasoning public; normal compatible providers keep request shape',async()=>{
 const noCallback=await collect(completeTool);
 assert.ok(!JSON.stringify(noCallback.events).includes(privateMarker));
 let callbacks=0;
 const generic=await collect([delta({reasoning_content:privateMarker,content:'公开合成答复'}),
  delta({},'stop'),'[DONE]'],{
  selectedProfile:{...profile,endpoint:'https://compatible.example/chat/completions'},
  onProtocolAssistant(){callbacks++;},
 });
 assert.equal(callbacks,0);
 assert.ok(!Object.hasOwn(generic.sent,'thinking'));
 assert.ok(!JSON.stringify(generic.events).includes(privateMarker));
});

test('private callback completes before tools and callback failure prevents all execution',async()=>{
 let stored=false;
 let toolCount=0;
 const wire=completeTool.map(frame).join('');
 for await(const event of chatStream(profile,{messages:[],tools},{
  fetchImpl:async()=>new Response(wire),
  async onProtocolAssistant(){await Promise.resolve();stored=true;},
 })){
  if(event.type==='tool'){
   assert.equal(stored,true);
   toolCount++;
  }
 }
 assert.equal(toolCount,1);
 let exposedTools=0;
 await assert.rejects(async()=>{
  for await(const event of chatStream(profile,{messages:[],tools},{
   fetchImpl:async()=>new Response(wire),
   onProtocolAssistant(){throw Object.assign(new Error('synthetic persistence failure'),{code:'FIXTURE_STORAGE'});},
  }))if(event.type==='tool')exposedTools++;
 },{code:'FIXTURE_STORAGE'});
 assert.equal(exposedTools,0);
});

test('truncation and every non-success termination reject without private replay or tool execution',async()=>{
 const prefix=completeTool.slice(0,3);
 for(const tail of [[],[delta({},'tool_calls')],['[DONE]'],
  ...['length','content_filter','insufficient_system_resource','aborted','unexpected']
   .map(reason=>[delta({},reason),'[DONE]'])])
  await rejectsWithoutTools([...prefix,...tail]);
});

test('finish reason, response id, choice and terminal ordering mismatches reject',async()=>{
 await rejectsWithoutTools([...completeTool.slice(0,3),delta({},'stop'),'[DONE]']);
 await rejectsWithoutTools([delta({},'tool_calls'),'[DONE]']);
 await rejectsWithoutTools([delta({}),{...delta({content:'wrong'}),id:'other-id'},delta({},'stop'),'[DONE]']);
 await rejectsWithoutTools([delta({}),{...delta({}),model:'other-model'},delta({},'stop'),'[DONE]']);
 await rejectsWithoutTools([{choices:[{index:1,delta:{},finish_reason:'stop'}]},'[DONE]']);
 await rejectsWithoutTools([delta({},'stop'),delta({content:'late'}),'[DONE]']);
 await rejectsWithoutTools([delta({},'stop'),'[DONE]',usage]);
 await rejectsWithoutTools([delta({},'stop'),'[DONE]','[DONE]']);
});

test('tool identities, indexes and all arguments must validate before any tool is yielded',async()=>{
 const call=(index,id,name='query_prices',args='{}')=>({index,id,type:'function',
  function:{name,arguments:args}});
 for(const parts of [
  [call(0,'same'),call(1,'same')],
  [call(1,'gap')],
  [call(-1,'negative')],
  [call(16,'overflow')],
  [call(0,'valid'),call(1,'bad','query_prices','{"query":')],
  [call(0,'array','query_prices','[]')],
  [call(0,'null','query_prices','null')],
  [{index:0,function:{arguments:'{}'}}],
  [{...call(0,'invalid'),type:'unsupported'}],
 ])await rejectsWithoutTools([delta({tool_calls:parts}),delta({},'tool_calls'),'[DONE]']);
 await rejectsWithoutTools([delta({tool_calls:[call(0,'original')]}),
  delta({tool_calls:[{index:0,id:'replacement'}]}),delta({},'tool_calls'),'[DONE]']);
 await rejectsWithoutTools([delta({tool_calls:[call(0,'original')]}),
  delta({tool_calls:[{index:0,function:{name:'delete_price'}}]}),delta({},'tool_calls'),'[DONE]']);
});

test('invalid usage and cache accounting never become executable tools',async()=>{
 for(const patch of [
  {prompt_tokens:-1},
  {completion_tokens:1.5},
  {total_tokens:999},
  {prompt_cache_hit_tokens:90},
  {prompt_cache_hit_tokens:121},
  {prompt_tokens_details:{cached_tokens:79}},
  {completion_tokens_details:{reasoning_tokens:26}},
 ])await rejectsWithoutTools([...completeTool.slice(0,4),
  {choices:[],usage:{...usage.usage,...patch}},'[DONE]']);
 await rejectsWithoutTools([...completeTool.slice(0,5),
  {choices:[],usage:{prompt_tokens:120,completion_tokens:26}},'[DONE]']);
 const absent=await collect([delta({content:'合成'}),delta({},'stop'),
  {choices:[],usage:{prompt_tokens:120,completion_tokens:25}},'[DONE]']);
 const observed=absent.events.find(event=>event.type==='usage');
 assert.ok(!Object.hasOwn(observed,'cacheHit'));
 assert.ok(!Object.hasOwn(observed,'cacheMiss'));
 const partial=await collect([delta({},'stop'),
  {choices:[],usage:{prompt_tokens:120,completion_tokens:25,prompt_cache_hit_tokens:80}},'[DONE]']);
 assert.ok(!Object.hasOwn(partial.events.find(event=>event.type==='usage'),'cacheHit'));
});

test('transport errors and provider error payloads do not expose raw strings',async()=>{
 for(const options of [
  {fetchImpl:async()=>{throw new Error(privateMarker);}},
  {fetchImpl:async()=>new Response(privateMarker,{status:401})},
  {fetchImpl:async()=>new Response(frame({error:{message:privateMarker}}))},
 ])await assert.rejects(()=>collect([],{...options}),
  error=>!error.message.includes(privateMarker));
 await rejectsWithoutTools([delta({reasoning_content:privateMarker}),'{malformed']);
});

test('multiline SSE, CRLF, heartbeat and byte-split UTF8 preserve boundaries',async()=>{
 let assistant;
 const multiline=': heartbeat\r\n\r\ndata: {"choices": [\r\ndata: '+
  '{"index":0,"delta":{"content":"合成中文"},"finish_reason":"stop"}]}\r\n\r\n'+
  'data: [DONE]\r\n\r\n';
 const result=await collect([],{
  onProtocolAssistant(value){assistant=value;},
  fetchImpl:async()=>new Response(multiline),
 });
 assert.equal(result.events.find(event=>event.type==='text').text,'合成中文');
 assert.equal(assistant.content,'合成中文');
 const truncated=frame(delta({},'stop'))+'data: [DONE]';
 await assert.rejects(()=>collect([],{fetchImpl:async()=>new Response(truncated)}),
  {code:'PROVIDER_INTERRUPTED'});
 const malformedBytes=new Uint8Array([100,97,116,97,58,32,255,10,10]);
 await assert.rejects(()=>collect([],{fetchImpl:async()=>new Response(malformedBytes)}),
  {code:'PROVIDER_INTERRUPTED'});
});

test('cancellation and byte budgets do not commit private protocol or executable tools',async()=>{
 const controller=new AbortController();
 controller.abort();
 await assert.rejects(()=>collect(completeTool,{signal:controller.signal}),{code:'REQUEST_CANCELLED'});
 await rejectsWithoutTools([delta({reasoning_content:privateMarker.repeat(10000)}),
  delta({},'stop'),'[DONE]']);
});

test('body stream exceptions cannot spoof trusted parser errors or leak raw text',async()=>{
 const body=new ReadableStream({start(controller){
  controller.error(Object.assign(new Error(privateMarker),{code:'PROVIDER_FORMAT'}));
 }});
 await assert.rejects(()=>collect([],{fetchImpl:async()=>new Response(body)}),
  error=>error.code==='PROVIDER_INTERRUPTED'&&!error.message.includes(privateMarker));
});

test('missing null and explicit empty replay fields have distinct tool and final contracts',async()=>{
 const toolTail=completeTool.slice(1);
 for(const first of [delta({}),delta({reasoning_content:null})]){
  const events=[];
  let callbacks=0;
  await assert.rejects(async()=>{
   for await(const event of chatStream(profile,{messages:[],tools},{
    fetchImpl:async()=>new Response([first,...toolTail].map(frame).join('')),
    onProtocolAssistant(){callbacks++;},
   }))events.push(event);
  },{code:'PROVIDER_REPLAY_MISSING'});
  assert.equal(callbacks,0);
  assert.equal(events.filter(event=>event.type==='tool').length,0);
 }
 let explicitEmpty;
 const complete=await collect([delta({reasoning_content:''}),...toolTail],{
  onProtocolAssistant(assistant){explicitEmpty=assistant;},
 });
 assert.equal(explicitEmpty.reasoning_content,'');
 assert.equal(complete.events.filter(event=>event.type==='tool').length,1);
 for(const initial of [{},{reasoning_content:null}]){
  let missing;
  const visible=await collect([delta({...initial,content:'正常合成回复'}),delta({},'stop'),'[DONE]'],{
   onProtocolAssistant(assistant){missing=assistant;},
  });
  assert.ok(!Object.hasOwn(missing,'reasoning_content'));
  assert.equal(visible.events.find(event=>event.type==='text').text,'正常合成回复');
 }
 let roomAssistant;
 await collect([delta({reasoning_content:privateMarker,content:'合成房间回复'}),
  delta({},'stop'),'[DONE]'],{
  request:{messages:[]},
  onProtocolAssistant(assistant){roomAssistant=assistant;},
 });
 assert.ok(!Object.hasOwn(roomAssistant,'reasoning_content'));
 assert.ok(!JSON.stringify(roomAssistant).includes(privateMarker));
});

test('generic provider-specific optional layouts do not alter common compatible parsing',async()=>{
 let callbacks=0;
 const result=await collect([delta({content:'普通供方合成回复',
  reasoning_content:[{private:'provider-specific'}],server_tool_calls:[],server_tool_event:null}),
 delta({},'stop'),{choices:[],usage:{prompt_tokens:120,completion_tokens:25,
  prompt_cache_hit_tokens:{custom:'layout'},completion_tokens_details:{reasoning_tokens:'custom'}}},'[DONE]'],{
  selectedProfile:{...profile,model:'compatible',endpoint:'https://compatible.example/chat/completions'},
  onProtocolAssistant(){callbacks++;},
 });
 assert.equal(callbacks,0);
 assert.equal(result.events.find(event=>event.type==='text').text,'普通供方合成回复');
 assert.equal(result.events.at(-1).type,'done');
});

test('outbound private replay is refused before fetch for every mismatched receiver and no-tools request',async()=>{
 const messages=[{role:'assistant',content:'合成历史',reasoning_content:privateMarker}];
 const receivers=[
  {selectedProfile:{...profile,endpoint:'https://compatible.example/chat/completions'},request:{messages,tools}},
  {selectedProfile:{...profile,endpoint:'https://api.deepseek.com.evil.invalid/chat/completions'},request:{messages,tools}},
  {selectedProfile:{...profile,model:'deepseek-v4-flash'},request:{messages,tools}},
  {selectedProfile:{...profile,endpoint:'https://api.deepseek.com/chat/completions?different=receiver'},request:{messages,tools}},
  {selectedProfile:{...profile,endpoint:'http://127.0.0.1:1234/chat/completions'},request:{messages,tools}},
  {request:{messages}},
  {request:{messages,tools:[]}},
  {request:{messages,tools:'not an approved tool list'}},
 ];
 for(const receiver of receivers){
  let fetches=0;
  await assert.rejects(()=>collect([],{...receiver,fetchImpl:async()=>{
   fetches++;
   throw new Error('must not fetch');
  }}),error=>error.code==='PROVIDER_REPLAY_RECIPIENT'&&!error.message.includes(privateMarker));
  assert.equal(fetches,0);
 }
});

test('approved receiver with tools preserves exact replay, including empty strings; invalid slots never send',async()=>{
 for(const reasoningContent of [privateMarker,'']){
  const messages=[{role:'assistant',content:'合成历史',reasoning_content:reasoningContent}];
  const request={messages,tools};
  const official=await collect([delta({content:'合成继续'}),delta({},'stop'),'[DONE]'],{request});
  assert.equal(hash(official.sent.messages),hash(messages));
  const local=await collect([delta({content:'合成继续'}),delta({},'stop'),'[DONE]'],{
   selectedProfile:{...profile,endpoint:'http://127.0.0.1:1234/v1/chat/completions'},fixture:true,request,
  });
  assert.equal(hash(local.sent.messages),hash(messages));
 }
 for(const message of [
  {role:'assistant',content:'合成',reasoning_content:null},
  {role:'assistant',content:'合成',reasoning_content:undefined},
  {role:'user',content:'合成',reasoning_content:privateMarker},
 ]){
  let fetches=0;
  await assert.rejects(()=>collect([],{request:{messages:[message],tools},fetchImpl:async()=>{
   fetches++;
   throw new Error('must not fetch');
  }}),{code:'PROVIDER_REPLAY_INVALID'});
  assert.equal(fetches,0);
 }
});

test('standard generic no-tool finishes and usage retain their compatible public contract',async()=>{
 const selectedProfile={...profile,endpoint:'https://compatible.example/chat/completions',model:'ordinary'};
 const parts=[
  {id:'generic',choices:[{index:0,delta:{role:'assistant',content:null},finish_reason:null}],usage:null},
  {id:'generic',choices:[{index:0,delta:{content:'普通合成答复'},finish_reason:null}]},
  {id:'generic',choices:[{index:0,delta:{},finish_reason:'stop'}]},
  {id:'generic',choices:[],usage:{prompt_tokens:7,completion_tokens:3,total_tokens:10}},
  '[DONE]',
 ];
 const result=await collect(parts,{selectedProfile,request:{messages:[{role:'user',content:'合成问题'}]}});
 assert.deepEqual(result.events,[
  {type:'text',text:'普通合成答复'},
  {type:'usage',input:7,output:3},
  {type:'done'},
 ]);
 assert.ok(!Object.hasOwn(result.sent,'thinking'));
 assert.ok(!Object.hasOwn(result.sent,'tools'));
 assert.ok(!Object.hasOwn(result.sent,'tool_choice'));
});
