import {verifiedProfile} from './provider.mjs';

export const monthlyBudgetMicroCNY=100_000_000;
export const validCount=value=>Number.isSafeInteger(value)&&value>=0;
const decode=value=>{try{return JSON.parse(value);}catch{return null;}};
const profiles=new Map();
function savedProfile(row){
 if(typeof row.profile_snapshot!=='string'||row.profile_snapshot.length>8192)return null;
 const key=JSON.stringify([row.profile_hash,row.profile_snapshot]);
 if(profiles.has(key))return profiles.get(key);
 const raw=decode(row.profile_snapshot);
 const value=raw?.fingerprint===row.profile_hash?verifiedProfile(raw,{fixture:true}):null;
 const result=value??null;
 if(profiles.size>=128)profiles.delete(profiles.keys().next().value);
 profiles.set(key,result);return result;
}
const safeAdd=(left,right)=>validCount(left)&&validCount(right)&&Number.isSafeInteger(left+right)?left+right:null;

/** Saved amounts are estimates in micro-CNY. Endpoint identity never selects a vendor tariff. */
export function requestMeter(row) {
  const profile=savedProfile(row);
  const verified=!!profile;
  let source='unattributed';
  if(verified){
    const url=new URL(profile.endpoint);
    const official=url.protocol==='https:'&&!url.port&&(
      url.hostname==='api.deepseek.com'&&['/chat/completions','/v1/chat/completions'].includes(url.pathname)||
      url.hostname==='api.openai.com'&&url.pathname==='/v1/chat/completions');
    source=profile.local?'local':official?'direct':'custom';
  }
  const rawProfile=decode(row.profile_snapshot);
  const legacy=rawProfile&&typeof rawProfile==='object'&&!Array.isArray(rawProfile)&&Object.keys(rawProfile).length===0;
  const profileDamaged=!verified&&!legacy;
  const measured=row.state==='settled'&&validCount(row.input_tokens)&&validCount(row.output_tokens);
  const expected=verified&&measured?Math.ceil(row.input_tokens*profile.inputPrice+row.output_tokens*profile.outputPrice):null;
  const estimate=measured&&!profileDamaged&&validCount(row.cost)&&(!verified||expected===row.cost)?row.cost:null;
  const envelope=validCount(row.input_bound)&&validCount(row.output_bound);
  const expectedUpper=verified&&envelope?Math.ceil(row.input_bound*profile.inputPrice+row.output_bound*profile.outputPrice):null;
  // A positive saved reservation is evidence even for an old unassigned record. A zero
  // reservation alone cannot prove free service when the price snapshot is missing/broken.
  const originalUpper=validCount(row.upper_cost)&&envelope&&(row.upper_cost>0||verified)?row.upper_cost:null;
  const bounds=[originalUpper,expectedUpper,expected,validCount(row.cost)?row.cost:null].filter(value=>value!==null);
  const conservative=originalUpper!==null||expectedUpper!==null?Math.max(...bounds):null;
  const notSent=row.state==='not_sent';
  const recognized=['settled','reserved','claimed','unknown','not_sent'].includes(row.state);
  const commitment=notSent?0:estimate??conservative;
  const held=notSent||estimate!==null?0:conservative;
  const tokens=notSent?0:measured?safeAdd(row.input_tokens,row.output_tokens):safeAdd(row.input_bound,row.output_bound);
  return {state:row.state,priceSource:source,priceBasis:verified?'saved_user_cny_rates':legacy?'legacy_saved_amount_unattributed':'damaged_price_snapshot',
    input:measured?row.input_tokens:null,output:measured?row.output_tokens:null,estimate,
    commitment,held,tokens,notSent,measurementUnknown:!notSent&&!measured,
    unknownCost:!notSent&&estimate===null,invalid:!recognized||row.state==='settled'&&estimate===null,
    budgetBlocked:!recognized||!notSent&&(commitment===null||tokens===null)};
}

