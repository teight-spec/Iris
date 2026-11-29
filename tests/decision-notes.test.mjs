import test from 'node:test';
import assert from 'node:assert/strict';
import {decisionNoticesFor, interruptSentences, correctionWithdrawalSentence, remoteNoReceiptSentence} from '../core/conversation-records.mjs';

test('interrupted notices keep the heaviest sentence first and list the rest', () => {
  const notes = decisionNoticesFor({
    state: 'interrupted',
    actions: [{state: 'remote_unknown'}, {state: 'revoked'}, {state: 'remote_not_sent'}],
    requests: [{state: 'unknown'}, {state: 'not_sent'}]
  });
  assert.equal(notes[0].text, interruptSentences.sentNoReceipt);
  assert.deepEqual(notes.map(n => n.key), ['sentNoReceipt', 'approvedNotSent', 'revoked', 'unsent']);
  assert.equal(notes.find(n => n.key === 'revoked').text, '上次中断，未重发。待你核对的操作已撤回，仍可在执行记录里查看。要按修正继续，还是先看执行记录？');
  assert.equal(notes.find(n => n.key === 'revoked').text.includes('不是已删除'), false);
  assert.match(notes[0].text, /可能已计费/);
  assert.match(notes[0].text, /不能当成没发生或已撤销/);
});

test('an unsent interrupt does not claim the remote may have executed', () => {
  const notes = decisionNoticesFor({state: 'interrupted', requests: [{state: 'not_sent'}]});
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, interruptSentences.unsent);
  assert.doesNotMatch(notes[0].text, /可能已执行/);
});

test('correction withdrawal states the broad stop, not a per-approval narrowing', () => {
  const notes = decisionNoticesFor({
    state: 'cancelled',
    reason: '来源已更正或撤回，旧工作停止',
    actions: [{state: 'revoked'}, {state: 'remote_unknown'}]
  });
  assert.equal(notes[0].text, correctionWithdrawalSentence);
  assert.match(notes[0].text, /不是按每条批准是否用到该事实/);
  assert.match(notes[0].text, /不保证远端没有发生/);
  assert.equal(notes[1].text, remoteNoReceiptSentence);
  assert.equal(notes.some(n => n.key === 'revoked'), false);
});
