import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {Store} from '../core/store.mjs';
import {Runtime} from '../core/runtime.mjs';
import {context,allowedTools} from '../core/context.mjs';
import {priceObservation,queryPrices} from '../core/price-query.mjs';
import {priceInConnection} from '../core/connection-scope.mjs';
import {id,hash} from '../core/util.mjs';

function setup(t) {
 const directory=mkdtempSync(join(tmpdir(),'iris-price-query-'));
 const store=new Store(directory);
 t.after(()=>{
  store.close();
  rmSync(directory,{recursive:true,force:true});
 });
 return store;
}

function source(store,conversationId='prices',segment) {
 const messageId=store.message(conversationId,'user','合成购买原话');
 if(segment!==undefined)
  store.run('UPDATE messages SET segment=? WHERE id=?',segment,messageId);
 return messageId;
}

function price(store,sourceId,changes={}) {
 const record={
  id:id(),
  item:'鲜牛奶',
  brand:'合成品牌',
  spec:'950 mL',
  amount_minor:2850,
  currency:'CNY',
  date:null,
  quantity:2,
  unit:'瓶',
  channel:'南门店',
  source_id:sourceId,
  revision:1,
  state:'active',
  created_at:'2026-12-01T00:00:00.000Z',
  field_sources:JSON.stringify({
   item:{sourceId},
   amount:{sourceId},
   currency:{sourceId},
   quantity:{sourceId},
  }),
  ...changes,
 };
 store.run('INSERT INTO prices VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',...Object.values(record));
 return record;
}

const run={conversation_id:'prices'};

test('canonical observation has exact fixed keys and equal DB/receipt/snapshot hashes, no raw field_sources',t=>{
 const store=setup(t);
 const sourceId=source(store);
 const record=price(store,sourceId,{brand:'  合成品牌  ',channel:'南门店'});
 const databaseRow=store.get('SELECT * FROM prices WHERE id=?',record.id);
 const receipt=JSON.parse(JSON.stringify({type:'price_receipt',record:databaseRow})).record;

 const observation=priceObservation(databaseRow);

 assert.deepEqual(Object.keys(observation),[
  'id','revision','item','brand','spec','amount_minor','amount',
  'currency','date','quantity','unit','channel','quantityKnown',
 ]);
 assert.equal(hash(observation),hash(priceObservation(receipt)));
 assert.equal(hash(observation),hash(priceObservation(observation)));
 assert.equal(observation.brand,'  合成品牌  ');
 assert.equal(observation.amount,28.5);
 assert.equal(observation.quantityKnown,true);
 assert.ok(!JSON.stringify(observation).includes('field_sources'));
 assert.equal(hash(queryPrices(store,run,{query:'鲜牛奶'}).items[0]),hash(observation));
});

test('21 visible matches report honest coverage; 200 newer invisible matches cannot consume the window or leak counts',t=>{
 const store=setup(t);
 store.run('UPDATE conversations SET segment=2 WHERE id=?','prices');
 store.run('INSERT INTO meta VALUES(?,?)','connection_floor:prices','2');
 const visibleSource=source(store,'prices',2);
 const hiddenSource=source(store,'prices',1);
 const visibleIds=[];
 store.tx(()=>{
  for(let index=0;index<21;index++)
   visibleIds.push(price(store,visibleSource,{amount_minor:index+100}).id);
 });

 const before=queryPrices(store,run,{query:'鲜牛奶'});

 assert.equal(before.items.length,20);
 assert.equal(before.hasMore,true);
 assert.equal(before.omittedAtLeast,1);
 assert.deepEqual(before.items.map(item=>item.id),visibleIds.slice().reverse().slice(0,20));

 store.tx(()=>{
  for(let index=0;index<200;index++)price(store,hiddenSource,{channel:'不可见新店'});
 });
 const after=queryPrices(store,run,{query:'鲜牛奶'});
 const hiddenChannel=queryPrices(store,run,{query:'鲜牛奶',channel:'不可见新店'});

 assert.deepEqual(after,before);
 assert.equal(hiddenChannel.hasMore,false);
 assert.equal(hiddenChannel.omittedAtLeast,0);
});

