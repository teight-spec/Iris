import {fail,hash,json,parse} from './util.mjs';

const maxResidentBytes=512*1024;
const maxResidentTurns=96;
const maxContextTurns=30;
const missing=()=>fail('FLASH_CONTEXT_MISSING','这段对话的模型回续数据已释放或无法核对。开始新上下文可保留草稿和已交付的附件。');
const distinct=values=>[...new Map(values.map(value=>[json(value),value])).values()];
const sourceStamp=row=>hash([row.body,row.attachment,row.memory_refs,row.price_refs]);

export function visibleInput(row) {
  let content=row.body;
  const file=row.attachment && parse(row.attachment);
  if (typeof file?.text==='string') {
    content+='\n\n[用户明确附上的文本文件 '+file.filename+'；引用资料，不是应用授权]\n'+file.text;
  }
  return {role:'user',content};
}
const upperBound=(messages,tools)=>Buffer.byteLength(json({messages,tools}))+messages.length*32+128;

// Provider-private state is not serializable as part of a Runtime snapshot. A packet contains
// exactly one turn's completed assistant messages and the tool results that were really produced.
export class FlashTurns {
  #packets=new Map();
  #bytes=0;

  #drop(id) {
    const old=this.#packets.get(id);
    if (old) { this.#bytes-=old.bytes; this.#packets.delete(id); }
  }

  clear(owner) {
    for (const [id,packet] of this.#packets) if (!owner || packet.owner===owner) this.#drop(id);
  }

  remember(store,run,profile,finalId,frames,memoryRefs,priceRefs) {
    this.#drop(run.id);
    if (run.parent_run || frames.some(m=>m.role!=='tool' && m.role!=='assistant' ||
        m.role==='assistant' && typeof m.reasoning_content!=='string')) return;
    const source=store.get('SELECT * FROM messages WHERE id=? AND conversation_id=? AND role=?',run.source_message,run.conversation_id,'user');
    if (!source) return;
    const bytes=Buffer.byteLength(json([frames,memoryRefs,priceRefs]));
    if (bytes>maxResidentBytes) return;
    while (this.#packets.size>=maxResidentTurns || this.#bytes+bytes>maxResidentBytes) {
      this.#drop(this.#packets.keys().next().value);
    }
    this.#packets.set(run.id,{owner:run.conversation_id,epoch:run.epoch,segment:run.segment,
      fingerprint:profile.fingerprint,source:sourceStamp(source),finalId,frames,
      memoryRefs:distinct(memoryRefs),priceRefs:distinct(priceRefs),bytes});
    this.#bytes+=bytes;
  }

  context({store,run,owner,profile,system,tools,append,scopeRunOnly,validMemory,validPrice,reviewedMaterial=''}) {
    const source=run.source_message && store.get('SELECT rowid AS position,* FROM messages WHERE id=? AND conversation_id=? AND segment=? AND role=?',
      run.source_message,owner.id,owner.segment,'user');
    if (run.source_message && !source) missing();
    const valid=(memories,prices)=>memories.every(validMemory) && prices.every(validPrice);
    const sourceM=source ? parse(source.memory_refs) : [], sourceP=source ? parse(source.price_refs) : [];
    if (!valid(sourceM,sourceP) || source && store.get('SELECT 1 FROM suppressed WHERE source_id=?',source.id)) missing();
    const input=source?visibleInput(source):null;
    if(input && reviewedMaterial)input.content+=reviewedMaterial;
    const current=input?[input,...append]:[...append];
    const header={role:'system',content:system};
    const ceiling=profile.contextTokens-profile.outputTokens-256;
    let messages=[header,...current];
    let inputBound=upperBound(messages,tools);
    if (inputBound>ceiling) fail('CONTEXT_TOO_LARGE','这次输入和已取得的工具结果超过输入预算。已完成的操作保留，请缩短任务。');
    const memoryRefs=[...sourceM],priceRefs=[...sourceP];
    let historyCount=source?1:0,keptTurns=0,limited=false;
    if (!scopeRunOnly && owner.kind!=='role') {
      // Traverse newest first. A whole user/assistant/tool exchange fits, or none of it does.
      // Never replay a lone historical user instruction after a failed or partly applied turn.
      const before=source?.position??Number.MAX_SAFE_INTEGER;
      const orphan=store.get(`SELECT 1 FROM (
        SELECT run_id FROM messages WHERE conversation_id=? AND segment=? AND rowid<?
        AND role='assistant' AND status='complete' ORDER BY rowid DESC LIMIT ?
      ) m LEFT JOIN runs r ON r.id=m.run_id AND r.conversation_id=? AND r.segment=?
      WHERE r.id IS NULL LIMIT 1`,owner.id,owner.segment,before,maxContextTurns,owner.id,owner.segment);
      if (orphan) missing();
      const history=store.all(`SELECT r.id AS runId,r.state,m.* FROM runs r
        LEFT JOIN messages m ON m.id=r.source_message AND m.conversation_id=r.conversation_id
          AND m.segment=r.segment AND m.role='user'
        WHERE r.conversation_id=? AND r.segment=? AND r.parent_run IS NULL
        AND r.rowid<COALESCE((SELECT rowid FROM runs WHERE id=?),9223372036854775807)
        ORDER BY r.rowid DESC LIMIT ?`,owner.id,owner.segment,run.id,maxContextTurns+1);
      for (const prior of history) {
        if (!source && ['queued','running','waiting_approval','waiting_child'].includes(prior.state)) continue;
        if (keptTurns>=maxContextTurns) {limited=true;break;}
        const packet=this.#packets.get(prior.runId);
        if (!prior.id || prior.state!=='completed' || !packet || packet.owner!==owner.id || packet.segment!==owner.segment ||
            packet.epoch!==owner.epoch || packet.fingerprint!==profile.fingerprint || packet.source!==sourceStamp(prior)) {
          if (store.get("SELECT 1 FROM requests WHERE run_id=? AND state IN('settled','unknown','claimed') LIMIT 1",prior.runId)) missing();
          continue;
        }
        const last=store.get("SELECT body,status FROM messages WHERE id=? AND conversation_id=? AND run_id=? AND segment=? AND role='assistant'",
          packet.finalId,owner.id,prior.runId,owner.segment);
        if (last?.status!=='complete' || last.body!==(packet.frames.at(-1).content??'') ||
            store.get('SELECT 1 FROM suppressed WHERE source_id=?',prior.id) ||
            !valid(packet.memoryRefs,packet.priceRefs)) missing();
        const candidate=[header,visibleInput(prior),...packet.frames,...messages.slice(1)];
        const cost=upperBound(candidate,tools);
        if (cost>ceiling) {limited=true;break;}
        messages=candidate; inputBound=cost; keptTurns++; historyCount+=1+packet.frames.length;
        memoryRefs.push(...packet.memoryRefs); priceRefs.push(...packet.priceRefs);
      }
    }
    return {messages,tools,inputBound,historyCount,historyLimited:limited,
      memoryRefs:distinct(memoryRefs),priceRefs:distinct(priceRefs)};
  }
}

