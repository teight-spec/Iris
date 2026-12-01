import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {RemoteMCP,endpointInput,publicIPv4,mcpConfig,pinnedTool,inputArguments} from '../core/mcp.mjs';import {Runtime} from '../core/runtime.mjs';import {id} from '../core/util.mjs';import {startMCP,tool} from './mcp-fixture.mjs';
const temp=()=>mkdtempSync(join(tmpdir(),'iris-next-mcp-')),p={endpoint:'https://provider.example/v1/chat/completions',model:'synthetic',inputPrice:1,outputPrice:2,contextTokens:16000,outputTokens:256},wait=async fn=>{for(let n=0;n<500;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}throw Error('fixture timeout');};
test('MCP fixed endpoint and DNS gate reject local/reserved/proxy destinations without dispatch',async()=>{for(const url of ['http://example.com/mcp','https://localhost/mcp','https://127.0.0.1/mcp','https://foo.local/mcp','https://example.com:8443/mcp','https://u:p@example.com/mcp','https://example.com/mcp?q=secret'])assert.throws(()=>endpointInput(url));for(const ip of ['127.0.0.1','10.1.2.3','100.64.0.1','169.254.169.254','172.16.0.1','192.168.1.1','198.18.0.5','198.19.1.1','203.0.113.1','224.1.1.1','::1','2001:db8::1'])assert.equal(publicIPv4(ip),false);assert.equal(publicIPv4('1.1.1.1'),true);let sent=0;const c=new RemoteMCP({lookup:async()=>[{family:4,address:'198.18.0.5'}],requestHTTPS:()=>{sent++;throw Error('not reached');}});await assert.rejects(()=>c.list('https://mcp.example.com/mcp'),{code:'MCP_DESTINATION'});assert.equal(sent,0);});
test('MCP JSON/SSE protocol is useful, explicit and bounded; no provider secret or host capabilities sent',async()=>{for(const mode of ['normal','sse']){const s=await startMCP({mode}),client=new RemoteMCP({fixture:true});try{const listed=await client.list(s.endpoint);assert.equal(s.requests.length,3);assert.deepEqual(Object.keys(s.requests[0].rpc.params.capabilities),[]);const config=mcpConfig({endpoint:s.endpoint,tool:listed.tools[0].tool},{fixture:true}),result=await client.call(config,{query:'资料'});assert.match(result.text,/合成检索结果/);assert.equal(s.requests.length,7);assert.ok(s.requests.every(r=>!r.headers.authorization&&!r.headers.cookie&&!r.headers.origin));assert.ok(s.requests.every(r=>r.path==='/mcp'));assert.equal(result.untrustedRemoteText,true);}finally{await s.close();}}});
test('MCP rejects redirect, server requests, wrong IDs, schema drift, binary output and oversized response without retry',async()=>{for(const [mode,code]of [['redirect','MCP_REDIRECT'],['server-request','MCP_PROTOCOL'],['wrong-id','MCP_PROTOCOL'],['changed','MCP_TOOL_CHANGED'],['image','MCP_RESULT_TYPE'],['large','MCP_OUTPUT_LIMIT']]){const s=await startMCP({mode});try{const client=new RemoteMCP({fixture:true}),config=mcpConfig({endpoint:s.endpoint,tool},{fixture:true});await assert.rejects(()=>client.call(config,{query:'synthetic'}),{code});assert.ok(s.requests.length<=4);}finally{await s.close();}}});
test('MCP typed schemas reject nested/extra/malformed arguments and stop cannot return late output',async()=>{assert.throws(()=>pinnedTool({...tool,inputSchema:{type:'object',properties:{x:{type:'object'}}}}));const pinned=pinnedTool(tool);for(const input of ['broken','{"query":1}','{"query":"ok","extra":"no"}','{"query":"'+('x'.repeat(201))+'"}'])assert.throws(()=>inputArguments(pinned,input));const s=await startMCP({delay:500});try{const controller=new AbortController(),promise=new RemoteMCP({fixture:true}).call(mcpConfig({endpoint:s.endpoint,tool},{fixture:true}),{query:'slow'},controller.signal);await wait(()=>s.requests.some(r=>r.rpc.method==='tools/call'));controller.abort();await assert.rejects(()=>promise);assert.equal(s.requests.length,4);}finally{await s.close();}});
test('durable MCP approval calls once, returns attributed inert text, denial never dispatches, restart never replays',async()=>{for(const approve of [false,true]){const s=await startMCP(),root=temp();let model=0;const r=new Runtime(root,{fixture:true,transport:async function*(){if(++model===1)yield {type:'tool',id:'remote',name:'mcp_call',args:{toolName:'search_notes',inputJson:'{"query":"合成资料"}'}};else yield {type:'text',text:'已根据远端资料整理。'};yield {type:'usage',input:10,output:10};yield {type:'done'};}});try{r.profileSet(p);r.mcpSet({endpoint:s.endpoint,tool});const sent=r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:'查找合成资料'}});await wait(()=>r.store.get("SELECT id FROM actions WHERE state='pending'"));const action=r.store.get('SELECT * FROM actions'),command={id:id(),kind:'approve',payload:{actionId:action.id,approved:approve,originConversationId:'iris'}};assert.equal(s.requests.length,0);r.command(command);r.command(command);await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',sent.runId).state==='completed');assert.equal(s.requests.length,approve?4:0);if(approve)assert.equal(r.store.get("SELECT count(*) n FROM messages WHERE attachment LIKE '%mcp_result%'").n,1);await r.close();const restarted=new Runtime(root,{transport:async function*(){throw Error('must not run');}});assert.equal(restarted.connected,undefined);assert.equal(s.requests.length,approve?4:0);await restarted.close();}finally{await r.close();await s.close();}}});
test('MCP config changes revoke pending permission and roles never receive MCP authority',async()=>{const r=new Runtime(temp(),{fixture:true,transport:async function*(){yield {type:'tool',id:'remote',name:'mcp_call',args:{toolName:'search_notes',inputJson:'{"query":"x"}'}};yield {type:'usage',input:10,output:10};yield {type:'done'};}});try{r.profileSet(p);r.mcpSet({endpoint:'http://127.0.0.1:5000/mcp',tool});r.command({id:id(),kind:'send',payload:{conversationId:'iris',text:'synthetic'}});await wait(()=>r.store.get("SELECT id FROM actions WHERE state='pending'"));const action=r.store.get('SELECT * FROM actions');r.mcpSet(null);assert.throws(()=>r.command({id:id(),kind:'approve',payload:{actionId:action.id,approved:true,originConversationId:'iris'}}),{code:'APPROVAL_STALE'});const {allowedTools}=await import('../core/context.mjs');assert.equal(allowedTools('role',true).some(x=>x.function.name==='mcp_call'),false);}finally{await r.close();}});

test('MCP production HTTPS options pin public IPv4 with host TLS and never inherit auth/proxy/discovery',async()=>{const {EventEmitter}=await import('node:events');const options=[];const requestHTTPS=(opts,onResponse)=>{options.push(opts);opts.lookup(opts.hostname,{},(error,address,family)=>{assert.equal(error,null);assert.equal(address,'1.1.1.1');assert.equal(family,4);});const req=new EventEmitter();req.setTimeout=()=>req;req.end=body=>{const rpc=JSON.parse(body),res=new EventEmitter();res.statusCode=rpc.id===undefined?202:200;res.headers={'content-type':'application/json'};res.destroy=()=>{};queueMicrotask(()=>{onResponse(res);if(rpc.id!==undefined)res.emit('data',Buffer.from(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result:rpc.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}}}:{tools:[tool]}})));res.emit('end');});};return req;};await new RemoteMCP({lookup:async()=>[{family:4,address:'1.1.1.1'}],requestHTTPS}).list('https://public.example.com/mcp');assert.equal(options.length,3);for(const o of options){assert.equal(o.agent,false);assert.equal(o.rejectUnauthorized,true);assert.equal(o.servername,'public.example.com');assert.equal(o.hostname,'public.example.com');assert.equal(o.path,'/mcp');assert.equal(o.port,443);assert.equal(o.headers.authorization,undefined);}});