export function projectRequests(rows,{truncated=false}={}) {
  const p={calls:0,tokens:0,committed:0,held:0,measuredInputTokens:0,measuredOutputTokens:0,
    measuredCostEstimate:0,knownCommitted:0,knownHeld:0,knownMeasuredCostEstimate:0,
    knownInputTokens:0,knownOutputTokens:0,unknownCostCount:0,measurementUnknown:0,invalidCount:0,
    measuredRequestCount:0,modelUnknown:0,modelPending:0,modelNotSent:0,unknown:0,budgetBlocked:truncated,truncated,
    heldTokenEstimate:0,priceSources:{direct:0,custom:0,local:0,unattributed:0}};
  for(const row of rows) {
    p.calls++;
    const item=requestMeter(row);
    p.priceSources[item.priceSource]++;
    if(item.notSent)p.modelNotSent++;
    if(['unknown','claimed','reserved'].includes(row.state))p.modelPending++;
    if(row.state==='unknown')p.modelUnknown++;
    if(item.unknownCost)p.unknownCostCount++;
    if(item.measurementUnknown)p.measurementUnknown++;
    if(item.invalid)p.invalidCount++;
    p.budgetBlocked ||= item.budgetBlocked;
    if(!item.notSent&&row.state!=='settled')p.heldTokenEstimate=safeAdd(p.heldTokenEstimate,safeAdd(row.input_bound,row.output_bound));
    for(const [field,value] of [['committed',item.commitment],['held',item.held],['tokens',item.tokens]]) {
      p[field]=safeAdd(p[field],value);
      if(p[field]===null)p.budgetBlocked=true;
    }
    if(item.commitment!==null)p.knownCommitted=safeAdd(p.knownCommitted,item.commitment);
    if(item.held!==null)p.knownHeld=safeAdd(p.knownHeld,item.held);
    if(item.estimate!==null)p.knownMeasuredCostEstimate=safeAdd(p.knownMeasuredCostEstimate,item.estimate);
    if(item.input!==null&&item.output!==null)p.measuredRequestCount++;
    if(item.input!==null)p.knownInputTokens=safeAdd(p.knownInputTokens,item.input);
    if(item.output!==null)p.knownOutputTokens=safeAdd(p.knownOutputTokens,item.output);
  }
  p.measuredCostEstimate=p.unknownCostCount||truncated?null:p.knownMeasuredCostEstimate;
  p.measuredInputTokens=p.knownInputTokens;
  p.measuredOutputTokens=p.knownOutputTokens;
  p.unknown=p.modelUnknown+p.invalidCount;
  if(truncated){p.committed=null;p.held=null;p.tokens=null;}
  if([p.knownCommitted,p.knownHeld,p.knownMeasuredCostEstimate,p.knownInputTokens,p.knownOutputTokens].includes(null))p.budgetBlocked=true;
  return p;
}


// Parse and scope each audit once. Invalid/missing periods cannot be silently excluded
// as another month's free activity. SQLite owns grouping/join memory; JS streams rows.
const speechScope=`WITH speech_parsed AS MATERIALIZED (
 SELECT type,CASE WHEN json_valid(detail) THEN detail ELSE '{}' END AS d
 FROM audits WHERE type IN('DictationClaimed','DictationCompleted')
), speech_fields AS MATERIALIZED (
 SELECT type,d,json_extract(d,'$.period') AS period,json_extract(d,'$.requestId') AS requestId,
  json_extract(d,'$.upperCost') AS amount,json_type(d,'$.upperCost') AS amountType
 FROM speech_parsed
), speech_scope AS MATERIALIZED (
 SELECT *,CASE WHEN typeof(period)='text' AND period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
  AND substr(period,6,2) BETWEEN '01' AND '12' THEN 1 ELSE 0 END AS scopeValid
 FROM speech_fields WHERE CASE WHEN typeof(period)='text' AND period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
  AND substr(period,6,2) BETWEEN '01' AND '12' THEN period=? ELSE 1 END
)`;

