import {hash} from './util.mjs';
import {profileInput} from './provider.mjs';
import {endpointInput,mcpConfig,inputArguments} from './mcp.mjs';
import {connectionFloor,memoryInConnection,priceInConnection} from './connection-scope.mjs';

const MAX_ROWS=128;
const TEXT_BYTES=16000;
const safeName=value=>typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(value)&&
 !['__proto__','constructor','prototype'].includes(value);
const decode=value=>typeof value==='string'?JSON.parse(value):value;
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value)&&
 [Object.prototype,null].includes(Object.getPrototypeOf(value));

function flatInput(value) {
 if(!plain(value)||Object.keys(value).length>12||Buffer.byteLength(JSON.stringify(value))>4000)
  throw new Error('invalid flat input');
 const entries=Object.entries(value).sort(([left],[right])=>left<right?-1:left>right?1:0);
 for(const [key,item] of entries) {
  if(!safeName(key)||!['string','number','boolean'].includes(typeof item)||
     typeof item==='string'&&item.length>2000||typeof item==='number'&&!Number.isFinite(item))
   throw new Error('invalid flat field');
 }
 return Object.fromEntries(entries);
}

/** Content identity only: never authorizes a retry, recipient or tool invocation. */
export function operationKey(endpoint,tool,input,options={}) {
 const canonicalEndpoint=endpointInput(endpoint,options);
 if(!safeName(tool))throw new Error('invalid tool');
 return hash({endpoint:canonicalEndpoint,tool,input:flatInput(input)});
}

export function remoteIdentity(action,options={}) {
 try {
  if(action?.type!=='mcp_call')return null;
  const args=decode(action.args);
  if(!plain(args)||Object.keys(args).some(key=>
   !['endpoint','toolName','configFingerprint','inputJson','input'].includes(key)))return null;
  if(typeof args.endpoint!=='string'||endpointInput(args.endpoint,options)!==args.endpoint||
     !safeName(args.toolName)||typeof args.configFingerprint!=='string'||
     !/^[a-f0-9]{64}$/.test(args.configFingerprint)||typeof args.inputJson!=='string'||
     Buffer.byteLength(args.inputJson)>4000||hash({type:'mcp_call',args})!==action.signature)return null;
  const input=flatInput(args.input);
  if(hash(input)!==hash(flatInput(JSON.parse(args.inputJson))))return null;
  return {endpoint:args.endpoint,host:new URL(args.endpoint).host,tool:args.toolName,
   configFingerprint:args.configFingerprint,operationKey:operationKey(args.endpoint,args.toolName,input,options)};
 } catch { return null; }
}

function auditRows(store,runId,type) {
 const rows=store.all('SELECT rowid AS sequence,* FROM audits WHERE run_id=? AND type=? ORDER BY rowid LIMIT ?',
  runId,type,MAX_ROWS+1);
 if(rows.length>MAX_ROWS)throw new Error('ambiguous audit window');
 return rows.map(row=>({...row,detail:decode(row.detail)}));
}

function checkedProfile(value,options) {
 if(!plain(value)||typeof value.fingerprint!=='string')return null;
 const {fingerprint,...input}=value;
 const checked=profileInput(input,options);
 return checked.fingerprint===fingerprint?checked:null;
}

function requestForProposal(store,run,action,options) {
 const proposals=auditRows(store,run.id,'ActionProposed').filter(row=>row.detail?.actionId===action.id);
 if(proposals.length!==1)return null;
 const proposal=proposals[0];
 if(proposal.detail.type!==action.type)return null;
 if(Object.hasOwn(proposal.detail,'requestId')&&
    (typeof proposal.detail.requestId!=='string'||!proposal.detail.requestId))return null;
 const allCompletions=auditRows(store,run.id,'ResponseCompleted');
 const completions=allCompletions.filter(row=>row.sequence<proposal.sequence);
 const completion=proposal.detail.requestId?
  completions.filter(row=>row.detail.requestId===proposal.detail.requestId):completions.slice(-1);
 if(completion.length!==1)return null;
 // Any intervening model response makes an explicit older request binding suspect.
 if(completions.at(-1)?.sequence!==completion[0].sequence)return null;
 const requestId=completion[0].detail.requestId;
 if(typeof requestId!=='string'||allCompletions.filter(row=>row.detail.requestId===requestId).length!==1)return null;
 const request=store.get('SELECT * FROM requests WHERE id=? AND run_id=?',requestId,run.id);
 if(!request||!['settled','unknown'].includes(request.state))return null;
 const profile=checkedProfile(decode(request.profile_snapshot),options);
 if(!profile||profile.fingerprint!==request.profile_hash)return null;
 const claimed=auditRows(store,run.id,'RequestClaimed').filter(row=>row.detail?.requestId===requestId);
 const assembled=auditRows(store,run.id,'ContextAssembled').filter(row=>row.detail?.requestId===requestId);
 if(claimed.length!==1||assembled.length!==1||
    assembled[0].detail.profileFingerprint!==profile.fingerprint||
    claimed[0].sequence>=completion[0].sequence||assembled[0].sequence>=claimed[0].sequence)return null;
 const assistants=store.all(`SELECT * FROM messages WHERE run_id=? AND conversation_id=?
  AND request_id=? AND role='assistant' AND status IN('complete','tool_call') LIMIT 2`,
  run.id,run.conversation_id,requestId);
 if(assistants.length!==1)return null;
 return {request,profile,assistant:assistants[0],proposalSequence:proposal.sequence};
}

