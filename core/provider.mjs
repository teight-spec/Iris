import http from 'node:http';
import https from 'node:https';
import {lookup as lookupHost} from 'node:dns/promises';
import {Readable} from 'node:stream';
import {isDeepSeekFlash} from './deepseek-protocol.mjs';
import {publicIPv4} from './mcp.mjs';
import {object,text,integer,fail,hash} from './util.mjs';

const LOOPBACK = /^(?:127(?:\.\d{1,3}){3}|\[::1\]|localhost)$/i;
const profileFields = ['endpoint','model','inputPrice','outputPrice','contextTokens','outputTokens'];

export function endpointInput(raw, {fixture=false, allowLoopback=false}={}) {
 const value=text(raw,2048);
 let url;
 try { url=new URL(value); } catch { fail('ENDPOINT_INVALID','请输入完整的 Chat Completions 地址'); }
 if (url.username || url.password || value.includes('#') || value.includes('?') ||
     /^[a-z]+:\/\/[^/]*@/i.test(value)) {
  fail('ENDPOINT_INVALID','地址中不能包含账号、查询参数或锚点');
 }
 const local=LOOPBACK.test(url.hostname);
 if (local) {
  if (!allowLoopback && !(fixture && url.hostname==='127.0.0.1'))
   fail('ENDPOINT_INVALID','连接本机模型需要先勾选「允许连接本机模型」');
  if (!['http:','https:'].includes(url.protocol))
   fail('ENDPOINT_INVALID','本机模型服务需要使用 HTTP 或 HTTPS');
  if (url.hostname==='localhost') url.hostname='127.0.0.1';
 } else if (url.protocol!=='https:' || url.hostname.endsWith('.') || url.hostname.endsWith('.local') ||
     url.hostname.endsWith('.localhost') || url.hostname.endsWith('.internal') ||
     /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) || url.hostname.includes(':') || !url.hostname.includes('.')) {
  fail('ENDPOINT_INVALID','请选择 HTTPS 域名，或明确允许访问本机回环地址');
 }
 return {url:url.href,local};
}

export function profileInput(p,{fixture=false}={}) {
 object(p,[...profileFields,'allowLoopback','local']);
 for (const key of ['allowLoopback','local'])
  if (p[key]!==undefined && typeof p[key]!=='boolean') fail('INVALID_INPUT','连接范围格式不符');
 const {url,local}=endpointInput(p.endpoint,{fixture,allowLoopback:p.allowLoopback===true});
 if (p.local!==undefined && p.local!==local) fail('INVALID_INPUT','连接范围与地址不符');
 const model=text(p.model,150);
 const contextTokens=integer(p.contextTokens??16000,2048,32000);
 const outputTokens=integer(p.outputTokens??1024,64,4096);
 if (outputTokens>=contextTokens/2) fail('CONTEXT_LIMIT','输出上限应小于上下文的一半');
 for (const cost of [p.inputPrice,p.outputPrice])
  if (typeof cost!=='number' || !Number.isFinite(cost) || cost<0 || cost>10000)
   fail('PRICING_REQUIRED','请填写每百万 token 的人民币估算单价，未知时不发送');
 // Locality is derived from the endpoint. Retain published fingerprints for past requests and staged handoffs.
 const value={endpoint:url,model,inputPrice:p.inputPrice,outputPrice:p.outputPrice,contextTokens,outputTokens};
 if (local && p.allowLoopback===true) value.allowLoopback=true;
 return {...value,local,fingerprint:hash(value)};
}

// This checks a receipt or persisted descriptor. It never connects, resolves, or admits a new endpoint.
export function verifiedProfile(saved,options={}) {
 if (!saved || typeof saved!=='object' || typeof saved.fingerprint!=='string') return null;
 try {
  const {fingerprint,local,allowLoopback,...input}=saved;
  if (allowLoopback!==undefined && allowLoopback!==true) return null;
  if (Object.keys(input).length!==profileFields.length || !profileFields.every(k=>Object.hasOwn(input,k))) return null;
  const checked=profileInput({...input,...(local===undefined?{}:{local}),allowLoopback:allowLoopback===true},options);
  if (profileFields.some(k=>input[k]!==checked[k])) return null;
  const {fingerprint:canonical,...derived}=checked;
  if (fingerprint===canonical || (local===checked.local && hash(derived)===fingerprint)) return checked;
 } catch {}
 return null;
}