test('all field sources obey their own conversation floor and missing/malformed source data is invisible',t=>{
 const store=setup(t);
 store.run('UPDATE conversations SET segment=2');
 store.run('INSERT INTO meta VALUES(?,?)','connection_floor:prices','2');
 store.run('INSERT INTO meta VALUES(?,?)','connection_floor:iris','2');
 const currentPriceSource=source(store,'prices',2);
 const oldMainSource=source(store,'iris',1);
 const currentMainSource=source(store,'iris',2);
 const validRecord=price(store,currentPriceSource);
 price(store,currentPriceSource,{field_sources:JSON.stringify({channel:{sourceId:oldMainSource}})});
 price(store,currentPriceSource,{field_sources:JSON.stringify({channel:{sourceId:'missing-source'}})});
 price(store,currentPriceSource,{field_sources:JSON.stringify({channel:{}})});
 price(store,currentPriceSource,{field_sources:JSON.stringify({channel:'not-object'})});
 price(store,currentPriceSource,{field_sources:'not-json'});
 price(store,currentPriceSource,{field_sources:'[]'});
 price(store,currentPriceSource,{field_sources:'{"channel":null}'});
 const crossConversationRecord=price(store,currentPriceSource,{
  field_sources:JSON.stringify({channel:{sourceId:currentMainSource}}),
 });
 const missingPrimaryRecord=price(store,currentPriceSource);
 store.db.exec('PRAGMA foreign_keys=OFF');
 store.run('UPDATE prices SET source_id=? WHERE id=?','missing-primary',missingPrimaryRecord.id);
 store.db.exec('PRAGMA foreign_keys=ON');

 const result=queryPrices(store,run,{query:'鲜牛奶'});

 assert.deepEqual(result.items.map(item=>item.id),[crossConversationRecord.id,validRecord.id]);
});

test('unknown quantity remains unknown; channel is literal substring; query terms AND across item/brand/spec/channel',t=>{
 const store=setup(t);
 const sourceId=source(store);
 const unknown=price(store,sourceId,{quantity:null});
 const unproven=price(store,sourceId,{quantity:2,field_sources:'{}'});
 const known=price(store,sourceId);

 assert.equal(priceObservation(unknown).quantityKnown,false);
 assert.equal(priceObservation(unproven).quantityKnown,false);
 assert.equal(priceObservation(unproven).quantity,null);
 assert.equal(priceObservation(unproven).unit,null);
 assert.equal(hash(priceObservation(unproven)),hash(priceObservation(priceObservation(unproven))));
 assert.equal(priceObservation(known).quantityKnown,true);
 assert.equal(queryPrices(store,run,{query:'鲜牛奶 合成品牌 950 南门'}).items.length,3);
 assert.equal(queryPrices(store,run,{query:'鲜牛奶 另一品牌'}).items.length,0);
 assert.equal(queryPrices(store,run,{query:'鲜牛奶',channel:'南门'}).items.length,3);
 assert.equal(queryPrices(store,run,{query:'鲜牛奶',channel:'北门'}).items.length,0);
 assert.ok(queryPrices(store,run,{query:'鲜牛奶'}).kind.includes('不代表最近购买'));
});

test('percent underscore slash and quote are literal data, stable recorded order ignores purchase date',t=>{
 const store=setup(t);
 const sourceId=source(store);
 const first=price(store,sourceId,{
  item:"100% _限定\\ '商品",channel:'店%_A',date:'2026-12-01',
 });
 const second=price(store,sourceId,{
  item:"100% _限定\\ '商品",channel:'店%_A',date:'2020-01-01',
 });
 price(store,sourceId,{item:'100xx Z限定商品',channel:'店xxZA'});
 const args={query:"100% _限定\\ '商品",channel:'%_'};

 const result=queryPrices(store,run,args);

 assert.deepEqual(result.items.map(item=>item.id),[second.id,first.id]);
 assert.deepEqual(queryPrices(store,run,args),result);
 assert.equal(queryPrices(store,run,{query:'%',channel:'%_'}).items.length,2);
 assert.equal(queryPrices(store,run,{query:"' OR 1=1 --"}).items.length,0);
});

