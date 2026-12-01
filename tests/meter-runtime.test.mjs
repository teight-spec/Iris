import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {performance} from 'node:perf_hooks';
import {Runtime} from '../core/runtime.mjs';
import {Rooms} from '../core/rooms.mjs';
import {Dictation} from '../core/dictation.mjs';
import {buildPeriodLedger} from '../core/ledger.mjs';
import {id,time} from '../core/util.mjs';
const profile={endpoint:'https://synthetic.example/chat/completions',model:'fixture',inputPrice:2,outputPrice:8,contextTokens:32000,outputTokens:256};
function fixture(t){
 const path=mkdtempSync(join(tmpdir(),'iris-meter-runtime-'));let physical=0;
 const r=new Runtime(path,{fixture:true,transport:async function*(){physical++;yield {type:'text',text:'synthetic'};yield {type:'usage',input:20,output:5};yield {type:'done'};}});
 r.profileSet(profile);
 t.after(async()=>{await r.close();rmSync(path,{recursive:true,force:true});});
 return {r,get physical(){return physical;}};
}
const command=(r,kind,payload)=>r.command({id:id(),kind,payload});
async function wait(check){for(let n=0;n<500;n++){if(check())return;await new Promise(resolve=>setTimeout(resolve,2));}throw Error('timeout');}
async function first(r){const sent=command(r,'send',{conversationId:'iris',text:'synthetic'});await wait(()=>r.store.get('SELECT state FROM runs WHERE id=?',sent.runId).state==='completed');return sent;}

test('missing cost with trusted hold remains chargeable; unsafe hold blocks actual model and speech dispatch',async t=>{
 const f=fixture(t),{r}=f,sent=await first(r);
 r.store.run('UPDATE requests SET cost=NULL WHERE run_id=?',sent.runId);
 let usage=r.store.usage();assert.equal(usage.measuredCostEstimate,null);assert.ok(usage.committed>0);
 assert.equal(usage.budgetBlocked,false);
 assert.equal(buildPeriodLedger(r.store,{now:new Date()}).counts.measured,null);
 r.store.run("UPDATE requests SET upper_cost=-1,profile_snapshot='broken' WHERE run_id=?",sent.runId);
 usage=r.store.usage();assert.equal(usage.committed,null);assert.equal(usage.budgetBlocked,true);
 command(r,'draft',{conversationId:'iris',body:'saved draft'});
 const snap=r.snapshot('iris');
 assert.throws(()=>command(r,'draft.send',{conversationId:'iris',expectedRevision:snap.draft.revision,expectedEpoch:snap.conversation.epoch}),{code:'METER_UNVERIFIED'});
 assert.equal(f.physical,1);
 let speech=0;const d=new Dictation(r,{transport:async()=>{speech++;throw Error('must not call');}});
 d.save({endpoint:'https://synthetic.example/audio/transcriptions',model:'fixture-asr',minutePriceCNY:1});
 const arm=d.arm('iris');
 await assert.rejects(()=>d.transcribe({token:arm.token,conversationId:'iris',base64:Buffer.from('synthetic audio').toString('base64'),mime:'audio/webm',consent:true}),{code:'METER_UNVERIFIED'});
 assert.equal(speech,0);
 const root=r.store.get('SELECT * FROM runs WHERE id=?',sent.runId);
 const role=r.effect('create_role',{name:'合成房间参与者',purpose:'合成讨论',avatar:1},root);
 const rooms=new Rooms(r);
 const room=rooms.create({name:'预算测试房间',topic:'synthetic',participants:[role.roleId],localOnly:false,inviteIris:false,rounds:1});
 rooms.start(room.id,{acknowledged:true});
 await wait(()=>rooms.get(room.id).state==='failed');
 assert.match(rooms.get(room.id).reason,/METER_UNVERIFIED/);
 assert.equal(f.physical,1,'room request is blocked before transport');
});

test('dictation completions are request-bound; malformed accounting and restore holds cannot become free',async t=>{
 const {r}=fixture(t),period=time().slice(0,7);
 r.store.audit(null,'DictationClaimed',{requestId:'voice-a',period,upperCost:1000});
 r.store.audit(null,'DictationCompleted',{requestId:'voice-other',period,upperCost:2000});
 let p=r.store.usage();assert.equal(p.dictationUnknown,1);assert.equal(p.dictationCostEstimate,3000);assert.equal(p.recoveryHold,0);
 r.store.audit(null,'DictationClaimed',{requestId:'bad',period,upperCost:'bad'});
 p=r.store.usage();assert.equal(p.dictationCostEstimate,null);assert.equal(p.knownDictationCostEstimate,3000);assert.equal(p.budgetBlocked,true);
 r.store.run("INSERT INTO meta VALUES('recovery_charge_hold',?)",JSON.stringify({period,amount:'bad'}));
 p=r.store.usage();assert.equal(p.recoveryHold,null);assert.equal(p.recoveryHoldInvalid,true);assert.equal(p.committed,null);
});

