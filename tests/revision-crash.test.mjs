import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const fixture = fileURLToPath(new URL('./fixtures/revision-crash.mjs', import.meta.url));

function launch(directory, stage, outcome) {
  const messages = [];
  const child = fork(fixture, [directory, stage, outcome], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  // Never collect provider/reasoning text in test output; IPC contains only safe facts.
  child.on('message', message => messages.push(message));
  const exit = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({code, signal}));
  });
  return {child, messages, exit};
}

async function waitFor(checkpoint) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (checkpoint()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error('Synthetic child did not reach its bounded checkpoint');
}

for (const outcome of ['returned', 'unknown']) {
  test(`real SIGKILL + Flash + work.revise preserves ${outcome} effect boundary`, {
    timeout: 15000,
  }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'iris-revision-crash-'));
    const ownedChildren = [];
    t.after(async () => {
      // Only ChildProcess objects created by this test are ever signalled.
      for (const owned of ownedChildren) {
        if (owned.child.exitCode === null && owned.child.signalCode === null) {
          owned.child.kill('SIGKILL');
        }
        await owned.exit;
      }
      rmSync(directory, {recursive: true, force: true});
    });

    const first = launch(directory, 'seed', outcome);
    ownedChildren.push(first);
    await waitFor(() => first.messages.some(message =>
      message.type === 'ready' || message.type === 'failure'));
    assert.equal(first.messages.some(message => message.type === 'failure'), false,
      'Initial synthetic runtime must reach its crash checkpoint');
    assert.equal(first.messages.filter(message => message.type === 'remote-dispatch').length, 1,
      'Exactly one remote-client invocation occurs before the crash');

    first.child.kill('SIGKILL');
    assert.equal((await first.exit).signal, 'SIGKILL',
      'This is a hard process death, not Runtime.close or a simulated state mutation');

    const second = launch(directory, 'reopen', outcome);
    ownedChildren.push(second);
    const end = await second.exit;
    assert.equal(end.code, 0, 'Reopened synthetic runtime must verify the revision');
    assert.equal(second.messages.some(message => message.type === 'failure'), false);
    assert.equal(second.messages.filter(message => message.type === 'remote-dispatch').length, 0,
      'Revising the same operation must never invoke the remote client again');
    const verified = second.messages.find(message => message.type === 'verified');
    assert.equal(verified?.noOldReasoning, true);
    assert.equal(verified?.noOldToolReplay, true);
    assert.equal(verified?.localToolReceipt, true);
    assert.equal(verified?.newTaskCalls, 2);
  });
}