test('the entire UTF8 JSON envelope stays within 6000 bytes and reports byte-omitted visible records',t=>{
 const store=setup(t);
 const sourceId=source(store);
 store.tx(()=>{
  for(let index=0;index<21;index++){
   price(store,sourceId,{
    item:'合成'+index+'奶'.repeat(180),
    brand:'品'.repeat(180),
    spec:'规'.repeat(180),
    channel:'店'.repeat(180),
    unit:'瓶'.repeat(35),
   });
  }
 });

 const result=queryPrices(store,run,{query:'合成'});

 assert.ok(Buffer.byteLength(JSON.stringify(result))<=6000);
 assert.ok(result.items.length>0&&result.items.length<20);
 assert.equal(result.hasMore,true);
 assert.equal(result.omittedAtLeast,21-result.items.length);
 assert.equal(result.items[0].quantityKnown,true);
});

test('invalid query fields fail before price access and role cannot query prices; price identity stays Iris',t=>{
 const store=setup(t);
 const invalidQueries=[
  {},
  {query:''},
  {query:' '},
  {query:1},
  {query:'x',channel:1},
  {query:'x',channel:''},
  {query:'x',channel:'店'.repeat(201)},
  {query:'x'.repeat(1001)},
  {query:'x',unexpected:true},
  {query:Array(13).fill('x').join(' ')},
 ];
 for(const args of invalidQueries)assert.throws(()=>queryPrices(store,run,args));

 const roleId=id();
 store.run('INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,?,?,?,?)',
  roleId,'观察者','role','旁观',1,'2026-12-01');
 assert.throws(()=>queryPrices(store,{conversation_id:roleId},{query:'x'}),{code:'TOOL_DENIED'});

 const assembledContext=context(store,{id:'preview',conversation_id:'prices'},
  {contextTokens:16000,outputTokens:256});
 const tool=allowedTools('price').find(candidate=>candidate.function.name==='query_prices');

 assert.ok(assembledContext.messages[0].content.startsWith('你是Iris，用户的个人助理，当前在价格记录专用会话'));
 assert.ok(!assembledContext.messages[0].content.startsWith('你是价格记录，由Iris明确委派'));
 assert.equal(tool.function.parameters.properties.channel.maxLength,200);
 assert.equal(tool.function.parameters.additionalProperties,false);
});

test('runtime query integration retains exact returned price revision references without exposing provenance text',t=>{
 const directory=mkdtempSync(join(tmpdir(),'iris-price-runtime-'));
 const runtime=new Runtime(directory);
 t.after(async()=>{
  await runtime.close();
  rmSync(directory,{recursive:true,force:true});
 });
 const sourceId=source(runtime.store);
 const record=price(runtime.store,sourceId);
 const state={memoryRefs:[],priceRefs:[]};

 const result=runtime.readTool('query_prices',{query:'牛奶',channel:'南门'},run,state);

 assert.deepEqual(state.priceRefs,[{id:record.id,revision:1}]);
 assert.equal(result.items[0].amount_minor,2850);
 assert.ok(!Object.hasOwn(result.items[0],'field_sources'));
});

