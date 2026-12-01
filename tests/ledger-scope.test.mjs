import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../core/store.mjs';
import {buildRunLedger,buildPeriodLedger} from '../core/ledger.mjs';
import {id,time,json,hash} from '../core/util.mjs';

function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'iris-ledger-scope-'));
  const s=new Store(directory);
  t.after(()=>{s.close();rmSync(directory,{recursive:true,force:true});});
  const at=time();
  const role=name=>{
    const cid=id();s.run('INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,?,?,?,?)',
      cid,name,'role','synthetic',1,at);return cid;
  };
  const run=(cid,goal,{root=null,parent=null}={})=>{
    const source=s.message(cid,'user',goal),rid=id(),c=s.conversation(cid);
    s.run('INSERT INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',rid,root??rid,cid,source,parent,'completed',c.epoch,c.segment,1,0,'',at,at);
    s.run('UPDATE messages SET run_id=? WHERE id=?',rid,source);return rid;
  };
  const request=(rid,state='settled',cost=100)=>{
    const r=s.get('SELECT * FROM runs WHERE id=?',rid);
    s.run('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id(),rid,r.root_id,'2026-12',state,
      200,50,700,state==='settled'?20:null,state==='settled'?5:null,cost,'fixture',at,json({model:'fixture'}));
  };
  const artifact=(cid,rid,name)=>{
    const aid=id();s.run('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)',aid,cid,rid,name,'PRIVATE_BODY_'+name,hash(name),at);
    return {id:aid,filename:name};
  };
  const delegate=(parent,child)=>{
    const p=s.get('SELECT * FROM runs WHERE id=?',parent),c=s.get('SELECT * FROM runs WHERE id=?',child);
    const args={roleId:c.conversation_id,task:'explicit synthetic delegation',recipient:{id:c.conversation_id}};
    const aid=id();s.run('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?)',aid,parent,p.conversation_id,'fixture','delegate',
      json(args),'approved',p.epoch,hash({type:'delegate',args}),json({runId:child}),at);return aid;
  };
  return {s,at,role,run,request,artifact,delegate};
}

test('child scope excludes parent, sibling and unrelated roots; parent sees only authorized spend and returned file metadata',t=>{
  const f=fixture(t),{s}=f;
  const a=f.role('A_PRIVATE_NAME'),b=f.role('B_PRIVATE_NAME');
  const root=f.run('iris','ROOT_PRIVATE_GOAL');
  const ca=f.run(a,'A_TASK',{root,parent:root}),cb=f.run(b,'B_TASK',{root,parent:root});
  const unrelated=f.run(a,'UNRELATED_ROLE_PRIVATE');
  for(const rid of [root,ca,cb,unrelated])f.request(rid);
  const own=f.artifact('iris',root,'MAIN_FILE.md'),fa=f.artifact(a,ca,'A_RETURNED.md');
  f.artifact(b,cb,'B_UNRETURNED.md');f.artifact(a,unrelated,'UNRELATED.md');
  const da=f.delegate(root,ca);f.delegate(root,cb);
  s.message('iris','system','明确返回',{runId:root,attachment:{type:'role_result',roleId:a,
    complete:true,body:'CHILD_RETURN_BODY_NOT_ACCOUNTING',artifacts:[fa]}});
  const childSource=s.get('SELECT source_message FROM runs WHERE id=?',ca).source_message;
  s.run('UPDATE messages SET body=?,attachment=? WHERE id=?','A_TASK\nPARENT_SHARED_MEMORY_OLD',
    json({type:'delegated_task',task:'A_TASK',sharedMemories:['PARENT_SHARED_MEMORY_OLD']}),childSource);
  const child=buildRunLedger(s,{conversationId:a,runId:ca});
  assert.equal(child.markdown.includes('PARENT_SHARED_MEMORY_OLD'),false);
  assert.equal(child.counts.requests,1);
  assert.ok(child.markdown.includes('A_RETURNED.md'));
  for(const hidden of ['ROOT_PRIVATE_GOAL','MAIN_FILE.md','B_UNRETURNED.md','UNRELATED.md','B_PRIVATE_NAME'])
    assert.equal(child.markdown.includes(hidden),false,hidden);
  const parent=buildRunLedger(s,{conversationId:'iris',runId:root});
  assert.equal(parent.counts.requests,3);
  assert.equal(parent.counts.artifacts,2);
  assert.ok(parent.markdown.includes(own.filename));assert.ok(parent.markdown.includes(fa.filename));
  for(const hidden of ['B_UNRETURNED.md','UNRELATED_ROLE_PRIVATE','CHILD_RETURN_BODY_NOT_ACCOUNTING','PRIVATE_BODY_'])
    assert.equal(parent.markdown.includes(hidden),false,hidden);
  s.run("UPDATE actions SET signature='broken' WHERE id=?",da);
  const damaged=buildRunLedger(s,{conversationId:'iris',runId:root});
  assert.equal(damaged.counts.requests,2);
  assert.equal(damaged.markdown.includes(fa.filename),false);
});

