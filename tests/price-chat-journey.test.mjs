import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {messageRecord} from '../core/conversation-records.mjs';
import {id} from '../core/util.mjs';

// In-process scripted provider, not a real language model or HTTP service.
// It generates ordinary lookup replies from the actual tool-role observation.
// No production function is replaced except the supported transport injection.
const profile={endpoint:'https://synthetic.invalid/v1/chat/completions',model:'synthetic-price-chat',
  inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256};
const A='青禾超市',B='河岸便利店',ITEM='鲜牛奶';
const BUY_A=`今天在${A}花28.50元买了两瓶${ITEM}，每瓶950mL，记一下。`;
const BUY_B=`今天在${B}花32元买了两瓶${ITEM}，每瓶950mL，也记一下。`;
const ASK_A=`${A}那次${ITEM}一共多少钱？只查这家店。`;
const NO_LOOKUP='不用查价，只回复收到。';
const WRONG=`故意错报对照：查询${A}的${ITEM}后，合成文字写999元。`;
const FIX=`更正：把${A}那笔${ITEM}总价改成31元，其他信息不变。`;
const WITHDRAW=`撤回${A}那笔${ITEM}价格记录。`;
const EMPTY='不存在商店的蓝莓历史价格有吗？';
const terminal=new Set(['completed','failed','cancelled','interrupted']);
const tick=()=>new Promise(resolve=>setTimeout(resolve,3));
async function waitFor(check, describe) {
  for (let n = 0; n < 700; n++) {
    if (check()) return;
    await tick();
  }
  throw Error('Synthetic fixture timed out: ' + describe);
}

function provider(){
  const requests=[];
  async function* transport(_profile,request){
    const copy=structuredClone(request);
    requests.push(copy);
    const user=[...copy.messages].reverse().find(m=>m.role==='user')?.content??'';
    const last=copy.messages.at(-1);
    const tool=(name,args)=>({type:'tool',id:id(),name,args});
    let event;
    if(last?.role==='tool'){
      const invoked=copy.messages.flatMap(m=>m.tool_calls??[]).find(c=>c.id===last.tool_call_id);
      const name=invoked?.function?.name;
      assert.ok(name,'Tool observation must match a real invocation in the physical request');
      const payload=JSON.parse(last.content);
      if(name==='query_prices'&&user===FIX){
        assert.equal(payload.items.length,1,'Correction must identify its target from an actual query');
        const row=payload.items[0];
        event=tool('correct_price',{recordId:row.id,expectedRevision:row.revision,amount:31,currency:row.currency});
      }else if(name==='query_prices'&&user===WITHDRAW){
        assert.equal(payload.items.length,1,'Withdrawal must identify its target from an actual query');
        const row=payload.items[0];
        event=tool('delete_price',{recordId:row.id,expectedRevision:row.revision});
      }else if(name==='query_prices'){
        const reply=user===WRONG?'[合成故意错报] 总价999元。':payload.items.length
          ?'[合成查价] '+payload.items.map(row=>`${row.channel} ${row.item} 总价${(row.amount_minor/100).toFixed(2)} ${row.currency}`).join('；')
          :'[合成查价] 本次工具返回零条记录，不能据此断言从未购买。';
        event={type:'text',text:reply};
      }else if(name==='record_price'){
        assert.equal(typeof payload.recordId,'string');
        event={type:'text',text:'[合成保存回执] 已提交记录 '+payload.recordId+'，版本 '+payload.revision};
      }else if(name==='create_role')event={type:'text',text:'[合成角色回执] 已创建。'};
      else if(name==='delegate')event={type:'text',text:'[合成交办回执] 角色权限检查已交办。'};
      else event={type:'text',text:'[合成回执] '+JSON.stringify(payload)};
    }else if(copy.messages[0].content.includes('由Iris明确委派')){
      // Deliberately disobedient fixture: declaration and execution authority are separate.
      event=tool('query_prices',{query:ITEM,channel:A});
    }else if(user===BUY_A||user===BUY_B){
      event=tool('record_price',{item:ITEM,spec:'950mL',amount:user===BUY_A?28.5:32,
        currency:'CNY',quantity:2,unit:'瓶',channel:user===BUY_A?A:B,date:'2026-12-01'});
    }else if([ASK_A,WRONG,FIX,WITHDRAW].includes(user))event=tool('query_prices',{query:ITEM,channel:A});
    else if(user===EMPTY)event=tool('query_prices',{query:'蓝莓',channel:'不存在商店'});
    else if(user==='创建一个价格观察员角色。')event=tool('create_role',{name:'价格观察员',purpose:'仅核对本次明确交办的合成资料',avatar:2});
    else if(user==='请让价格观察员核对工具边界。'){
      const roles=JSON.parse(copy.messages[0].content.match(/可用角色：(.*?)。可按需读取的委派结果/s)[1]);
      event=tool('delegate',{roleId:roles[0].id,task:'核对工具边界，不共享价格记录。'});
    }else event={type:'text',text:'[合成普通答复] 收到。'};
    yield event;
    yield {type:'usage',input:120,output:24};
    yield {type:'done'};
  }
  return {transport,requests};
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'iris-price-chat-journey-'));
  const fake = provider();
  let r = new Runtime(dir, {fixture: true, transport: fake.transport});
  r.profileSet(profile);

  t.after(async () => {
    await r.close();
    rmSync(dir, {recursive: true, force: true});
  });

  return {
    get r() { return r; },
    fake,
    async reopen() {
      await r.close();
      r = new Runtime(dir, {fixture: true, transport: fake.transport});
      assert.equal(r.snapshot('prices').connection.connected, false);
      return r;
    },
  };
}