function probeFailure(error) {
 if (error?.name==='AbortError' || error?.name==='TimeoutError') return 'timeout';
 const detail=String(error?.cause?.code || error?.code || error?.message || '');
 if (detail==='ENDPOINT_SCOPE') return 'scope';
 if (/ENOTFOUND|EAI_AGAIN/.test(detail)) return 'dns';
 if (/ECONNREFUSED/.test(detail)) return 'refused';
 if (/CERT|TLS|SSL|EPROTO|self.signed/i.test(detail)) return 'tls';
 return 'unreachable';
}

const probeMessages={
 timeout:'地址在 6 秒内没有回应',dns:'找不到这个域名',refused:'地址拒绝连接，服务可能还没有启动',
 tls:'证书或 TLS 握手失败',scope:'地址没有解析到可核验的公网 IPv4，检查未建立连接',
 unreachable:'服务器没有回应',cancelled:'地址检查已取消',
};

async function probeAddress(url,local,signal) {
 if (local) return {address:url.hostname.replace(/^\[|\]$/g,''),family:url.hostname==='[::1]'?6:4};
 let abort;
 try {
  const lookups=[lookupHost(url.hostname,{all:true,family:4})];
  if (signal) {
   lookups.push(new Promise((_,reject)=>{
    abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted) abort();
   }));
  }
  const records=await Promise.race(lookups);
  if (!records.length || records.some(r=>r.family!==4 || !publicIPv4(r.address)))
   fail('ENDPOINT_SCOPE',probeMessages.scope);
  return records[0];
 } finally { if(abort && signal) signal.removeEventListener('abort',abort); }
}

export async function pinnedFetch(rawUrl,{local=false,method='POST',headers={},body,signal}={}) {
 const url=new URL(rawUrl);
 if (local && !LOOPBACK.test(url.hostname))
  fail('ENDPOINT_SCOPE',probeMessages.scope);
 const record=await probeAddress(url,local,signal);
 if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
 const transport=url.protocol==='http:'?http:https;
 const payload=body===undefined||body===null?null:Buffer.isBuffer(body)?body:Buffer.from(String(body),'utf8');
 const reqHeaders={...headers,...(payload!==null?{'content-length':String(payload.byteLength)}:{})};
 return new Promise((resolve,reject)=>{
  const req=transport.request(url,{
   method,signal,agent:false,family:record.family,autoSelectFamily:false,
   lookup:(_name,opts,callback)=>opts.all?callback(null,[record]):callback(null,record.address,record.family),
   headers:reqHeaders,maxHeaderSize:16384,
  },res=>{
   const status=res.statusCode??0;
   if (status>=300 && status<400) {
    res.destroy();
    reject(Object.assign(new Error('服务返回重定向，已拒绝跟随'),{code:'PROVIDER_REDIRECT'}));
    return;
   }
   resolve({ok:status>=200&&status<300,status,body:Readable.toWeb(res)});
  });
  req.once('error',reject);
  if (payload!==null) req.end(payload);
  else req.end();
 });
}

async function probeHeaders(url,local,signal) {
 const record=await probeAddress(url,local,signal);
 signal.throwIfAborted();
 const transport=url.protocol==='http:'?http:https;
 return new Promise((resolve,reject)=>{
  const req=transport.request(url,{
   method:'OPTIONS',signal,agent:false,family:record.family,autoSelectFamily:false,
   lookup:(_name,opts,callback)=>opts.all?callback(null,[record]):callback(null,record.address,record.family),
   headers:{accept:'application/json'},maxHeaderSize:16384,
  },res=>{const status=res.statusCode;res.destroy();resolve(status);});
  req.once('error',reject);
  req.end();
 });
}