test('memory references retain historical versions without exporting current bodies or parent private facts',t=>{
  const f=fixture(t),{s}=f,a=f.role('reviewer');
  const root=f.run('iris','record source'),child=f.run(a,'approved task',{root,parent:root});
  const source=s.get('SELECT source_message FROM runs WHERE id=?',root).source_message,mid=id();
  s.run('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',mid,'iris','LATER_PRIVATE_CORRECTION',source,hash('record source'),'synthetic',2,'active',f.at);
  s.message('iris','assistant','historical reply',{runId:root,memoryRefs:[{id:mid,revision:1},{id:mid,revision:2}]});
  s.message(a,'user','approved narrow handoff',{runId:child,memoryRefs:[{id:mid,revision:1}]});
  const parent=buildRunLedger(s,{conversationId:'iris',runId:root});
  assert.match(parent.markdown,/第 1 版 \| 之后被更正，现为第 2 版/);
  assert.match(parent.markdown,/第 2 版 \| 版本一致/);
  assert.equal(parent.markdown.includes('LATER_PRIVATE_CORRECTION'),false);
  const delegated=buildRunLedger(s,{conversationId:a,runId:child});
  assert.equal(delegated.markdown.includes(mid),false);
  assert.equal(delegated.markdown.includes('LATER_PRIVATE_CORRECTION'),false);
  s.run('UPDATE messages SET body=? WHERE id=?','CORRUPT_SOURCE',source);
  assert.match(buildRunLedger(s,{conversationId:'iris',runId:root}).markdown,/来源无法核验/);
  s.run("UPDATE memories SET state='deleted' WHERE id=?",mid);
  assert.match(buildRunLedger(s,{conversationId:'iris',runId:root}).markdown,/已撤回或失效/);
  s.run("INSERT INTO meta VALUES(?,?)",'connection_floor:iris','1');
  s.run("UPDATE conversations SET segment=1 WHERE id='iris'");
  const out=buildRunLedger(s,{conversationId:'iris',runId:root});
  assert.equal(out.markdown.includes('record source'),false);
  assert.equal(out.markdown.includes(mid),false);
});

test('local month separates dictation and restore holds, not_sent and malformed measurement without private names',t=>{
  const f=fixture(t),{s}=f;
  const root=f.run('iris','SECRET_MONTH_GOAL');
  const now=new Date('2026-12-15T00:00:00Z');
  s.run("INSERT INTO audits VALUES(?,?,?,?,?)",id(),null,'DictationClaimed',json({period:'2026-12',upperCost:1000}),f.at);
  let month=buildPeriodLedger(s,{now});
  assert.match(month.markdown,/听写：1 次/);
  assert.match(month.markdown,/0 项待核实（其中 0 项结果完全未知）/);
  s.run("INSERT INTO meta VALUES('recovery_charge_hold',?)",json({period:'2026-12',amount:2000}));
  month=buildPeriodLedger(s,{now});assert.match(month.markdown,/恢复保守占额/);
  f.request(root,'not_sent',null);
  const task=buildRunLedger(s,{conversationId:'iris',runId:root});
  assert.match(task.markdown,/确认未发送 \| — \| 未发送 · 不计入占额/);
  assert.equal(task.counts.upperCost,0);
  f.request(root,'settled',null);
  month=buildPeriodLedger(s,{now});
  assert.equal(month.counts.measured,null);
  assert.match(month.markdown,/已确认费用 待核实/);
  assert.equal(month.markdown.includes('SECRET_MONTH_GOAL'),false);
  assert.equal(month.markdown.includes('每一次请求都有回执'),false);
});


test('an unapproved child cannot add uncertainty notices to its parent ledger', t=>{
  const f=fixture(t), childConversation=f.role('fixture role');
  const parent=f.run('iris','![cover](https://example.invalid/picture)');
  const child=f.run(childConversation,'independent synthetic task',{root:parent,parent});
  f.request(child,'unknown',null);
  f.s.run("UPDATE runs SET state='interrupted' WHERE id=?",parent);
  const result=buildRunLedger(f.s,{conversationId:'iris',runId:parent});
  assert.equal(result.counts.requests,0);
  assert.doesNotMatch(result.markdown,/有模型请求的用量待核实/);
  assert.equal(result.markdown.includes('![cover]('),false);
  assert.ok(result.markdown.includes('cover'));
  f.delegate(parent,child);
  assert.match(buildRunLedger(f.s,{conversationId:'iris',runId:parent}).markdown,/有模型请求的用量待核实/);
});