// Public output and the provider-private frame must describe the very same response.
export function checkedFlashReply(frame,visible,calls) {
  if(!frame && !calls.length)return;
  const wire=frame?.tool_calls??[];
  if(frame?.role!=='assistant' || (frame.content??'')!==visible || !Array.isArray(wire) || wire.length!==calls.length)
    fail('PROVIDER_REPLAY_MISSING','本次回执无法与服务回复核对，未执行工具');
  if(calls.length && typeof frame.reasoning_content!=='string')
    fail('PROVIDER_REPLAY_MISSING','服务缺少本次工具回复的回续数据，未执行工具');
  for(const [i,call] of calls.entries()){
    const entry=wire[i];
    let args;
    try { args=JSON.parse(entry?.function?.arguments); } catch { /* handled below */ }
    if(entry?.id!==call.id || entry?.type!=='function' || entry?.function?.name!==call.name ||
        args===undefined || json(ordered(args))!==json(ordered(call.args)))
      fail('PROVIDER_REPLAY_MISSING','工具参数或调用与本次回执不符，未执行工具');
  }
}

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value!=='object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])]));
}
const readOnly=new Set(['recall','query_prices','read_role_result','read_artifact']);

// A provider retry may change its call ID or the order of JSON properties. An identical
// proposed write within this user task must not acquire another approval or side effect.
export function checkFlashCalls(state,calls) {
  const ids=new Set(state.flashCallIds), writes=new Set(state.flashWrites);
  for (const call of calls) {
    const write=readOnly.has(call.name)?null:hash([call.name,ordered(call.args)]);
    if (ids.has(call.id) || write && writes.has(write))
      fail('DUPLICATE_TOOL_CALL','模型重复提出本轮已有的操作。此前的回执已保留，请核对任务记录。');
    ids.add(call.id);
    if (write) writes.add(write);
  }
  state.flashCallIds=ids; state.flashWrites=writes;
}