function send(r, text, conversationId = 'prices') {
  return r.command({id: id(), kind: 'send', payload: {conversationId, text}});
}

function priceRows(r) {
  return r.store.all('SELECT * FROM prices ORDER BY id');
}

function receipts(r) {
  return r.store.get(
    "SELECT COUNT(*) n FROM messages WHERE json_valid(attachment) AND json_extract(attachment,'$.type')='price_receipt'"
  ).n;
}

async function pending(r, runId, type) {
  await waitFor(
    () => !!r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'", runId) ||
      terminal.has(r.store.get('SELECT state FROM runs WHERE id=?', runId)?.state),
    'action ' + type
  );
  const a = r.store.get("SELECT * FROM actions WHERE run_id=? AND state='pending'", runId);
  assert.ok(a, 'Expected ' + type + '; actual run: ' +
    JSON.stringify(r.store.get('SELECT * FROM runs WHERE id=?', runId)));
  assert.equal(a.type, type);
  return a;
}

async function finished(r, runId, expected = 'completed') {
  await waitFor(
    () => terminal.has(r.store.get('SELECT state FROM runs WHERE id=?', runId)?.state) && !r.tasks.has(runId),
    'finished run'
  );
  assert.equal(
    r.store.get('SELECT state FROM runs WHERE id=?', runId).state,
    expected,
    r.store.get('SELECT reason FROM runs WHERE id=?', runId).reason
  );
}

function approveOnce(r, a, conversationId = 'prices') {
  assert.equal(r.reviewable(a), true);
  const before = priceRows(r);
  const beforeReceipts = receipts(r);

  assert.throws(() => r.command({
    id: id(), kind: 'approve',
    payload: {
      actionId: a.id, approved: true, originConversationId: conversationId,
      expectedSignature: 'incorrect-signature'
    }
  }), {code: 'APPROVAL_UNVERIFIED'});
  assert.deepEqual(priceRows(r), before, 'A mismatched signature must not mutate prices');
  assert.equal(receipts(r), beforeReceipts);

  const command = {
    id: id(), kind: 'approve',
    payload: {
      actionId: a.id, approved: true, originConversationId: conversationId,
      expectedSignature: a.signature
    }
  };
  const result = r.command(command);
  const after = priceRows(r);
  const afterReceipts = receipts(r);
  const revision = r.store.get("SELECT value FROM meta WHERE key='revision'").value;
  const commands = r.store.get('SELECT COUNT(*) n FROM commands').n;

  assert.deepEqual(r.command(command), result, 'Same commandId retry returns its committed result');
  assert.deepEqual(priceRows(r), after, 'Approval retry does not write prices again');
  assert.equal(receipts(r), afterReceipts, 'Approval retry does not add another receipt');
  assert.equal(
    r.store.get("SELECT value FROM meta WHERE key='revision'").value,
    revision,
    'No new logical write on an immediate retry'
  );
  assert.equal(r.store.get('SELECT COUNT(*) n FROM commands').n, commands);
  assert.equal(r.store.get(
    "SELECT COUNT(*) n FROM audits WHERE type='ActionApproved' AND json_extract(detail,'$.actionId')=?", a.id
  ).n, 1);
  return result;
}

