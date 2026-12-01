import assert from 'node:assert/strict';
import {buildRunLedger} from '../../core/ledger.mjs';
import {approve, done, requestsFor, runState, send, text, tool, usage, wait, withRuntime} from '../harness.mjs';

// The core promise: a side effect waits for a person, then happens once. This
// case drives the whole loop — proposal, approval, write, ledger — and checks the
// price row exists exactly once.
export default {
  name: 'a price is recorded once, after approval, and shows in the ledger',
  purpose: 'proposal → approval → effect → evidence',
  async run() {
    let calls = 0;
    await withRuntime(async function* () {
      calls += 1;
      if (calls === 1) {
        yield tool('record_price', {item: '咖啡豆', amount: 88, currency: 'CNY', date: '2026-11-30'}, 'price-1');
        yield usage(200, 40);
        yield done();
        return;
      }
      yield text('已记下。');
      yield usage(180, 20);
      yield done();
    }, async (runtime) => {
      const sent = send(runtime, '记一下：咖啡豆 88 元，昨天买的');
      await wait(() => runtime.store.get("SELECT * FROM actions WHERE state='pending' AND type='record_price'"), 'proposal');
      const action = runtime.store.get("SELECT * FROM actions WHERE state='pending' AND type='record_price'");
      assert.equal(runState(runtime, sent.runId).state, 'waiting_approval');

      approve(runtime, action);
      await wait(() => runState(runtime, sent.runId).state === 'completed', 'completion after approval');

      const prices = runtime.store.all('SELECT * FROM prices');
      assert.equal(prices.length, 1, 'one approval must produce one row');
      assert.equal(prices[0].amount_minor, 8800, 'amounts are stored in minor units');
      assert.equal(runtime.store.get("SELECT * FROM actions WHERE type='record_price'").state, 'approved');

      const ledger = buildRunLedger(runtime.store, {conversationId: 'iris', runId: sent.runId});
      assert.match(ledger.markdown, /共 2 次模型请求/);
      assert.doesNotMatch(ledger.markdown, /已确认费用/);
      assert.match(ledger.markdown, /估算|估价/);
      assert.match(ledger.markdown, /这次任务没有留下无法核实的记录/);
      assert.deepEqual(requestsFor(runtime, sent.runId).map((row) => row.state), ['settled', 'settled']);
    });
  }
};