function availableDependencies(store,run,assistant) {
 const messages=[assistant,store.get('SELECT * FROM messages WHERE id=? AND conversation_id=?',
  run.source_message,run.conversation_id)];
 if(messages.some(message=>!message))return false;
 const inherited=store.get('SELECT value FROM meta WHERE key=?','run_inputs:'+run.id);
 const packet=inherited?decode(inherited.value):{};
 if(!plain(packet)||['memoryRefs','priceRefs','sourceRefs'].some(key=>
  packet[key]!==undefined&&(!Array.isArray(packet[key])||packet[key].length>128)))return false;
 const memoryRefs=[...(packet.memoryRefs??[])];
 const priceRefs=[...(packet.priceRefs??[])];
 for(const message of messages) {
  memoryRefs.push(...decode(message.memory_refs));
  priceRefs.push(...decode(message.price_refs));
 }
 if(memoryRefs.length>128||priceRefs.length>128)return false;
 for(const ref of memoryRefs) {
  if(!ref||typeof ref.id!=='string'||!Number.isSafeInteger(ref.revision))return false;
  const memory=store.get('SELECT * FROM memories WHERE id=?',ref.id);
  const source=memory&&store.get('SELECT body FROM messages WHERE id=? AND conversation_id=?',
   memory.source_id,memory.owner);
  if(!memory||memory.owner!==run.conversation_id||memory.state!=='active'||
     memory.revision!==ref.revision||!source||hash(source.body)!==memory.source_hash||
     !memoryInConnection(store,memory,run))return false;
 }
 for(const ref of priceRefs) {
  if(!ref||typeof ref.id!=='string'||!Number.isSafeInteger(ref.revision))return false;
  const price=store.get('SELECT * FROM prices WHERE id=?',ref.id);
  if(!price||price.state!=='active'||price.revision!==ref.revision||!priceInConnection(store,price,run))return false;
 }
 for(const ref of packet.sourceRefs??[]) {
  if(!ref||typeof ref.id!=='string'||typeof ref.hash!=='string')return false;
  const source=store.get('SELECT * FROM messages WHERE id=?',ref.id);
  if(!source||source.conversation_id!==run.conversation_id||
     source.segment<connectionFloor(store,source.conversation_id)||
     hash({body:source.body,attachment:source.attachment?decode(source.attachment):null})!==ref.hash)return false;
 }
 return true;
}

function canDisclose(store,run,action,identity,profile,options,claimSequence) {
 const owner=store.conversation(run.conversation_id);
 if(owner.kind!=='main'||run.segment!==owner.segment||run.segment<connectionFloor(store,owner.id))return false;
 const source=store.get('SELECT * FROM messages WHERE id=? AND conversation_id=?',run.source_message,owner.id);
 if(!source||source.role!=='user'||source.segment!==run.segment)return false;
 const current=checkedProfile(profile,options);
 const saved=store.get("SELECT value FROM meta WHERE key='profile'");
 const persisted=saved&&checkedProfile(decode(saved.value),options);
 const proposed=requestForProposal(store,run,action,options);
 if(!current||!persisted||!proposed||current.fingerprint!==persisted.fingerprint||
    current.fingerprint!==proposed.profile.fingerprint||proposed.assistant.segment!==run.segment||
    proposed.proposalSequence>=claimSequence)return false;
 const configRow=store.get("SELECT value FROM meta WHERE key='mcp_config'");
 if(!configRow)return false;
 const storedConfig=decode(configRow.value);
 const config=mcpConfig({endpoint:storedConfig.endpoint,tool:storedConfig.tool},options);
 if(config.fingerprint!==storedConfig.fingerprint||config.fingerprint!==identity.configFingerprint||
    config.endpoint!==identity.endpoint||config.tool.name!==identity.tool)return false;
 const args=decode(action.args);
 inputArguments(config.tool,args.input);
 return availableDependencies(store,run,proposed.assistant);
}

