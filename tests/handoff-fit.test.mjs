import test from 'node:test';
import assert from 'node:assert/strict';
import {fitHandoff, HANDOFF_BUDGET, HANDOFF_NOTE, utf8Prefix} from '../core/handoff-fit.mjs';
import {json} from '../core/util.mjs';

const handoff = (body, text) => ({sourceId: 's', sourceHash: 'abc', body, ...(text==null?{}:{attachment:{filename:'a.txt', text}})});

function packageBytes(fitted) {
  return Buffer.byteLength(json({task: fitted.task, handoff: fitted.handoff, memories: fitted.memories}));
}

test('packages at or under 6000 bytes are unchanged and do not claim truncation', () => {
  const input = handoff('短原话', '短附件');
  const memories = [{id: 'm', revision: 1, body: '整条记忆'}];
  const fitted = fitHandoff('整理行程', input, memories);
  assert.equal(fitted.truncation, null);
  assert.equal(fitted.task, '整理行程');
  assert.equal(fitted.handoff.body, '短原话');
  assert.equal(fitted.handoff.attachment.text, '短附件');
  assert.equal(fitted.memories.length, 1);
  assert.equal(fitted.memories[0].body, '整条记忆');
});

test('oversized handoff keeps task and whole memories, truncates attachment on device', () => {
  const memories = [{id: 'm1', revision: 2, body: '记忆甲'+'甲'.repeat(40)}, {id: 'm2', revision: 3, body: '记忆乙'+'乙'.repeat(40)}];
  const fitted = fitHandoff('任务正文保持完整', handoff('原话', 'x'.repeat(9000)), memories);
  assert.ok(packageBytes(fitted) <= HANDOFF_BUDGET);
  assert.ok(!fitted.handoff || Buffer.byteLength(json(fitted.handoff)) <= HANDOFF_BUDGET);
  assert.equal(fitted.task, '任务正文保持完整');
  assert.equal(fitted.memories.length, 2);
  assert.equal(fitted.memories[0].body, memories[0].body);
  assert.equal(fitted.memories[1].body, memories[1].body);
  assert.ok(fitted.handoff.attachment.text.length < 9000);
  assert.equal(fitted.truncation.note, HANDOFF_NOTE);
  assert.ok(fitted.truncation.originalBytes > HANDOFF_BUDGET);
  assert.equal(fitted.handoff.truncation.note, HANDOFF_NOTE);
  assert.equal(fitted.handoff.sourceHash, 'abc');
});

test('memories are dropped whole from the end before the task is cut', () => {
  const memories = [1,2,3].map(n => ({id: 'm'+n, revision: n, body: '记'+n+' '+ '中'.repeat(800)}));
  const fitted = fitHandoff('短任务', null, memories);
  assert.ok(packageBytes(fitted) <= HANDOFF_BUDGET);
  assert.ok(fitted.memories.length < 3);
  assert.ok(fitted.memories.every(m => memories.some(original => original.body === m.body)));
  assert.equal(fitted.task, '短任务');
  assert.equal(fitted.truncation.note, HANDOFF_NOTE);
});

test('a task larger than the budget is truncated only after memories and handoff text', () => {
  const fitted = fitHandoff('T'.repeat(9000), handoff('B'.repeat(1000), 'A'.repeat(1000)), [{id:'m', revision:1, body:'M'.repeat(1000)}]);
  assert.ok(packageBytes(fitted) <= HANDOFF_BUDGET);
  assert.ok(fitted.task.length < 9000);
  assert.ok(fitted.task.startsWith('T'));
  assert.equal(fitted.truncation.note, HANDOFF_NOTE);
});

test('utf8 truncation does not split a character', () => {
  const prefix = utf8Prefix('你'.repeat(5), 4);
  assert.equal(Buffer.from(prefix).toString('utf8'), prefix);
  assert.ok('你'.repeat(5).startsWith(prefix));
  assert.ok(Buffer.byteLength(prefix) <= 4);
});