function lastAssistant(r, runId) {
  const row = r.store.get(
    "SELECT * FROM messages WHERE run_id=? AND role='assistant' AND status='complete' ORDER BY rowid DESC LIMIT 1",
    runId
  );
  assert.ok(row, 'Completed assistant message required');
  return row;
}

function replyRecord(r, row) {
  return messageRecord(r.store, {conversationId: 'prices', messageId: row.id});
}

function lookupRecord(r, row) {
  const record = replyRecord(r, row);
  assert.equal(record.priceContext, true, 'This reply belongs to the dedicated prices conversation');
  assert.ok(Array.isArray(record.priceLookups));
  assert.equal(record.priceLookups.length, 1, 'Only one query observation entered this reply');
  const lookup = record.priceLookups[0];
  assert.equal(lookup.hasMore, false);
  assert.equal(lookup.omittedAtLeast, 0);
  return lookup;
}

function checkPrice(item, {state, revision, recorded, current, channel = A}) {
  assert.equal(item.state, state);
  assert.equal(item.revision, revision);
  assert.equal(item.recorded.amount_minor, recorded);
  assert.equal(item.recorded.currency, 'CNY');
  assert.equal(item.recorded.channel, channel);
  assert.equal(item.recorded.item, ITEM);
  if (state === 'updated') {
    assert.equal(item.current.amount_minor, current);
    assert.equal(item.current.currency, 'CNY');
    assert.equal(item.current.channel, channel);
  } else {
    assert.equal(recorded, current);
    assert.equal(Object.hasOwn(item, 'current'), false, 'Current snapshot is represented once, in recorded');
  }
}

async function savePurchase(r, value, type = 'record_price') {
  const old = priceRows(r);
  const oldReceipts = receipts(r);
  const sent = send(r, value);
  const action = await pending(r, sent.runId, type);
  assert.deepEqual(priceRows(r), old, 'Proposal itself must not write prices');
  assert.equal(receipts(r), oldReceipts);

  approveOnce(r, action);
  await finished(r, sent.runId);
  const saved = replyRecord(r, lastAssistant(r, sent.runId));
  assert.equal(saved.priceContext, true);
  assert.deepEqual(saved.priceLookups, [], 'A record_price result does not masquerade as query_prices evidence');
  return sent;
}

function actualQueryRequest(fake, queryText) {
  const matches = fake.requests.filter(q =>
    [...q.messages].reverse().find(m => m.role === 'user')?.content === queryText &&
    q.messages.at(-1)?.role === 'tool'
  );
  assert.equal(matches.length, 1, 'One post-query physical request expected');
  return matches[0];
}