/** Verified original text is optional. Unknown, stale or ambiguous evidence never gains text. */
export function remoteReceipt(store,action,profile,options={}) {
 const identity=remoteIdentity(action,options);
 const base={id:typeof action?.id==='string'?action.id:'',tool:identity?.tool??'远程工具',
  ...(identity?{host:identity.host}:{}),state:'unverified'};
 if(!identity)return base;
 try {
  const persisted=store.get('SELECT * FROM actions WHERE id=?',action.id);
  if(!persisted||['run_id','conversation_id','type','state','epoch','signature']
     .some(key=>persisted[key]!==action[key])||
     hash(decode(persisted.args))!==hash(decode(action.args))||
     hash(decode(persisted.result))!==hash(decode(action.result)))return base;
  const run=store.get('SELECT * FROM runs WHERE id=?',action.run_id);
  if(!run||run.conversation_id!==action.conversation_id||run.epoch!==action.epoch)return base;
  const claims=auditRows(store,run.id,'MCPAttemptClaimed').filter(row=>row.detail?.actionId===action.id);
  const dispatches=auditRows(store,run.id,'MCPDispatchClaimed').filter(row=>row.detail?.actionId===action.id);
  const preparing=claims.length===1&&claims[0].detail.phase==='preparing'&&
   claims[0].detail.rootId===run.root_id&&claims[0].detail.endpoint===identity.endpoint&&
   claims[0].detail.tool===identity.tool;
  const notDispatched=preparing&&dispatches.length===0;
  if(action.state==='remote_preparing'&&!notDispatched)return base;
  if(['remote_claimed','remote_unknown'].includes(action.state))return {...base,state:'unknown'};
  if(['pending','revoked','approved_remote','remote_preparing','remote_not_sent'].includes(action.state))
   return claims.length&&!notDispatched||dispatches.length?base:{...base,state:'not_sent'};
  const result=decode(action.result);
  if(action.state==='denied') {
   const denied=auditRows(store,run.id,'ActionDenied').filter(row=>row.detail?.actionId===action.id&&
    row.detail.type==='mcp_call'&&row.detail.signature===action.signature);
   return !claims.length&&denied.length===1&&result?.denied===true?{...base,state:'denied'}:base;
  }
  if(action.state!=='approved'||claims.length!==1||
     claims[0].detail.rootId!==run.root_id||claims[0].detail.endpoint!==identity.endpoint||
     claims[0].detail.tool!==identity.tool)return base;
  if(!plain(result)||typeof result.text!=='string'||Buffer.byteLength(result.text)>TEXT_BYTES||
     typeof result.isError!=='boolean'||result.untrustedRemoteText!==true||
     result.endpoint!==identity.endpoint||result.tool!==identity.tool)return base;
  const returns=auditRows(store,run.id,'MCPReturned').filter(row=>row.detail?.actionId===action.id);
  if(returns.length!==1||returns[0].sequence<=claims[0].sequence)return base;
  if(preparing&&(dispatches.length!==1||dispatches[0].sequence<=claims[0].sequence||
     dispatches[0].sequence>=returns[0].sequence||dispatches[0].detail.rootId!==run.root_id||
     dispatches[0].detail.endpoint!==identity.endpoint||dispatches[0].detail.tool!==identity.tool))return base;
  if(!preparing&&dispatches.length)return base;
  const returned=returns[0];
  const bound=Object.hasOwn(returned.detail,'messageId')||Object.hasOwn(returned.detail,'resultHash');
  if(bound&&(typeof returned.detail.messageId!=='string'||!returned.detail.messageId||
     typeof returned.detail.resultHash!=='string'))return base;
  if(returned.detail.resultHash!==undefined&&returned.detail.resultHash!==hash(result))return base;
  const candidates=store.all(`SELECT * FROM messages WHERE run_id=? AND conversation_id=?
   AND role='system' AND status='complete' AND attachment IS NOT NULL ORDER BY rowid LIMIT ?`,
   run.id,run.conversation_id,MAX_ROWS+1);
  if(candidates.length>MAX_ROWS)return base;
  const matching=candidates.filter(message=>{
   const attachment=decode(message.attachment);
   return attachment?.type==='mcp_result'&&attachment.endpoint===identity.endpoint&&
    attachment.tool===identity.tool&&attachment.text===result.text&&attachment.isError===result.isError&&
    attachment.untrusted===true&&message.segment===run.segment&&
    (bound?attachment.actionId===action.id:attachment.actionId===undefined||attachment.actionId===action.id)&&
    (returned.detail.messageId===undefined||returned.detail.messageId===message.id);
  });
  if(matching.length!==1)return base;
  // Older records have no messageId/actionId binding: identical receipts across actions
  // are ambiguous even if each action happens to have the same endpoint/tool/result.
  if(returned.detail.messageId===undefined) {
   const possible=store.all(`SELECT id,result FROM actions WHERE run_id=? AND conversation_id=?
    AND type='mcp_call' AND state='approved' LIMIT ?`,run.id,run.conversation_id,MAX_ROWS+1);
   if(possible.length>MAX_ROWS||possible.filter(candidate=>{
    try { return hash(decode(candidate.result))===hash(result); } catch { return false; }
   }).length!==1)return base;
  }
  const receipt={...base,state:result.isError?'error':'returned'};
  if(canDisclose(store,run,action,identity,profile,options,claims[0].sequence))receipt.text=result.text;
  return receipt;
 } catch { return base; }
}