export async function probeEndpoint(raw,{fixture=false,allowLoopback=false,fetchImpl,signal}={}) {
 const {url,local}=endpointInput(raw,{fixture,allowLoopback});
 const deadline=AbortSignal.timeout(6000);
 const combined=signal?AbortSignal.any([signal,deadline]):deadline;
 try {
  combined.throwIfAborted();
  let status;
  if (fetchImpl) {
   const response=await fetchImpl(url,{method:'OPTIONS',redirect:'error',signal:combined,headers:{accept:'application/json'}});
   status=response.status;
   await response.body?.cancel();
  } else {
   status=await probeHeaders(new URL(url),local,combined);
  }
  combined.throwIfAborted();
  return {reachable:true,status,local,code:null,message:''};
 } catch(error) {
  const code=signal?.aborted?'cancelled':deadline.aborted?'timeout':probeFailure(error);
  return {reachable:false,status:null,local,code,message:probeMessages[code]};
 }
}

class ProtocolError extends Error {
 constructor(code,message) {
  super(message);
  this.code=code;
 }
}
function protocolFail(code,message) { throw new ProtocolError(code,message); }

const STREAM_BYTES=1024*1024;
const FRAME_BYTES=200000;
const validCount=value=>Number.isSafeInteger(value)&&value>=0;

function usageEvent(value,{deepseek=false}={}) {
 if(!value||typeof value!=='object'||Array.isArray(value)||
    !validCount(value.prompt_tokens)||!validCount(value.completion_tokens))
  protocolFail('PROVIDER_USAGE','服务用量格式无法核验');
 const result={type:'usage',input:value.prompt_tokens,output:value.completion_tokens};
 if(value.total_tokens!==undefined&&value.total_tokens!==result.input+result.output)
  protocolFail('PROVIDER_USAGE','服务用量合计无法核验');
 if(!deepseek)return result;
 const hit=value.prompt_cache_hit_tokens;
 const miss=value.prompt_cache_miss_tokens;
 const detailedHit=value.prompt_tokens_details?.cached_tokens;
 if(hit!==undefined&&(!validCount(hit)||hit>result.input)||
    miss!==undefined&&(!validCount(miss)||miss>result.input)||
    detailedHit!==undefined&&(!validCount(detailedHit)||detailedHit>result.input)||
    hit!==undefined&&detailedHit!==undefined&&hit!==detailedHit)
  protocolFail('PROVIDER_USAGE','服务缓存用量无法核验');
 if(hit!==undefined&&miss!==undefined) {
  if(hit+miss!==result.input)protocolFail('PROVIDER_USAGE','服务缓存用量合计无法核验');
  result.cacheHit=hit;
  result.cacheMiss=miss;
 }
 const reasoning=value.completion_tokens_details?.reasoning_tokens;
 if(reasoning!==undefined) {
  if(!validCount(reasoning)||reasoning>result.output)
   protocolFail('PROVIDER_USAGE','服务推理用量无法核验');
  result.reasoning=reasoning;
 }
 return result;
}