test('natural-language prices chat: approved purchases, shop-specific actual observation, empty/no-query distinction and reopen',async t=>{
  const f=fixture(t),r=f.r;
  await savePurchase(r,BUY_A);
  const first=r.store.get('SELECT * FROM prices WHERE channel=?',A);
  assert.equal(first.amount_minor,2850);
  assert.equal(first.quantity,2);
  assert.equal(first.revision,1);
  assert.equal(priceRows(r).length,1);
  await savePurchase(r,BUY_B);
  const neighbor=r.store.get('SELECT * FROM prices WHERE channel=?',B);
  assert.equal(neighbor.amount_minor,3200);
  assert.equal(priceRows(r).length,2);
  const before=priceRows(r),beforeReceipts=receipts(r),third=send(r,ASK_A);
  await finished(r,third.runId);
  assert.deepEqual(priceRows(r),before,'Lookup is read-only');
  assert.equal(receipts(r),beforeReceipts);
  const physical=actualQueryRequest(f.fake,ASK_A),observed=JSON.parse(physical.messages.at(-1).content);
  assert.equal(observed.items.length,1);
  assert.equal(observed.items[0].id,first.id);
  assert.equal(observed.items[0].amount_minor,2850);
  assert.equal(observed.items[0].channel,A);
  assert.equal(observed.hasMore,false);
  assert.equal(observed.omittedAtLeast,0);
  const thirdReply=lastAssistant(r,third.runId);
  assert.ok(thirdReply.body.includes('28.50'));
  assert.ok(!thirdReply.body.includes(B));
  const lookup=lookupRecord(r,thirdReply);
  assert.equal(lookup.items.length,1);
  checkPrice(lookup.items[0],{state:'current',revision:1,recorded:2850,current:2850});
  const plain=send(r,NO_LOOKUP);
  await finished(r,plain.runId);
  const plainReply=lastAssistant(r,plain.runId);
  assert.ok(JSON.parse(plainReply.price_refs).length>0,'Control really inherits historical price_refs');
  const noQueryRecord=replyRecord(r,plainReply);
  assert.equal(noQueryRecord.priceContext,true);
  assert.deepEqual(noQueryRecord.priceLookups,[],'Historical price_refs alone cannot fabricate a lookup in this reply');
  const empty=send(r,EMPTY);
  await finished(r,empty.runId);
  const emptyReply=lastAssistant(r,empty.runId),emptyLookup=lookupRecord(r,emptyReply);
  assert.deepEqual(emptyLookup.items,[],'One empty query is not the same as no query');
  assert.deepEqual(JSON.parse(actualQueryRequest(f.fake,EMPTY).messages.at(-1).content).items,[]);
  assert.deepEqual(priceRows(r),before);
  assert.deepEqual(r.store.get('SELECT * FROM prices WHERE id=?',neighbor.id),neighbor);
  assert.equal(r.store.get('SELECT COUNT(*) n FROM runs WHERE parent_run IS NOT NULL').n,0,'Simple lookup must not delegate');
  assert.equal(
    r.store.get('SELECT COUNT(*) n FROM requests').n,
    f.fake.requests.length,
    'Every physical fixture dispatch is in the real request ledger'
  );
  const attempts=f.fake.requests.length;
  const reopened=await f.reopen();
  assert.equal(f.fake.requests.length,attempts,'Reopen does not send anything');
  const again=lookupRecord(reopened,thirdReply);
  checkPrice(again.items[0],{state:'current',revision:1,recorded:2850,current:2850});
  // Upgrade fixture: an old physical request exists, but did not record price observations.
  reopened.store.run(
    "UPDATE audits SET detail=json_remove(detail,'$.priceLookupEvidence') WHERE type='ContextAssembled' AND json_extract(detail,'$.requestId')=?",
    thirdReply.request_id
  );
  const oldMetadata=replyRecord(reopened,thirdReply);
  assert.equal(oldMetadata.priceContext,true);
  assert.equal(oldMetadata.priceLookups,null,'Missing historical evidence cannot be reconstructed from price_refs');
  assert.deepEqual(priceRows(reopened),before);
});

