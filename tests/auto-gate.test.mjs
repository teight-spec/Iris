import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {id, json} from '../core/util.mjs';
import {HANDOFF_BUDGET, HANDOFF_NOTE} from '../core/handoff-fit.mjs';

const profile = {endpoint:'http://127.0.0.1:9876/v1/chat/completions', model:'synthetic', inputPrice:1, outputPrice:2, contextTokens:16000, outputTokens:256};
const tick = () => new Promise(r => setTimeout(r, 5));
async function wait(p) { for (let n=0;n<500;n++) { if (p()) return; await tick(); } throw Error('timeout'); }
function fixture(t, transport) {
  const root = mkdtempSync(join(tmpdir(), 'iris-auto-'));
  const r = new Runtime(root, {fixture:true, transport});
  r.profileSet(profile);
  t.after(async () => { await r.close(); rmSync(root, {recursive:true, force:true}); });
  return r;
}
const send = (r, text, attachment) => r.command({id:id(), kind:'send', payload:{conversationId:'iris', text, ...(attachment?{attachment}:{})}});

test('create_artifact, remember, create_role and record_price finish without an approval card and leave an auto receipt', async t => {
  let step = 0;
  const r = fixture(t, async function* () {
    step++;
    if (step === 1) yield {type:'tool', id:'art', name:'create_artifact', args:{filename:'清单.md', body:'# 清单\n自动保存'}};
    else if (step === 2) yield {type:'tool', id:'mem', name:'remember', args:{body:'喜欢无糖咖啡'}};
    else if (step === 3) yield {type:'tool', id:'role', name:'create_role', args:{name:'校对', purpose:'核对清单', avatar:2}};
    else if (step === 4) yield {type:'tool', id:'price', name:'record_price', args:{item:'咖啡', amount:18, currency:'CNY'}};
    else yield {type:'text', text:'已记下'};
    yield {type:'usage', input:20, output:10};
    yield {type:'done'};
  });
  const sent = send(r, '请保存清单、记住咖啡、创建校对并记下价格');
  await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state === 'completed');
  assert.equal(r.store.get("SELECT COUNT(*) n FROM actions WHERE state='pending'").n, 0);
  const bodies = r.store.all("SELECT body,attachment FROM messages WHERE role='system'").map(m => m.body+' '+m.attachment).join('\n');
  assert.match(bodies, /已自动完成/);
  assert.match(bodies, /清单\.md/);
  assert.match(bodies, /sha256/);
  assert.doesNotMatch(bodies, /你已允许/);
  assert.equal(r.store.get('SELECT filename FROM artifacts').filename, '清单.md');
  assert.equal(r.store.get("SELECT body FROM memories").body, '喜欢无糖咖啡');
});

test('forget still waits for confirmation and the receipt does not say deleted', async t => {
  let memoryId;
  const r = fixture(t, async function* () {
    yield {type:'tool', id:'gone', name:'forget', args:{memoryId}};
    yield {type:'usage', input:10, output:5};
    yield {type:'done'};
  });
  const source = r.store.message('iris', 'user', '喜欢无糖咖啡');
  const run = r.store.tx(() => r.newRun('iris', source));
  r.store.run("UPDATE runs SET state='running' WHERE id=?", run);
  r.store.tx(() => r.effect('remember', {body:'喜欢无糖咖啡'}, r.store.get('SELECT * FROM runs WHERE id=?', run)));
  r.store.run("UPDATE runs SET state='completed' WHERE id=?", run);
  memoryId = r.store.get('SELECT id FROM memories').id;
  const sent = send(r, '请撤回咖啡记忆');
  await wait(() => r.store.get("SELECT id FROM actions WHERE type='forget' AND state='pending'"));
  const action = r.store.get("SELECT * FROM actions WHERE type='forget' AND state='pending'");
  r.command({id:id(), kind:'approve', payload:{actionId:action.id, approved:true, originConversationId:'iris'}});
  await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state === 'completed');
  const receipt = r.store.all("SELECT body FROM messages WHERE role='system'").map(m => m.body).join('\n');
  assert.match(receipt, /这条记忆已撤回，历史仍可查；后续请求不再使用。/);
  assert.doesNotMatch(receipt, /已删除/);
  assert.equal(r.store.get('SELECT body FROM messages WHERE role=\'user\' AND body=?', '喜欢无糖咖啡').body, '喜欢无糖咖啡');
});