test('1k and 10k monthly requests stream narrow rows; snapshots and admission retain exact amounts',t=>{
 const {r}=fixture(t),s=r.store,period=time().slice(0,7),at=time();
 const source=s.message('iris','user','synthetic unrelated root'),root=r.newRun('iris',source);
 s.run("UPDATE runs SET state='completed' WHERE id=?",root);
 const stmt=s.db.prepare('INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,upper_cost,input_tokens,output_tokens,cost,profile_hash,created_at,profile_snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 const samples=[];
 for(const target of [1000,10000]) {
  const before=s.get('SELECT count(*) n FROM requests').n;
  s.tx(()=>{for(let n=before;n<target;n++)stmt.run(id(),root,root,period,'settled',1000,256,4048,20,5,80,r.profile.fingerprint,at,JSON.stringify(r.profile));});
  const input=s.message('prices','user','new bounded task'),rid=r.newRun('prices',input),run=s.get('SELECT * FROM runs WHERE id=?',rid);
  const snapshots=[],admissions=[];
  for(let n=0;n<5;n++) {
   let start=performance.now();const snapshot=r.snapshot('prices');snapshots.push(performance.now()-start);
   assert.equal(snapshot.usage.calls,target);assert.equal(snapshot.usage.measuredCostEstimate,target*80);
   start=performance.now();r.checkRequestBudget(run,r.profile,1000);admissions.push(performance.now()-start);
  }
  const summarize=list=>({min:Math.min(...list),max:Math.max(...list),mean:list.reduce((a,b)=>a+b,0)/list.length});
  samples.push({requests:target,snapshotMs:summarize(snapshots),admissionMs:summarize(admissions)});
  s.run("UPDATE runs SET state='completed' WHERE id=?",rid);
 }
 console.log('meter-performance '+JSON.stringify(samples));
});


test('unchanged-read cache detects own writes, other SQLite connections, rollback and price snapshot edits',async t=>{
 const {r}=fixture(t);const sent=await first(r),s=r.store;
 const initial=s.usage();assert.equal(initial.knownMeasuredCostEstimate,80);
 const copy=s.usage();copy.priceSources.custom=999;
 assert.equal(s.usage().priceSources.custom,1,'callers cannot mutate cached projection');
 s.tx(()=>{s.run('UPDATE requests SET cost=10000 WHERE run_id=?',sent.runId);
  assert.equal(s.usage().committed,18654,'valid original reservation exceeds altered amount');
 });
 assert.equal(s.usage().measuredCostEstimate,null);
 s.run('UPDATE requests SET cost=80 WHERE run_id=?',sent.runId);
 assert.equal(s.usage().knownMeasuredCostEstimate,80);
 assert.throws(()=>s.tx(()=>{s.run('UPDATE requests SET cost=100000 WHERE run_id=?',sent.runId);
  assert.equal(s.usage().committed,100000);throw Error('synthetic rollback');}));
 assert.equal(s.usage().knownMeasuredCostEstimate,80);
 const other=new DatabaseSync(join(s.directory,'iris.sqlite'));
 try{other.prepare('UPDATE requests SET cost=? WHERE run_id=?').run(100000,sent.runId);
  assert.equal(s.usage().committed,100000,'data_version invalidates a same-count external update');
  other.prepare("UPDATE requests SET profile_snapshot=?,cost=?,upper_cost=? WHERE run_id=?").run('broken',0,0,sent.runId);
  assert.equal(s.usage().budgetBlocked,true);
 }finally{other.close();}
});

test('more than 100k valid zero-priced local requests do not disable the whole month',t=>{
 const {r}=fixture(t),s=r.store;
 r.profileSet({...profile,endpoint:'http://127.0.0.1:4999/v1/chat/completions',allowLoopback:true,inputPrice:0,outputPrice:0});
 const source=s.message('iris','user','synthetic zero-price history'),root=r.newRun('iris',source),period=time().slice(0,7),at=time();
 const insert=s.db.prepare('INSERT INTO requests(id,run_id,root_id,period,state,input_bound,output_bound,upper_cost,input_tokens,output_tokens,cost,profile_hash,created_at,profile_snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 const snapshot=JSON.stringify(r.profile);
 s.tx(()=>{for(let n=0;n<100001;n++)insert.run(id(),root,root,period,'settled',100,64,0,1,1,0,r.profile.fingerprint,at,snapshot);});
 const p=s.usage();assert.equal(p.calls,100001);assert.equal(p.committed,0);assert.equal(p.budgetBlocked,false);
 const nextSource=s.message('prices','user','new task'),next=r.newRun('prices',nextSource);
 assert.equal(r.checkRequestBudget(s.get('SELECT * FROM runs WHERE id=?',next),r.profile,100),0);
});


test('legacy positive speech holds survive restore without invented identity; zero-upper corrupt receipts block',t=>{
 const {r}=fixture(t),s=r.store,period=time().slice(0,7);
 s.audit(null,'DictationClaimed',{period,upperCost:1500});
 let p=s.usage();assert.equal(p.dictationCostEstimate,1500);assert.equal(p.budgetBlocked,false);assert.equal(p.dictationUnknown,1);
 s.audit(null,'DictationCompleted',{requestId:'orphan',period,upperCost:2000});
 p=s.usage();assert.equal(p.dictationCostEstimate,3500);assert.equal(p.held,3500);
 s.audit(null,'DictationClaimed',{period,upperCost:0});
 p=s.usage();assert.equal(p.budgetBlocked,true);assert.equal(p.dictationCostEstimate,null);
 assert.equal(p.knownDictationCostEstimate,3500);
});