test('scope-first rowid query avoids full-row JS materialization in a larger synthetic library',t=>{
 const store=setup(t);
 store.run('UPDATE conversations SET segment=2 WHERE id=?','prices');
 store.run('INSERT INTO meta VALUES(?,?)','connection_floor:prices','2');
 const visibleSource=source(store,'prices',2);
 const hiddenSource=source(store,'prices',1);
 store.tx(()=>{
  for(let index=0;index<21;index++)price(store,visibleSource);
  for(let index=0;index<10000;index++)price(store,hiddenSource);
 });

 const timings=[];
 let result;
 for(let index=0;index<5;index++){
  const queryStart=performance.now();
  result=queryPrices(store,run,{query:'牛奶'});
  timings.push(performance.now()-queryStart);
 }
 const referenceStart=performance.now();
 const baseline=store.all("SELECT * FROM prices WHERE state='active' ORDER BY rowid DESC")
  .filter(record=>priceInConnection(store,record,run));
 const referenceMS=performance.now()-referenceStart;

 assert.equal(result.items.length,20);
 assert.equal(baseline.length,21);
 assert.ok(Math.max(...timings)<1500,'bounded 10k synthetic query must not show multi-second stalls');
 t.diagnostic(JSON.stringify({
  syntheticRows:10021,
  newQueryMS:timings,
  referenceFullMaterializationMS:referenceMS,
  jsMaterializedRows:21,
  resultBytes:Buffer.byteLength(JSON.stringify(result)),
  semantics:'newest-recorded; visibility before coverage; not a persistent performance guarantee',
 }));
});

test('coverage distinguishes an exhausted exact count from a full probe lower bound',t=>{
 const store=setup(t);
 const sourceId=source(store);
 for(let index=0;index<25;index++)price(store,sourceId);

 const full=queryPrices(store,run,{query:'牛奶'});
 const exact=queryPrices(store,run,{query:'不存在'});

 assert.equal(full.items.length,20);
 assert.equal(full.omittedAtLeast,1);
 assert.equal(full.omitted,null);
 assert.equal(full.hasMore,true);
 assert.equal(exact.omitted,0);
 assert.equal(exact.omittedAtLeast,0);
 assert.equal(exact.hasMore,false);
});

test('legacy revised inheritance is hidden after isolation but complete and revision-one records stay scoped',t=>{
 const store=setup(t);
 const originalSource=source(store,'iris',0);
 const correctedSource=source(store,'prices',0);
 const legacy=price(store,originalSource,{field_sources:'{}'});
 // Reproduce the old correction: primary source moves, inherited item stays untracked.
 store.run('UPDATE prices SET source_id=?,revision=2,field_sources=? WHERE id=?',
  correctedSource,JSON.stringify({amount:{sourceId:correctedSource}}),legacy.id);
 const legacyRevised=store.get('SELECT * FROM prices WHERE id=?',legacy.id);
 const currentMainSource=source(store,'iris',1);
 const complete=price(store,correctedSource,{
  revision:2,
  field_sources:JSON.stringify(Object.fromEntries(
   ['item','brand','spec','amount','currency','quantity','unit','channel']
    .map(field=>[field,{sourceId:field==='amount'?correctedSource:currentMainSource}]))),
 });
 const firstRevision=price(store,correctedSource,{field_sources:'{}'});

 assert.equal(queryPrices(store,run,{query:'牛奶'}).items.length,3);
 assert.equal(priceInConnection(store,legacyRevised,run),true);
 for(const toolName of ['correct_price','delete_price']){
  assert.doesNotThrow(()=>Runtime.prototype.validateTool.call({store},toolName,
   {recordId:legacy.id,expectedRevision:2},run));
 }

 store.run('UPDATE conversations SET segment=1 WHERE id=?','iris');
 store.run('INSERT INTO meta VALUES(?,?)','connection_floor:iris','1');
 const result=queryPrices(store,run,{query:'牛奶'});

 assert.deepEqual(result.items.map(item=>item.id),[firstRevision.id,complete.id]);
 assert.equal(result.hasMore,false);
 assert.equal(result.omitted,0);
 assert.equal(priceInConnection(store,legacyRevised,run),false);
 assert.equal(priceInConnection(store,complete,run),true);
 assert.equal(result.items[0].quantity,null);
 for(const toolName of ['correct_price','delete_price']){
  assert.throws(()=>Runtime.prototype.validateTool.call({store},toolName,
   {recordId:legacy.id,expectedRevision:2},run),{code:'PRICE_STALE'});
  assert.doesNotThrow(()=>Runtime.prototype.validateTool.call({store},toolName,
   {recordId:complete.id,expectedRevision:2},run));
 }
});