test('wrong model wording cannot overwrite price evidence; normal correction/withdrawal preserve versions and hide withdrawn detail',async t=>{
  const f=fixture(t),r=f.r;
  await savePurchase(r,BUY_A);
  await savePurchase(r,BUY_B);
  const first=r.store.get('SELECT * FROM prices WHERE channel=?',A),neighbor=r.store.get('SELECT * FROM prices WHERE channel=?',B);
  const originalReceipt=r.store.get(`SELECT id FROM messages WHERE role='system'
    AND json_valid(attachment) AND json_extract(attachment,'$.type')='price_receipt'
    AND json_extract(attachment,'$.record.id')=?`,first.id);
  assert.ok(originalReceipt);
  const original=send(r,ASK_A);
  await finished(r,original.runId);
  const oldReply=lastAssistant(r,original.runId);
  const wrong=send(r,WRONG);
  await finished(r,wrong.runId);
  const wrongReply=lastAssistant(r,wrong.runId);
  assert.match(wrongReply.body,/999元/);
  const actual=JSON.parse(actualQueryRequest(f.fake,WRONG).messages.at(-1).content);
  assert.equal(actual.items[0].amount_minor,2850);
  checkPrice(lookupRecord(r,wrongReply).items[0],{state:'current',revision:1,recorded:2850,current:2850});
  assert.equal(
    r.store.get('SELECT amount_minor FROM prices WHERE id=?',first.id).amount_minor,
    2850,
    'Deliberately false model text is not a write or UI evidence'
  );
  const fix=send(r,FIX),fixAction=await pending(r,fix.runId,'correct_price');
  assert.equal(r.store.get('SELECT amount_minor FROM prices WHERE id=?',first.id).amount_minor,2850);
  approveOnce(r,fixAction);
  await finished(r,fix.runId);
  assert.equal(r.store.get('SELECT revision FROM prices WHERE id=?',first.id).revision,2);
  checkPrice(lookupRecord(r,oldReply).items[0],{state:'updated',revision:1,recorded:2850,current:3100});
  const updatedReceipt=r.snapshot('prices').messages.find(m=>m.id===originalReceipt.id);
  assert.equal(updatedReceipt.priceState,'updated','Original system receipt is marked as an older version');
  assert.equal(updatedReceipt.attachment.record.revision,1);
  assert.equal(updatedReceipt.attachment.record.amount_minor,2850,'Historical receipt is not silently rewritten');
  assert.deepEqual(r.store.get('SELECT * FROM prices WHERE id=?',neighbor.id),neighbor,'Other shop must remain byte-for-field unchanged');
  const fresh=send(r,ASK_A);
  await finished(r,fresh.runId);
  const freshReply=lastAssistant(r,fresh.runId);
  checkPrice(lookupRecord(r,freshReply).items[0],{state:'current',revision:2,recorded:3100,current:3100});
  const remove=send(r,WITHDRAW),removeAction=await pending(r,remove.runId,'delete_price');
  approveOnce(r,removeAction);
  await finished(r,remove.runId);
  const withdrawn=lookupRecord(r,oldReply).items[0];
  assert.equal(withdrawn.state,'withdrawn');
  assert.equal(withdrawn.revision,1);
  assert.deepEqual(Object.keys(withdrawn).sort(),['revision','state']);
  assert.equal(Object.hasOwn(withdrawn,'recorded'),false);
  assert.equal(Object.hasOwn(withdrawn,'current'),false);
  assert.ok(!JSON.stringify(withdrawn).includes(ITEM));
  assert.ok(!JSON.stringify(withdrawn).includes(A));
  for (const forbidden of ['amount_minor','2850','3100','28.5','31.00']) {
    assert.ok(!JSON.stringify(withdrawn).includes(forbidden), 'Withdrawn detail leaked: ' + forbidden);
  }
  assert.deepEqual(r.store.get('SELECT * FROM prices WHERE id=?',neighbor.id),neighbor);
  const hiddenReceipt=r.snapshot('prices').messages.find(m=>m.id===originalReceipt.id);
  assert.equal(hiddenReceipt.priceState,'withdrawn');
  assert.deepEqual(hiddenReceipt.attachment,{type:'price_receipt'},'Withdrawn system receipt exposes only its type');
  const attempts=f.fake.requests.length,reopened=await f.reopen();
  assert.equal(f.fake.requests.length,attempts);
  assert.deepEqual(lookupRecord(reopened,oldReply).items[0],withdrawn,'Reopening cannot resurrect withdrawn values');
  const reopenedReceipt=reopened.snapshot('prices').messages.find(m=>m.id===originalReceipt.id);
  assert.equal(reopenedReceipt.priceState,'withdrawn');
  assert.deepEqual(reopenedReceipt.attachment,{type:'price_receipt'});
  reopened.profileSet(profile,{continueContextFor:'prices'});
  const after=send(reopened,ASK_A);
  await finished(reopened,after.runId);
  assert.deepEqual(lookupRecord(reopened,lastAssistant(reopened,after.runId)).items,[],'Withdrawn purchase is not retrieved as current');
});

