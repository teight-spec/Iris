import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {Store} from '../core/store.mjs';
import {id,time} from '../core/util.mjs';

test('paired speech receipts have bounded-memory joins, and missing period never becomes free',t=>{
 const directory=mkdtempSync(join(tmpdir(),'iris-speech-meter-')),s=new Store(directory);
 t.after(()=>{s.close();rmSync(directory,{recursive:true,force:true});});
 const period=time().slice(0,7),insert=s.db.prepare('INSERT INTO audits VALUES(?,?,?,?,?)');
 const samples=[],queries=new Set(),prepare=s.db.prepare.bind(s.db);
 s.db.prepare=sql=>{if(sql.includes('speech_scope'))queries.add(sql);return prepare(sql);};
 let seeded=0;
 for(const count of [1000,5000]){
  s.tx(()=>{for(let n=seeded;n<count;n++){
   for(const type of ['DictationClaimed','DictationCompleted'])insert.run(id(),null,type,JSON.stringify({requestId:'voice-'+n,period,upperCost:1000}),time());
  }});seeded=count;
  const start=performance.now();const p=s.tx(()=>s.usage());
  samples.push({pairs:count,coldMs:performance.now()-start});
  assert.equal(p.dictationCalls,count);assert.equal(p.dictationUnknown,0);
  assert.equal(p.dictationCostEstimate,count*1000);assert.equal(p.budgetBlocked,false);
 }
 const plans=[...queries].map(sql=>prepare('EXPLAIN QUERY PLAN '+sql).all(period));
 assert.ok(plans.flat().every(row=>!row.detail.includes('CORRELATED')),'each audit must not rescan the other side');
 console.log('speech-meter-performance '+JSON.stringify({samples,plans}));
 s.audit(null,'DictationClaimed',{requestId:'broken-period',upperCost:0});
 const broken=s.tx(()=>s.usage());
 assert.equal(broken.budgetBlocked,true,'valid JSON with no period has no safe billing scope');
 assert.equal(broken.committed,null);
});

test('grouped speech join preserves duplicate, legacy, orphan and month scope semantics',t=>{
 const directory=mkdtempSync(join(tmpdir(),'iris-speech-semantics-')),s=new Store(directory);
 t.after(()=>{s.close();rmSync(directory,{recursive:true,force:true});});
 const period=time().slice(0,7);
 s.audit(null,'DictationClaimed',{requestId:'paired',period,upperCost:1000});
 for(let n=0;n<2;n++)s.audit(null,'DictationCompleted',{requestId:'paired',period,upperCost:1000});
 s.audit(null,'DictationClaimed',{period,upperCost:2000});
 s.audit(null,'DictationCompleted',{requestId:'orphan',period,upperCost:3000});
 s.audit(null,'DictationClaimed',{requestId:'different-month',period:'1999-01',upperCost:50000});
 let p=s.usage();
 assert.equal(p.dictationCalls,3);assert.equal(p.dictationUnknown,1);
 assert.equal(p.dictationCostEstimate,6000);assert.equal(p.budgetBlocked,false);
 s.audit(null,'DictationClaimed',{requestId:'paired',period,upperCost:1000});
 p=s.usage();assert.equal(p.dictationCalls,4);assert.equal(p.dictationInvalid,2);
 assert.equal(p.budgetBlocked,true);assert.equal(p.knownDictationCostEstimate,5000);
});