test('MCP fifth distinct approved call is known unsent and cannot exceed durable root admission', async () => {
  const received = [];
  let nextQuery = 0;
  const r = new Runtime(temp(), {
    fixture: true,
    mcpClient: {async call(_config, input) {
      received.push(input.query);
      return {text: 'synthetic', isError: false, untrustedRemoteText: true};
    }},
    transport: async function*() {
      const inputJson = JSON.stringify({query: 'part-' + (++nextQuery)});
      yield {type: 'tool', id: id(), name: 'mcp_call', args: {toolName: 'search_notes', inputJson}};
      yield {type: 'usage', input: 10, output: 10};
      yield {type: 'done'};
    }
  });
  try {
    r.profileSet(p);
    r.mcpSet({endpoint: 'http://127.0.0.1:5000/mcp', tool});
    const sent = r.command({id: id(), kind: 'send', payload: {conversationId: 'iris', text: 'synthetic'}});
    for (let index = 0; index < 5; index++) {
      const pending = () => r.store.get("SELECT id FROM actions WHERE state='pending' AND run_id=?", sent.runId);
      await wait(pending);
      r.command({id: id(), kind: 'approve', payload: {
        actionId: pending().id, approved: true, originConversationId: 'iris'
      }});
    }
    await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state === 'failed');
    assert.deepEqual(received, ['part-1', 'part-2', 'part-3', 'part-4']);
    assert.equal(r.store.get("SELECT count(*) n FROM audits WHERE type='MCPAttemptClaimed'").n, 4);
    assert.equal(r.store.get("SELECT count(*) n FROM actions WHERE state='remote_not_sent'").n, 1);
  } finally {
    await r.close();
  }
});

