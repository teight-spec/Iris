import assert from 'node:assert/strict';
import {approve, done, requestsFor, runState, send, text, tool, usage, wait, withRuntime} from '../harness.mjs';

// A plain turn: one request, one answer, nothing pending. If this ever starts
// needing two calls, every cost estimate in the app is wrong by a factor.
export default {
  name: 'plain answer costs exactly one request',
  purpose: 'the boring path stays boring',
  async run() {
    let calls = 0;
    await withRuntime(async function* () {
      calls += 1;
      yield text('好的。');
      yield usage(120, 30);
      yield done();
    }, async (runtime) => {
      const sent = send(runtime, '早上好');
      await wait(() => runState(runtime, sent.runId).state === 'completed', 'completion');
      const requests = requestsFor(runtime, sent.runId);
      assert.equal(calls, 1, 'a single turn must not fan out');
      assert.deepEqual(requests.map((row) => row.state), ['settled']);
    });
  }
};