/** Only complete, identity-consistent responses can produce executable tools. */
export async function* parseChatSSE(body,{signal,onProtocolAssistant,deepseek=false,replayRequired=false,requiredModel}={}) {
 const decoder=new TextDecoder('utf-8',{fatal:true});
 const calls=new Map();
 let buffer='',frame=[],frameBytes=0,bytes=0;
 let finish=null,doneMarker=false,responseId=null,responseModel=null;
 let content='',contentBytes=0,contentSeen=false,reasoning='',reasoningBytes=0,reasoningSeen=false,lastUsage=null;
 const checkAbort=()=>{if(signal?.aborted)protocolFail('REQUEST_CANCELLED','请求已取消，未执行工具');};
 function event(value) {
  checkAbort();
  if(doneMarker)protocolFail('PROVIDER_FORMAT','服务在结束标记后继续返回内容');
  if(value==='[DONE]') {
   if(!finish)protocolFail('PROVIDER_INTERRUPTED','响应没有完整结束；未自动重试');
   doneMarker=true;
   return [];
  }
  let data;
  try { data=JSON.parse(value); }
  catch { protocolFail('PROVIDER_FORMAT','服务返回了不可识别的流'); }
  if(!data||typeof data!=='object'||Array.isArray(data))
   protocolFail('PROVIDER_FORMAT','服务返回了不可识别的流');
  if(data.error)protocolFail('PROVIDER_STREAM_ERROR','服务中断了请求');
  for(const [field,previous] of [['id',responseId],['model',responseModel]]) {
   if(data[field]===undefined)continue;
   if(typeof data[field]!=='string'||!data[field]||data[field].length>200||
      previous!==null&&previous!==data[field])
    protocolFail('PROVIDER_IDENTITY','响应身份发生变化，未执行工具');
  }
  responseId=data.id??responseId;
  responseModel=data.model??responseModel;
  if (requiredModel!==undefined && responseModel!==requiredModel)
   protocolFail('PROVIDER_IDENTITY','服务未确认绑定的模型 ID，未接受这段发言');
  const events=[];
  if(data.usage!==undefined&&data.usage!==null) {
   const usage=usageEvent(data.usage,{deepseek});
   if(lastUsage&&JSON.stringify(lastUsage)!==JSON.stringify(usage))
    protocolFail('PROVIDER_USAGE','服务重复返回了不一致的用量');
   if(!lastUsage)events.push(usage);
   lastUsage=usage;
  }
  if(data.choices!==undefined&&!Array.isArray(data.choices))
   protocolFail('PROVIDER_FORMAT','服务选择格式无效');
  const choices=data.choices??[];
  if(choices.length>1)protocolFail('PROVIDER_FORMAT','服务返回了未请求的多个选择');
  for(const choice of choices) {
   if(!choice||typeof choice!=='object'||choice.index!==undefined&&choice.index!==0)
    protocolFail('PROVIDER_FORMAT','服务选择身份无效');
   const delta=choice.delta??{};
   if(!delta||typeof delta!=='object'||Array.isArray(delta)||finish)
    protocolFail('PROVIDER_FORMAT','服务在完成后改变了响应');
   if(delta.role!==undefined&&delta.role!=='assistant')
    protocolFail('PROVIDER_FORMAT','服务返回了无效角色');
   if(delta.function_call!==undefined||deepseek&&(delta.server_tool_calls!==undefined||delta.server_tool_event!==undefined))
    protocolFail('TOOL_FORMAT','服务返回了未支持的工具协议，未执行工具');
   for(const field of deepseek?['content','reasoning_content']:['content']) {
    if(delta[field]!==undefined&&delta[field]!==null&&typeof delta[field]!=='string')
     protocolFail('PROVIDER_FORMAT','服务文本格式无效');
   }
   if(replayRequired&&typeof delta.reasoning_content==='string') {
    reasoningSeen=true;
    reasoningBytes+=Buffer.byteLength(delta.reasoning_content);
    if(reasoningBytes>FRAME_BYTES)protocolFail('STREAM_LIMIT','响应文本超过本轮字节上限');
    reasoning+=delta.reasoning_content;
   }
   if(typeof delta.content==='string') {
    contentSeen=true;
    contentBytes+=Buffer.byteLength(delta.content);
    if(contentBytes>FRAME_BYTES)protocolFail('STREAM_LIMIT','响应文本超过本轮字节上限');
    content+=delta.content;
    events.push({type:'text',text:delta.content});
   }
   if(delta.tool_calls!==undefined&&!Array.isArray(delta.tool_calls))
    protocolFail('TOOL_FORMAT','工具调用格式无效');
   for(const part of delta.tool_calls??[]) {
    if(!part||!Number.isSafeInteger(part.index)||part.index<0||part.index>=16)
     protocolFail('TOOL_LIMIT','服务返回过多工具');
    if(part.type!==undefined&&part.type!=='function')protocolFail('TOOL_FORMAT','工具调用类型无效');
    let call=calls.get(part.index);
    if(!call) {
     if(deepseek&&(typeof part.id!=='string'||!part.id||part.type!=='function'||
        typeof part.function?.name!=='string'||!part.function.name))
      protocolFail('TOOL_FORMAT','工具首个分片缺少身份，未执行工具');
     call={id:'',name:'',args:'',argBytes:0};
     calls.set(part.index,call);
    }
    if(part.id!==undefined) {
     if(typeof part.id!=='string'||!part.id||call.id&&call.id!==part.id)
      protocolFail('TOOL_FORMAT','工具调用身份变化，未执行工具');
     call.id=part.id;
    }
    if(part.function!==undefined&&(!part.function||typeof part.function!=='object'||Array.isArray(part.function)))
     protocolFail('TOOL_FORMAT','工具函数格式无效');
    if(part.function?.name!==undefined) {
     if(typeof part.function.name!=='string'||!part.function.name)
      protocolFail('TOOL_FORMAT','工具名称无效');
     if(deepseek&&call.name&&call.name!==part.function.name)
      protocolFail('TOOL_FORMAT','工具名称变化，未执行工具');
     call.name=deepseek?part.function.name:call.name+part.function.name;
    }
    if(part.function?.arguments!==undefined) {
     if(typeof part.function.arguments!=='string')protocolFail('TOOL_FORMAT','工具参数格式无效');
     call.argBytes+=Buffer.byteLength(part.function.arguments);
     if(call.argBytes>50000)protocolFail('TOOL_LIMIT','工具参数超过限制');
     call.args+=part.function.arguments;
    }
    if(call.name.length>100||call.id.length>200)
     protocolFail('TOOL_LIMIT','工具参数超过限制');
   }
   if(choice.finish_reason!==undefined&&choice.finish_reason!==null) {
    if(!['stop','tool_calls'].includes(choice.finish_reason))
     protocolFail('OUTPUT_INCOMPLETE','输出达到限制或未完整结束，未执行工具');
    finish=choice.finish_reason;
   }
  }
  return events;
 }
 function line(value) {
  if(value==='') {
   const payload=frame.join('\n');
   frame=[];
   frameBytes=0;
   return payload?event(payload):[];
  }
  if(value.startsWith('data:')) {
   const data=value.slice(5).replace(/^ /,'');
   frameBytes+=Buffer.byteLength(data);
   if(frameBytes>FRAME_BYTES)protocolFail('STREAM_LIMIT','响应帧超过上限');
   frame.push(data);
  }
  return [];
 }
 try {
  for await(const chunk of body) {
   checkAbort();
   bytes+=chunk.byteLength;
   if(bytes>STREAM_BYTES)protocolFail('STREAM_LIMIT','响应超过本轮字节上限');
   buffer+=decoder.decode(chunk,{stream:true});
   let newline;
   while((newline=buffer.indexOf('\n'))>=0) {
    const value=buffer.slice(0,newline).replace(/\r$/,'');
    buffer=buffer.slice(newline+1);
    for(const result of line(value))yield result;
   }
   if(Buffer.byteLength(buffer)>FRAME_BYTES)protocolFail('STREAM_LIMIT','响应帧超过上限');
  }
  buffer+=decoder.decode();
 } catch(error) {
  if(signal?.aborted)protocolFail('REQUEST_CANCELLED','请求已取消，未执行工具');
  if(error instanceof ProtocolError)throw error;
  protocolFail('PROVIDER_INTERRUPTED','服务连接中断，未自动重试');
 }
 if(buffer)for(const result of line(buffer.replace(/\r$/,'')))yield result;
 // Require an SSE event boundary; a truncated final data line is not a complete frame.
 if(frame.length||!finish||!doneMarker)protocolFail('PROVIDER_INTERRUPTED','响应没有完整结束；未自动重试');
 if((finish==='tool_calls')!==(calls.size>0))protocolFail('TOOL_FORMAT','工具调用与结束状态不匹配');
 const ordered=[...calls.entries()].sort(([a],[b])=>a-b);
 const validated=[];
 const identities=new Set();
 for(let position=0;position<ordered.length;position++) {
  const [index,call]=ordered[position];
  if(index!==position||!call.id||!call.name||identities.has(call.id))
   protocolFail('TOOL_FORMAT','工具调用缺少身份或顺序无效');
  identities.add(call.id);
  let args;
  try { args=JSON.parse(call.args); }
  catch { protocolFail('TOOL_FORMAT','工具参数不完整，未执行'); }
  if(!args||typeof args!=='object'||Array.isArray(args))
   protocolFail('TOOL_FORMAT','工具参数必须是对象，未执行');
  validated.push({type:'tool',id:call.id,name:call.name,args});
 }
 checkAbort();
 if(replayRequired&&calls.size&&!reasoningSeen)
  protocolFail('PROVIDER_REPLAY_MISSING','服务未提供工具回续所需协议数据，未执行工具');
 if(deepseek&&onProtocolAssistant) {
  const assistant={role:'assistant',content:contentSeen?content:null};
  if(replayRequired&&reasoningSeen)assistant.reasoning_content=reasoning;
  if(ordered.length)assistant.tool_calls=ordered.map(([,call])=>({
   id:call.id,type:'function',function:{name:call.name,arguments:call.args},
  }));
  await onProtocolAssistant(assistant);
 }
 checkAbort();
 for(const call of validated) {
  checkAbort();
  yield call;
 }
 yield {type:'done'};
}