function computeUsage(store,{rootIds=null,period=new Date().toISOString().slice(0,7)}={}) {
  const where=rootIds?'root_id IN(SELECT value FROM json_each(?))':'period=?';
  const totals=store.get(`SELECT COUNT(*) calls,COALESCE(SUM(CASE WHEN state='not_sent' THEN 1 ELSE 0 END),0) notSent FROM requests WHERE ${where}`,rootIds?JSON.stringify(rootIds):period);
  // Stream every relevant row, with constant application memory. No whole-month count
  // can independently disable otherwise valid zero-priced local requests.
  const statement=store.db.prepare(`SELECT state,input_tokens,output_tokens,cost,upper_cost,input_bound,output_bound,profile_snapshot,profile_hash
    FROM requests WHERE ${where} ORDER BY rowid`);
  const result=projectRequests(statement.iterate(rootIds?JSON.stringify(rootIds):period));
  if(result.calls!==totals.calls){result.budgetBlocked=true;result.committed=null;result.held=null;result.tokens=null;}
  if(rootIds)return result;
  // Group identities in SQLite rather than retaining an unbounded JS Set. Legacy
  // claims without IDs still carry their positive saved estimate, but cannot be matched
  // to a completion and remain pending. Completion is not a billing receipt.
  const voiceRows=store.db.prepare(speechScope+`, groups AS MATERIALIZED (
    SELECT requestId,count(*) AS n,MAX(amount) AS amount,amountType,MIN(scopeValid) AS scopeValid
    FROM speech_scope WHERE type='DictationClaimed'
    GROUP BY CASE WHEN requestId IS NULL THEN 'legacy:'||d ELSE 'id:'||typeof(requestId)||':'||requestId END
  ), completions AS MATERIALIZED (
    SELECT DISTINCT requestId FROM speech_scope
    WHERE type='DictationCompleted' AND scopeValid=1 AND requestId IS NOT NULL
  ) SELECT g.*,CASE WHEN c.requestId IS NOT NULL THEN 1 ELSE 0 END AS complete
    FROM groups g LEFT JOIN completions c ON c.requestId=g.requestId`);
  let voice=0,voiceInvalid=0,voiceCalls=0,voiceUnknown=0;
  for(const claim of voiceRows.iterate(period)) {
    voiceCalls+=claim.n;
    const identified=typeof claim.requestId==='string'&&claim.requestId.length>0;
    const valid=claim.scopeValid===1&&claim.amountType==='integer'&&validCount(claim.amount)&&(identified||claim.requestId===null&&claim.amount>0);
    if(!valid||identified&&claim.n>1){voiceInvalid+=claim.n;voiceUnknown+=claim.n;continue;}
    voice=safeAdd(voice,claim.amount*claim.n);
    if(!identified||!claim.complete)voiceUnknown+=claim.n;
  }
  // A completion without its claim is not proof of zero cost. Preserve its saved
  // positive upper estimate if available; otherwise it has no safe monetary bound.
  const orphanCompletions=store.db.prepare(speechScope+`, claim_ids AS MATERIALIZED (
    SELECT DISTINCT requestId FROM speech_scope
    WHERE type='DictationClaimed' AND scopeValid=1 AND requestId IS NOT NULL
  ) SELECT c.d AS detail,c.scopeValid FROM speech_scope c LEFT JOIN claim_ids i ON i.requestId=c.requestId
    WHERE c.type='DictationCompleted' AND (i.requestId IS NULL OR c.scopeValid=0)`);
  for(const row of orphanCompletions.iterate(period)) {
    const completion=decode(row.detail);voiceCalls++;
    if(row.scopeValid===1&&validCount(completion?.upperCost)&&completion.upperCost>0)voice=safeAdd(voice,completion.upperCost);
    else{voiceInvalid++;voiceUnknown++;}
  }
  const voiceBlocked=voiceInvalid>0||voice===null;
  result.dictationCalls=voiceCalls;result.dictationUnknown=voiceUnknown;
  result.dictationCostEstimate=voiceBlocked?null:voice;
  result.knownDictationCostEstimate=voice;
  result.dictationHeldEstimate=voiceBlocked?null:voice;
  result.dictationInvalid=voiceInvalid;
  const saved=store.get("SELECT value FROM meta WHERE key='recovery_charge_hold'");
  const hold=saved?decode(saved.value):null;
  const holdInvalid=!!saved&&(!hold||typeof hold.period!=='string'||!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(hold.period)||!validCount(hold.amount));
  result.recoveryHold=holdInvalid?null:hold?.period===period&&validCount(hold.amount)?hold.amount:0;
  result.recoveryHoldInvalid=holdInvalid;
  result.budgetBlocked ||= voiceBlocked||holdInvalid;
  result.invalidCount+=voiceInvalid+(holdInvalid?1:0);
  if(voice!==null){
   result.knownCommitted=safeAdd(result.knownCommitted,voice);
   result.knownHeld=safeAdd(result.knownHeld,voice);
  }
  if(result.recoveryHold!==null){
   result.knownCommitted=safeAdd(result.knownCommitted,result.recoveryHold);
   result.knownHeld=safeAdd(result.knownHeld,result.recoveryHold);
  }
  result.committed=result.budgetBlocked?null:safeAdd(safeAdd(result.committed,voice),result.recoveryHold);
  result.held=result.budgetBlocked?null:safeAdd(safeAdd(result.held,voice),result.recoveryHold);
  result.unknown+=result.dictationUnknown+(result.recoveryHold>0?1:0)+(holdInvalid?1:0);
  if(result.committed===null||result.held===null)result.budgetBlocked=true;
  return result;
}


const projections=new WeakMap();
function stamp(store){return JSON.stringify([store.get('SELECT total_changes() AS n').n,
 store.get('PRAGMA data_version').data_version]);}
/** Reuse only unchanged, non-transactional reads. Transactional admission always rechecks.
 * total_changes catches this connection's writes (including rolled-back writes); data_version
 * catches other SQLite connections. Never cache a projection observed inside a transaction.
 */
export function meterUsage(store,options={}) {
 const period=options.period??new Date().toISOString().slice(0,7);
 const cacheable=store.db.isTransaction===false;
 if(!cacheable)return computeUsage(store,{...options,period});
 const before=stamp(store),key=JSON.stringify([options.rootIds??null,period]);
 let cache=projections.get(store);
 if(cache?.stamp===before&&cache.values.has(key))return structuredClone(cache.values.get(key));
 const result=computeUsage(store,{...options,period}),after=stamp(store);
 if(before!==after){result.budgetBlocked=true;result.committed=null;result.held=null;return result;}
 if(!cache||cache.stamp!==before){cache={stamp:before,values:new Map()};projections.set(store,cache);}
 if(cache.values.size>=32)cache.values.delete(cache.values.keys().next().value);
 cache.values.set(key,structuredClone(result));return result;
}
