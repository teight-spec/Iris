import assert from 'node:assert/strict';
import {buildRunLedger} from '../../core/ledger.mjs';
import {done, requestsFor, runState, send, text, tool, usage, wait, withRuntime} from '../harness.mjs';

// The model asks for a side effect and then the stream dies. The honest outcome
// is "not sent" for a proposal that never ran, and the task must not be retried
// on its own — this is the case that decides whether the receipts mean anything.
export default {
  name: 'a broken stream leaves an honest record instead of a silent retry',
  purpose: 'interruption stays visible and un-retried',
  async run() {
    let calls = 0;
    await withRuntime(async function* () {
      calls += 1;
      if (calls === 1) {
        yield tool('create_artifact', {filename: '结果.md', body: '# 结果\n'}, 'artifact-1');
        yield usage(200, 40);
        yield done();
        return;
      }
      // Second call: the provider dies mid-answer, with no `done` event.
      yield text('正在写');
      throw new Error('socket closed');
    }, async (runtime) => {
      const sent = send(runtime, '把结果整理成附件');
      await wait(() => runtime.store.get("SELECT * FROM actions WHERE state='pending'"), 'proposal');

      const action = runtime.store.get("SELECT * FROM actions WHERE state='pending'");
      runtime.command({
        id: 'eval-approve',
        kind: 'approve',
        payload: {actionId: action.id, approved: true, originConversationId: 'iris'}
      });

      await wait(() => ['failed', 'interrupted'].includes(runState(runtime, sent.runId).state), 'failure');
      const states = requestsFor(runtime, sent.runId).map((row) => row.state);
      assert.equal(states.includes('unknown'), true, 'a stream that never finished is not settled');
      assert.equal(runtime.store.get('SELECT COUNT(*) n FROM runs WHERE parent_run IS NOT NULL').n, 0);

      const ledger = buildRunLedger(runtime.store, {conversationId: 'iris', runId: sent.runId});
      assert.match(ledger.markdown, /未收到完整回执/, 'the unknown request is named, not counted');
      assert.equal(runtime.store.get('SELECT COUNT(*) n FROM artifacts').n, 1,
        'the approved effect still happened and stays in the record');
      assert.equal(ledger.counts.unknown, 1);
      assert.equal(calls, 2, 'the app must not retry by itself');
    });
  }
};