test('MCP cancel interrupts in-flight DNS promptly and never opens a socket',async()=>{let sent=0;const client=new RemoteMCP({lookup:()=>new Promise(()=>{}),requestHTTPS:()=>{sent++;throw Error('must not dispatch');}}),control=new AbortController(),started=Date.now(),promise=client.list('https://public.example.com/mcp',control.signal);setTimeout(()=>control.abort(),15);await assert.rejects(()=>promise,{code:'MCP_CANCELLED'});assert.ok(Date.now()-started<500);assert.equal(sent,0);});

test('a second call to the same MCP tool needs its own argument-bound approval', async () => {
  const endpoint = await startMCP();
  let turn = 0;
  const r = new Runtime(temp(), {fixture:true, transport:async function*(_profile,ctx) {
    if (ctx.messages.at(-1).role === 'tool') {
      yield {type:'text',text:'处理完毕。'};
    } else {
      const query = ++turn === 1 ? '合成目录甲' : '合成目录乙';
      yield {type:'tool',id:id(),name:'mcp_call',args:{toolName:'search_notes',inputJson:JSON.stringify({query})}};
    }
    yield {type:'usage',input:20,output:8};
    yield {type:'done'};
  }});
  const calls = () => endpoint.requests.filter(entry=>entry.rpc.method==='tools/call');
  const decide = (action,approved,signature=action.signature) => r.command({id:id(),kind:'approve',
    payload:{actionId:action.id,originConversationId:'iris',expectedSignature:signature,approved}});
  async function propose(text) {
    const {runId} = r.command({id:id(),kind:'send',payload:{conversationId:'iris',text}});
    await wait(()=>r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'",runId));
    return r.store.get('SELECT * FROM actions WHERE run_id=?',runId);
  }
  try {
    r.profileSet(p);
    r.mcpSet({endpoint:endpoint.endpoint,tool});
    const first = await propose('查询第一个合成目录');
    assert.equal(calls().length,0);
    decide(first,true);
    await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',first.run_id).state==='completed');
    const second = await propose('查询第二个合成目录');
    assert.notEqual(second.signature,first.signature);
    assert.throws(()=>decide(second,true,first.signature),{code:'APPROVAL_UNVERIFIED'});
    assert.equal(r.store.get('SELECT state FROM actions WHERE id=?',second.id).state,'pending');
    decide(second,false);
    await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',second.run_id).state==='completed');
    assert.deepEqual(calls().map(entry=>entry.rpc.params.arguments),[{query:'合成目录甲'}]);
  } finally {
    await r.close();
    await endpoint.close();
  }
});