test('reply provenance is scoped to its receiver; role execution cannot query prices; legacy rows remain unknown',async t=>{
  const f=fixture(t),r=f.r;
  await savePurchase(r,BUY_A);
  const query=send(r,ASK_A);
  await finished(r,query.runId);
  const answer=lastAssistant(r,query.runId);
  assert.throws(()=>messageRecord(r.store,{conversationId:'iris',messageId:answer.id}),{code:'RECORD_SCOPE'});
  const created=send(r,'创建一个价格观察员角色。','iris'),createAction=await pending(r,created.runId,'create_role');
  approveOnce(r,createAction,'iris');
  await finished(r,created.runId);
  const mainRecord=messageRecord(r.store,{conversationId:'iris',messageId:lastAssistant(r,created.runId).id});
  assert.equal(mainRecord.priceContext,false);
  assert.equal(Object.hasOwn(mainRecord,'priceLookups'),false);
  const role=r.store.get("SELECT * FROM conversations WHERE name='价格观察员'");
  assert.ok(role);
  assert.throws(()=>messageRecord(r.store,{conversationId:role.id,messageId:answer.id}),{code:'RECORD_SCOPE'});
  assert.throws(()=>send(r,'直接查询价格',role.id),{code:'OBSERVE_ONLY'});
  const before=priceRows(r),delegated=send(r,'请让价格观察员核对工具边界。','iris'),delegateAction=await pending(r,delegated.runId,'delegate');
  approveOnce(r,delegateAction,'iris');
  await finished(r,delegated.runId,'failed');
  const child=r.store.get('SELECT * FROM runs WHERE parent_run=?',delegated.runId);
  assert.equal(child.state,'failed');
  assert.match(child.reason,/TOOL_DENIED/);
  const childRequest=f.fake.requests.find(q=>q.messages[0].content.includes('由Iris明确委派'));
  assert.ok(childRequest);
  assert.ok(!childRequest.tools.some(t=>t.function.name==='query_prices'));
  assert.ok(!childRequest.messages.some(m=>m.role==='tool'));
  for (const privateLabel of [A,B,ITEM]) {
    assert.ok(!JSON.stringify(childRequest.messages).includes(privateLabel),
      'Role received private price label: ' + privateLabel);
  }
  assert.deepEqual(priceRows(r),before,'An untrusted role proposal never reads or writes private prices');
  const childMessage=r.store.get("SELECT * FROM messages WHERE run_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1",child.id);
  const childRecord=messageRecord(r.store,{conversationId:role.id,messageId:childMessage.id});
  assert.equal(childRecord.priceContext,false);
  assert.equal(Object.hasOwn(childRecord,'priceLookups'),false);
  // Explicit legacy-data fixture only: no matching request or ContextAssembled observation.
  const legacyId = r.store.message('prices', 'assistant', '旧历史：当年声称28.50元。', {
    priceRefs: [{id: before[0].id, revision: 1}]
  });
  const legacy = messageRecord(r.store, {conversationId: 'prices', messageId: legacyId});
  assert.equal(legacy.priceContext,true,'Prices identity is distinct from whether provenance was recorded');
  assert.equal(legacy.priceLookups,null,'Old history without metadata must not become a reconstructed empty query');
  const firstNewRequest=f.fake.requests.length;
  r.profileSet({...profile,model:'synthetic-different-recipient'});
  const isolated=send(r,ASK_A);
  await finished(r,isolated.runId);
  const received=f.fake.requests.slice(firstNewRequest);
  assert.equal(received.length,2);
  assert.ok(!JSON.stringify(received[0].messages).includes(BUY_A),'New receiver must not inherit old purchase transcript');
  assert.deepEqual(JSON.parse(received[1].messages.at(-1).content).items,[],'New receiver without shared context must not query old purchases');
  assert.deepEqual(lookupRecord(r,lastAssistant(r,isolated.runId)).items,[]);
  assert.deepEqual(priceRows(r),before);
});