export async function* chatStream(profile,request,{key,signal,fetchImpl,onProtocolAssistant,fixture=false,requiredModel}={}) {
 if (requiredModel!==undefined && (!LOOPBACK.test(new URL(profile.endpoint).hostname) ||
     !profile.local || profile.model!==requiredModel || key || request.tools?.length))
  fail('PROVIDER_IDENTITY','命名模型与本机绑定、权限或凭据不符，未发送');
 const deepseek=isDeepSeekFlash(profile,{fixture});
 if(signal?.aborted)fail('REQUEST_CANCELLED','请求已取消，未执行工具');
 const hasTools=Array.isArray(request.tools)&&request.tools.length>0;
 const replayMessages=Array.isArray(request.messages)?request.messages.filter(message=>
  message&&typeof message==='object'&&Object.hasOwn(message,'reasoning_content')):[];
 // Defense in depth: upper layers bind the replay to its exact receiver/run.
 // An accidentally carried private field must never reach a proxy or a no-tools room.
 if(replayMessages.length) {
  if(!deepseek||!hasTools)
   fail('PROVIDER_REPLAY_RECIPIENT','私有回续数据不属于当前服务或请求类型，未发送');
  if(replayMessages.some(message=>message.role!=='assistant'||typeof message.reasoning_content!=='string'))
   fail('PROVIDER_REPLAY_INVALID','私有回续数据格式无法核验，未发送');
 }
 const payload={model:profile.model,messages:request.messages,max_tokens:profile.outputTokens,
  stream:true,stream_options:{include_usage:true},
  ...(hasTools?{tools:request.tools,tool_choice:'auto'}:{}),
  ...(deepseek?{thinking:{type:'enabled'}}:{}),
 };
 let response;
 try {
  const headers={'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})};
  const body=JSON.stringify(payload);
  response=fetchImpl
   ? await fetchImpl(profile.endpoint,{method:'POST',redirect:'error',signal,headers,body})
   : await pinnedFetch(profile.endpoint,{local:!!profile.local,method:'POST',signal,headers,body});
 } catch(err) {
  if(signal?.aborted)fail('REQUEST_CANCELLED','请求已取消，未执行工具');
  if(err?.code==='ENDPOINT_SCOPE')fail('ENDPOINT_SCOPE',probeMessages.scope);
  fail('PROVIDER_NETWORK','无法连接所选服务，未自动重试');
 }
 if(!response.ok)
  fail(response.status===401?'AUTH_FAILED':response.status===429?'RATE_LIMITED':'PROVIDER_HTTP_'+response.status,
   '服务没有完成请求');
 if(!response.body)fail('PROVIDER_EMPTY','服务没有返回响应流');
 yield* parseChatSSE(response.body,{signal,onProtocolAssistant,deepseek,replayRequired:deepseek&&hasTools,requiredModel});
}