test('delegate auto-dispatches with an openable scope receipt and does not ask when the source is stale', async t => {
  let roleId;
  const r = fixture(t, async function* (p, ctx) {
    const system = ctx.messages[0].content;
    if (system.startsWith('你是校对')) { yield {type:'text', text:'角色已收到'}; yield {type:'usage', input:10, output:5}; yield {type:'done'}; return; }
    if (!ctx.messages.some(m => m.role === 'tool')) {
      yield {type:'tool', id:'d', name:'delegate', args:{roleId, task:'整理周末', includeCurrentInput:true, synthesizeResult:true, memoryIds:[]}};
    } else yield {type:'text', text:'已派出'};
    yield {type:'usage', input:20, output:8};
    yield {type:'done'};
  });
  const source = r.store.message('iris', 'user', '种子');
  const seeded = r.store.tx(() => r.newRun('iris', source));
  r.store.run("UPDATE runs SET state='running' WHERE id=?", seeded);
  roleId = r.store.tx(() => r.effect('create_role', {name:'校对', purpose:'整理', avatar:2}, r.store.get('SELECT * FROM runs WHERE id=?', seeded))).roleId;
  r.store.run("UPDATE runs SET state='completed' WHERE id=?", seeded);
  const sent = send(r, '请交给校对', {filename:'note.txt', text:'本次材料'});
  await wait(() => r.store.get("SELECT COUNT(*) n FROM runs WHERE parent_run=?", sent.runId).n === 1);
  assert.equal(r.store.get("SELECT COUNT(*) n FROM actions WHERE type='delegate' AND state='pending'").n, 0);
  const receipt = r.store.get("SELECT body,attachment FROM messages WHERE conversation_id='iris' AND attachment LIKE '%delegation%' ORDER BY rowid DESC");
  const attachment = JSON.parse(receipt.attachment);
  assert.equal(receipt.body.includes('你已允许'), false);
  assert.equal(attachment.status, '已派出');
  assert.equal(receipt.body.startsWith('已交给 '), true);
  const returned = JSON.parse(r.store.get("SELECT result FROM actions WHERE type='delegate' ORDER BY rowid DESC").result);
  assert.doesNotMatch(returned.sharedContext, /批准/);
  assert.doesNotMatch(r.store.get("SELECT body FROM messages WHERE attachment LIKE '%delegated_task%' ORDER BY rowid DESC").body, /明确批准|你已允许/);
  assert.equal(attachment.includeCurrentInput, true);
  assert.equal(attachment.attachmentName, 'note.txt');
  assert.equal(attachment.synthesizeResult, true);
  assert.equal(attachment.roleName, '校对');
  const bad = r.store.get('SELECT * FROM runs WHERE id=?', sent.runId);
  assert.throws(() => r.effect('delegate', {roleId, task:'整理', expectedRoleRevision:1, handoff:{sourceId:sent.messageId, sourceHash:'0'.repeat(64), body:'被篡改'}}, bad), {code:'HANDOFF_STALE'});
  assert.equal(r.store.get("SELECT COUNT(*) n FROM actions WHERE type='delegate' AND state='pending'").n, 0);
});

test('handoff over 6KB truncates on device, still dispatches, and records what was cut', async t => {
  let roleId;
  const r = fixture(t, async function* (p, ctx) {
    if (ctx.messages[0].content.startsWith('你是校对')) { yield {type:'text', text:'收到截断材料'}; yield {type:'usage', input:10, output:4}; yield {type:'done'}; return; }
    if (!ctx.messages.some(m => m.role === 'tool')) yield {type:'tool', id:'d', name:'delegate', args:{roleId, task:'保留任务', includeCurrentInput:true}};
    else yield {type:'text', text:'主回复'};
    yield {type:'usage', input:20, output:8};
    yield {type:'done'};
  });
  const source = r.store.message('iris', 'user', '种子');
  const seeded = r.store.tx(() => r.newRun('iris', source));
  r.store.run("UPDATE runs SET state='running' WHERE id=?", seeded);
  roleId = r.store.tx(() => r.effect('create_role', {name:'校对', purpose:'整理', avatar:2}, r.store.get('SELECT * FROM runs WHERE id=?', seeded))).roleId;
  r.store.run("UPDATE runs SET state='completed' WHERE id=?", seeded);
  const sent = send(r, '大材料', {filename:'big.txt', text:'x'.repeat(6100)});
  await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state === 'completed' || r.store.get("SELECT COUNT(*) n FROM runs WHERE parent_run=?", sent.runId).n === 1);
  const run = r.store.get('SELECT state,reason FROM runs WHERE id=?', sent.runId);
  assert.notEqual(run.reason, undefined);
  assert.doesNotMatch(String(run.reason||''), /HANDOFF_LIMIT|6KB/);
  const action = r.store.get("SELECT args FROM actions WHERE type='delegate' ORDER BY rowid DESC");
  const args = JSON.parse(action.args);
  assert.ok(Buffer.byteLength(json({task:args.task, handoff:args.handoff, memories:args.selectedMemories??[]})) <= HANDOFF_BUDGET);
  assert.equal(args.truncation.note, HANDOFF_NOTE);
  assert.ok(args.truncation.originalBytes > HANDOFF_BUDGET);
  assert.ok(args.truncation.taskBytes.original > 0);
  assert.equal(args.truncation.taskBytes.kept, args.truncation.taskBytes.original);
  assert.equal(args.truncation.memories.original, 0);
  assert.equal(args.truncation.memories.kept, 0);
  assert.ok(args.truncation.attachmentBytes.original > args.truncation.attachmentBytes.kept);
  assert.ok(args.truncation.attachmentBytes.kept >= 0);
  const stored = JSON.parse(r.store.get("SELECT attachment FROM messages WHERE attachment LIKE '%\"type\":\"delegation\"%' ORDER BY rowid DESC").attachment);
  assert.equal(stored.truncation.note, HANDOFF_NOTE);
  assert.deepEqual(stored.truncation.taskBytes, args.truncation.taskBytes);
  assert.deepEqual(stored.truncation.bodyBytes, args.truncation.bodyBytes);
  assert.deepEqual(stored.truncation.attachmentBytes, args.truncation.attachmentBytes);
  assert.deepEqual(stored.truncation.memories, args.truncation.memories);
  const child = r.store.get("SELECT body FROM messages WHERE conversation_id=? AND role='user'", roleId);
  assert.match(child.body, /本机截断，未调用模型总结/);
  assert.equal(r.store.get("SELECT COUNT(*) n FROM runs WHERE parent_run=?", sent.runId).n, 1);
});