test('damaged field origins or synchronized row/receipt forgery degrade to unknown without leaking amounts',async t=>{
  const f=fixture(t),r=f.r;
  const purchase=await savePurchase(r,BUY_A);
  const first=r.store.get('SELECT * FROM prices WHERE channel=?',A);
  const initial=send(r,ASK_A);
  await finished(r,initial.runId);
  const earlierReply=lastAssistant(r,initial.runId);

  // Reach revision two through the public runtime, not a database seed.
  const correction=send(r,FIX);
  const action=await pending(r,correction.runId,'correct_price');
  approveOnce(r,action);
  await finished(r,correction.runId);
  const again=send(r,ASK_A);
  await finished(r,again.runId);
  const currentReply=lastAssistant(r,again.runId);
  checkPrice(lookupRecord(r,earlierReply).items[0],{
    state:'updated',revision:1,recorded:2850,current:3100
  });
  checkPrice(lookupRecord(r,currentReply).items[0],{
    state:'current',revision:2,recorded:3100,current:3100
  });

  const live=r.store.get('SELECT * FROM prices WHERE id=?',first.id);
  const originalSource=r.store.get('SELECT source_message FROM runs WHERE id=?',purchase.runId).source_message;
  const fieldSources=JSON.parse(live.field_sources);
  assert.equal(fieldSources.item.sourceId,originalSource);
  assert.notEqual(live.source_id,originalSource,'Correction source is distinct from the original field source');
  const requestsBeforeFaults=f.fake.requests.length;
  const assertUnknown=(reply,revision)=>{
    let lookup;
    assert.doesNotThrow(()=>{lookup=lookupRecord(r,reply);
    },'Opening reply evidence must fail closed, not throw');
    assert.deepEqual(lookup.items,[{state:'unknown',revision}],
      'Unverifiable evidence exposes neither recorded/current snapshots nor monetary fields');
    assert.doesNotThrow(()=>r.snapshot('prices'),'Conversation presentation survives damaged proof');
  };

  // Fault 1: the current primary source remains a valid user message, while one
  // inherited field source no longer is. This exercises field-origin checks,
  // rather than merely making the revision-two source disappear.
  try{
    r.store.run("UPDATE messages SET role='system' WHERE id=?",originalSource);
    assert.equal(r.store.get('SELECT role FROM messages WHERE id=?',live.source_id).role,'user');
    assertUnknown(currentReply,2);
  }finally{
    r.store.run("UPDATE messages SET role='user' WHERE id=?",originalSource);
  }
  checkPrice(lookupRecord(r,currentReply).items[0],{
    state:'current',revision:2,recorded:3100,current:3100
  });

  // Fault 2: today's row and its receipt agree with each other, but disagree
  // with the immutable signed approval. Inspect the *revision-one* reply so its
  // observed digest still matches; a mere digest comparison cannot catch this.
  const receipt=r.store.get(`SELECT id,attachment FROM messages WHERE run_id=?
    AND role='system' AND json_valid(attachment)
    AND json_extract(attachment,'$.type')='price_receipt'`,correction.runId);
  const signed=r.store.get('SELECT args,signature FROM actions WHERE id=?',action.id);
  assert.equal(JSON.parse(signed.args).amount,31);
  const forged=JSON.parse(receipt.attachment);
  forged.record.amount_minor=99900;
  try{
    r.store.run('UPDATE prices SET amount_minor=? WHERE id=?',99900,first.id);
    r.store.run('UPDATE messages SET attachment=? WHERE id=?',JSON.stringify(forged),receipt.id);
    assert.equal(r.store.get('SELECT amount_minor FROM prices WHERE id=?',first.id).amount_minor,99900);
    assert.deepEqual(r.store.get('SELECT args,signature FROM actions WHERE id=?',action.id),signed,
      'The approval itself was not changed to authorize the forged amount');
    assertUnknown(earlierReply,1);
  }finally{
    r.store.run('UPDATE prices SET amount_minor=? WHERE id=?',live.amount_minor,first.id);
    r.store.run('UPDATE messages SET attachment=? WHERE id=?',receipt.attachment,receipt.id);
  }
  checkPrice(lookupRecord(r,earlierReply).items[0],{
    state:'updated',revision:1,recorded:2850,current:3100
  });
  checkPrice(lookupRecord(r,currentReply).items[0],{
    state:'current',revision:2,recorded:3100,current:3100
  });
  assert.equal(f.fake.requests.length,requestsBeforeFaults,'Opening damaged evidence does not make provider requests');
  assert.deepEqual(r.store.get('SELECT * FROM prices WHERE id=?',first.id),live,
    'Fault fixtures restore the normal current row before cleanup');
});
