import test from 'node:test';
import assert from 'node:assert/strict';
import {requestMeter,projectRequests} from '../core/meter.mjs';
import {hash} from '../core/util.mjs';
import {profileInput} from '../core/provider.mjs';
const p=profileInput({endpoint:'https://api.deepseek.com/chat/completions',model:'deepseek-flash',inputPrice:2,outputPrice:8,contextTokens:32000,outputTokens:256});
const row=(extra={})=>({state:'settled',input_tokens:20,output_tokens:5,cost:80,input_bound:1000,
 output_bound:256,upper_cost:4048,profile_snapshot:JSON.stringify(p),profile_hash:p.fingerprint,...extra});

test('reported usage and saved CNY estimate never become a vendor bill or model-name tariff',()=>{
 const direct=requestMeter(row());assert.equal(direct.estimate,80);assert.equal(direct.priceSource,'direct');
 const {fingerprint,local,...input}=p;
 const relay=profileInput({...input,endpoint:'https://relay.synthetic.example/chat/completions'});
 const result=requestMeter(row({profile_snapshot:JSON.stringify(relay),profile_hash:relay.fingerprint}));
 assert.equal(result.priceSource,'custom');assert.equal(result.estimate,80);
 const home=profileInput({...input,endpoint:'http://127.0.0.1:4999/v1/chat/completions',allowLoopback:true});
 assert.equal(requestMeter(row({profile_snapshot:JSON.stringify(home),profile_hash:home.fingerprint})).priceSource,'local');
});

test('unknown charges preserve trusted original hold; missing unsafe envelope blocks instead of zero',()=>{
 const unknown=requestMeter(row({state:'unknown',cost:null,input_tokens:null,output_tokens:null}));
 assert.equal(unknown.estimate,null);assert.equal(unknown.commitment,4048);assert.equal(unknown.budgetBlocked,false);
 const broken=requestMeter(row({cost:null,upper_cost:null,profile_snapshot:'broken'}));
 assert.equal(broken.commitment,null);assert.equal(broken.budgetBlocked,true);
 const badPrice=requestMeter(row({cost:1}));
 assert.equal(badPrice.estimate,null);assert.equal(badPrice.commitment,4048);
 const badHold=requestMeter(row({state:'unknown',cost:null,upper_cost:0}));
 assert.equal(badHold.budgetBlocked,false,'verified saved prices still provide the full envelope');
 assert.equal(badHold.commitment,4048);
 const unsent=requestMeter(row({state:'not_sent',cost:null,upper_cost:null,input_bound:null,output_bound:null}));
 assert.equal(unsent.commitment,0);assert.equal(unsent.tokens,0);assert.equal(unsent.budgetBlocked,false);
});

test('known subtotal and unknown counts coexist; old unassigned saved amounts are not repriced',()=>{
 const old=requestMeter(row({profile_snapshot:'{}',profile_hash:'legacy'}));
 assert.equal(old.priceSource,'unattributed');assert.equal(old.estimate,80);
 const projection=projectRequests([row(),row({state:'unknown',cost:null,input_tokens:null,output_tokens:null}),row({cost:null,upper_cost:null,profile_snapshot:'broken'})]);
 assert.equal(projection.knownMeasuredCostEstimate,80);
 assert.equal(projection.measuredCostEstimate,null);assert.equal(projection.unknownCostCount,2);
 assert.equal(projection.knownCommitted,4128);assert.equal(projection.committed,null);
 assert.equal(projection.budgetBlocked,true);assert.equal(projection.invalidCount,1);
});


test('derived local history, strict endpoint classification and over-envelope contradictions retain evidence',()=>{
 const {fingerprint,local,...input}=p;
 const home=profileInput({...input,endpoint:'http://127.0.0.1:4999/v1/chat/completions',allowLoopback:true});
 const {fingerprint:canonical,...derived}=home;
 const old={...home,fingerprint:hash(derived)};
 const historical=requestMeter(row({profile_snapshot:JSON.stringify(old),profile_hash:old.fingerprint}));
 assert.equal(historical.priceSource,'local');assert.equal(historical.estimate,80);
 for(const endpoint of ['https://api.deepseek.com:8443/chat/completions','https://api.deepseek.com/custom']) {
  const custom=profileInput({...input,endpoint});
  assert.equal(requestMeter(row({profile_snapshot:JSON.stringify(custom),profile_hash:custom.fingerprint})).priceSource,'custom');
 }
 assert.equal(requestMeter(row({cost:null,input_tokens:2000,output_tokens:100})).commitment,4800);
 assert.equal(requestMeter(row({cost:10000})).commitment,10000);
 for(const snapshot of ['broken','{"model":"deepseek-flash"}']) {
  const bad=requestMeter(row({profile_snapshot:snapshot,cost:0,upper_cost:0}));
  assert.equal(bad.estimate,null);assert.equal(bad.budgetBlocked,true);
  assert.equal(requestMeter(row({profile_snapshot:snapshot,cost:10000,upper_cost:4000})).commitment,10000);
 }
 const partial=projectRequests([row({input_tokens:0,output_tokens:0,cost:0}),row({state:'unknown',cost:null})]);
 assert.equal(partial.measuredRequestCount,1);assert.equal(partial.measuredInputTokens,0);
 assert.equal(partial.measurementUnknown,1);
});
