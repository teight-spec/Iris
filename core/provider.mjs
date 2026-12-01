import {isDeepSeekFlash} from './deepseek-protocol.mjs';
import {object,text,integer,fail,hash} from './util.mjs';
const LOOPBACK=/^(?:127(?:\.\d{1,3}){3}|\[::1\]|localhost)$/i;
// A connection either leaves this Mac or it does not. `local` is the single fact the
// rest of the app reads: local-only rooms, receipts and copy all key off it, so it is
// derived here and fingerprinted with the address rather than guessed elsewhere.
export function endpointInput(raw,{fixture=false,allowLoopback=false}={}){const url=new URL(text(raw,2048));if(url.username||url.password||url.hash||url.search)fail('ENDPOINT_INVALID','需要完整的 Chat Completions 地址，不能带账号、查询参数或锚点');const local=LOOPBACK.test(url.hostname),fixtureLocal=fixture&&url.hostname==='127.0.0.1';if(local){if(!allowLoopback&&!fixtureLocal)fail('ENDPOINT_INVALID','连接本机模型需要先勾选「本机模型」；Iris 不会默认访问回环地址');if(url.protocol!=='http:'&&url.protocol!=='https:')fail('ENDPOINT_INVALID','本机模型服务需要使用 http 或 https');}else{if(url.protocol!=='https:'&&!fixtureLocal)fail('ENDPOINT_INVALID','需要完整 HTTPS Chat Completions 地址');
// Opting into this Mac is not opting into the LAN: private ranges, .local names and
// raw addresses stay rejected unless they are literal loopback.
if(!fixture&&(url.hostname.endsWith('.local')||/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)||url.hostname.includes(':')))fail('ENDPOINT_INVALID','只支持公网 HTTPS 域名，或勾选「本机模型」后的回环地址');}return {url:url.href,local};}
// A connection either leaves this Mac or it does not. `local` is the single fact the
// rest of the app reads: local-only rooms, receipts and copy all key off it, so it is
// derived here and fingerprinted with the address rather than guessed elsewhere.
export function profileInput(p,{fixture=false}={}){object(p,['endpoint','model','inputPrice','outputPrice','contextTokens','outputTokens','allowLoopback','local']);if(p.allowLoopback!==undefined&&typeof p.allowLoopback!=='boolean')fail('INVALID_INPUT','请选择明确的开关值');if(p.local!==undefined&&typeof p.local!=='boolean')fail('INVALID_INPUT','本机标记格式不符');const {url,local}=endpointInput(p.endpoint,{fixture,allowLoopback:p.allowLoopback===true});const model=text(p.model,150),contextTokens=integer(p.contextTokens??16000,2048,32000),outputTokens=integer(p.outputTokens??1024,64,4096);if(outputTokens>=contextTokens/2)fail('CONTEXT_LIMIT','输出上限应小于上下文的一半');for(const n of [p.inputPrice,p.outputPrice])if(typeof n!=='number'||!Number.isFinite(n)||n<0||n>10000)fail('PRICING_REQUIRED','请填写每百万 token 的人民币估算单价，未知时不发送');const value={endpoint:url,model,inputPrice:p.inputPrice,outputPrice:p.outputPrice,contextTokens,outputTokens,local};return {...value,fingerprint:hash(value)};}
function probeFailure(error){if(error?.name==='AbortError')return 'timeout';const detail=String(error?.cause?.code||error?.code||error?.message||'');if(/ENOTFOUND|EAI_AGAIN/.test(detail))return 'dns';if(/ECONNREFUSED/.test(detail))return 'refused';if(/CERT|TLS|SSL|EPROTO|self.signed/i.test(detail))return 'tls';return 'unreachable';}
function probeMessage(code){return ({timeout:'地址在 6 秒内没有回应',dns:'找不到这个域名',refused:'地址拒绝连接，本机模型服务可能还没有启动',tls:'证书或 TLS 握手失败',unreachable:'服务器没有回应'})[code]||'这一项没有完成';}
// Reachability only. No prompt, no key, no message body: an answer of any status
// proves DNS and TLS worked. Model id and tool support still need one real,
// approved request, and this check never pretends otherwise.
export async function probeEndpoint(raw,{fixture=false,allowLoopback=false,fetchImpl=fetch}={}){const {url,local}=endpointInput(raw,{fixture,allowLoopback});const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);try{const response=await fetchImpl(url,{method:'OPTIONS',redirect:'error',signal:controller.signal,headers:{accept:'application/json'}});return {reachable:true,status:response.status,local,code:null,message:''};}catch(error){const code=probeFailure(error);return {reachable:false,status:null,local,code,message:probeMessage(code)};}finally{clearTimeout(timer);}}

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
export async function* parseChatSSE(body,{signal,onProtocolAssistant,deepseek=false,replayRequired=false}={}) {
 const decoder=new TextDecoder('utf-8',{fatal:true});
 const calls=new Map();
 let buffer='',frame=[],frameBytes=0,bytes=0;
 let finish=null,doneMarker=false,responseId=null,responseModel=null;
 let content='',contentSeen=false,reasoning='',reasoningSeen=false,lastUsage=null;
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
    reasoning+=delta.reasoning_content;
   }
   if(typeof delta.content==='string') {
    contentSeen=true;
    content+=delta.content;
    events.push({type:'text',text:delta.content});
   }
   if(Buffer.byteLength(content)>FRAME_BYTES||Buffer.byteLength(reasoning)>FRAME_BYTES)
    protocolFail('STREAM_LIMIT','响应文本超过本轮字节上限');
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
     call={id:'',name:'',args:''};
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
     call.args+=part.function.arguments;
    }
    if(Buffer.byteLength(call.args)>50000||call.name.length>100||call.id.length>200)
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

export async function* chatStream(profile,request,{key,signal,fetchImpl=fetch,onProtocolAssistant,fixture=false}={}) {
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
  response=await fetchImpl(profile.endpoint,{method:'POST',redirect:'error',signal,
   headers:{'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},
   body:JSON.stringify(payload),
  });
 } catch {
  if(signal?.aborted)fail('REQUEST_CANCELLED','请求已取消，未执行工具');
  fail('PROVIDER_NETWORK','无法连接所选服务，未自动重试');
 }
 if(!response.ok)
  fail(response.status===401?'AUTH_FAILED':response.status===429?'RATE_LIMITED':'PROVIDER_HTTP_'+response.status,
   '服务没有完成请求');
 if(!response.body)fail('PROVIDER_EMPTY','服务没有返回响应流');
 yield* parseChatSSE(response.body,{signal,onProtocolAssistant,deepseek,replayRequired:deepseek&&hasTools});
}
