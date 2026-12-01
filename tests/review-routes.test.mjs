import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {saveDraft,readDraft} from '../core/composition.mjs';
import {id,time} from '../core/util.mjs';
import {wait,done,text,tool,usage} from '../evals/harness.mjs';

const connection={endpoint:'http://127.0.0.1:8100/v1/chat/completions',model:'synthetic',inputPrice:1,outputPrice:2,contextTokens:32000,outputTokens:256};
const cmd=(r,kind,payload)=>r.command({id:id(),kind,payload});
const send=(r,cid,body)=>cmd(r,'send',{conversationId:cid,text:body});
const pending=(r,type)=>r.store.get("SELECT * FROM actions WHERE type=? AND state='pending'",type);
const approve=(r,a,cid,yes=true)=>cmd(r,'approve',{actionId:a.id,expectedSignature:a.signature,originConversationId:cid,approved:yes});
function fixture(t,script){
  const dir=mkdtempSync(join(tmpdir(),'iris-review-routes-'));
  let runtime=new Runtime(dir,{fixture:true,transport:script});runtime.profileSet(connection);
  t.after(async()=>{await runtime.close();rmSync(dir,{recursive:true,force:true});});
  return {get r(){return runtime;},async reopen(){await runtime.close();runtime=new Runtime(dir,{fixture:true,transport:script});}};
}

test('two conversations surface locations, never proposal contents; visiting costs nothing and retains an unrelated working draft',async t=>{
  const calls=[];
  const f=fixture(t,async function*(_p,request){
    calls.push(request);
    const last=request.messages.at(-1);
    if(last.role==='tool')yield text('已结束');
    else if(last.content.includes('纸巾'))yield tool('record_price',{item:'纸巾',amount:12,currency:'CNY'});
    else yield tool('create_artifact',{filename:'synthetic.md',body:'他处不可见的合成文稿'});
    yield usage();yield done();
  });
  const r=f.r,topic=cmd(r,'topic.create',{name:'合同'}).conversationId;
  const protectedDraft=()=>readDraft(r.store,'iris');
  r.store.tx(()=>saveDraft(r.store,{conversationId:'iris',expectedRevision:0,body:'还没写完',attachment:{filename:'私用资料.txt',text:'本机，不参与核对'}}));
  const original=protectedDraft();
  send(r,'prices','纸巾 12 元');await wait(()=>pending(r,'record_price'),'price proposal');
  send(r,topic,'请生成合成文稿');await wait(()=>pending(r,'create_artifact'),'file proposal');
  const p=pending(r,'record_price'),a=pending(r,'create_artifact'),routes=r.snapshot('iris').reviewRoutes;
  assert.deepEqual(routes,[{surfaceId:'prices',actionIds:[p.id]},{surfaceId:topic,actionIds:[a.id]}]);
  assert.deepEqual(r.snapshot('iris').actions,[]);
  assert.deepEqual(r.snapshot('prices').actions.map(x=>x.id),[p.id]);
  assert.deepEqual(r.snapshot(topic).actions.map(x=>x.id),[a.id]);
  assert.equal(calls.length,2);
  assert.throws(()=>approve(r,a,'prices'),{code:'APPROVAL_SURFACE'});
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n,0);
  assert.deepEqual(protectedDraft(),original);
  approve(r,p,'prices',false);await wait(()=>!pending(r,'record_price'),'price dismissed');
  assert.deepEqual(r.snapshot('iris').reviewRoutes,[{surfaceId:topic,actionIds:[a.id]}]);
  assert.equal(r.store.get('SELECT count(*) n FROM prices').n,0);
  await f.reopen();
  assert.deepEqual(f.r.snapshot('iris').reviewRoutes,[]);
  assert.deepEqual(readDraft(f.r.store,'iris'),original);
  assert.throws(()=>approve(f.r,a,topic),{code:'APPROVAL_STALE'});
  assert.equal(f.r.store.get('SELECT count(*) n FROM artifacts').n,0);
});

test('child approvals are routed to Iris, not the read-only role; an old parent reference never authorizes its replacement',async t=>{
  const role='role:'+id();let n=0;
  const f=fixture(t,async function*(_p,request){
    n++;
    if(request.messages.at(-1).role==='tool')yield text('已收到');
    else if(request.messages[0].content.startsWith('你是合成校对'))yield tool('create_artifact',{filename:'校对.md',body:'合成正文'});
    else yield tool('delegate',{roleId:role,task:'写校对记录'});
    yield usage();yield done();
  });
  const r=f.r;
  r.store.run("INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,'role',?,2,?)",role,'合成校对','核对合成稿',time());
  send(r,'iris','需要校对');await wait(()=>pending(r,'delegate'),'delegate');
  const parent=pending(r,'delegate'),old=r.snapshot('prices').reviewRoutes;
  assert.deepEqual(old,[{surfaceId:'iris',actionIds:[parent.id]}]);
  approve(r,parent,'iris');await wait(()=>pending(r,'create_artifact'),'child file');
  const child=pending(r,'create_artifact'),before=n;
  assert.equal(child.conversation_id,role);assert.notEqual(child.id,parent.id);
  assert.deepEqual(r.snapshot('prices').reviewRoutes,[{surfaceId:'iris',actionIds:[child.id]}]);
  assert.deepEqual(r.snapshot('iris').actions.map(a=>a.id),[child.id]);assert.equal(n,before);
  assert.throws(()=>approve(r,child,role),{code:'APPROVAL_SURFACE'});
  assert.throws(()=>approve(r,parent,'iris'),{code:'APPROVAL_STALE'});
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n,0);
  approve(r,child,'iris');
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts WHERE conversation_id=?',role).n,1);
  assert.deepEqual(r.snapshot('prices').reviewRoutes,[]);
});

test('consecutive proposals in one run receive different navigable identities, not a permanent session approval',async t=>{
  const f=fixture(t,async function*(_p,request){
    if(request.messages.at(-1).role==='tool')yield text('完毕');
    else{
      yield tool('create_artifact',{filename:'first.md',body:'第一份'});
      yield tool('create_artifact',{filename:'second.md',body:'第二份'});
    }
    yield usage();yield done();
  });
  const r=f.r;
  send(r,'iris','准备两份稿');await wait(()=>pending(r,'create_artifact'),'first proposal');
  const first=pending(r,'create_artifact');
  assert.deepEqual(r.snapshot('prices').reviewRoutes,[{surfaceId:'iris',actionIds:[first.id]}]);
  approve(r,first,'iris',false);
  await wait(()=>{const a=pending(r,'create_artifact');return a&&a.id!==first.id;},'next action in same run');
  const second=pending(r,'create_artifact');assert.equal(second.run_id,first.run_id);
  assert.deepEqual(r.snapshot('prices').reviewRoutes,[{surfaceId:'iris',actionIds:[second.id]}]);
  assert.throws(()=>approve(r,first,'iris'),{code:'APPROVAL_STALE'});
  assert.equal(r.store.get('SELECT count(*) n FROM artifacts').n,0);
  approve(r,second,'iris');
  assert.deepEqual(r.store.all('SELECT filename FROM artifacts').map(a=>a.filename),['second.md']);
});
