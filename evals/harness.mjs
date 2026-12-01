import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {id} from '../core/util.mjs';

// The unit suite answers "does this function do what I wrote?". An eval answers
// "does a whole task still end the way it should?" — same scripted model, same
// approvals, judged on the state it leaves behind. Keep the fixtures small; the
// value is that the same script runs before and after a change.

export const profile = {
  endpoint: 'https://provider.example/v1/chat/completions',
  model: 'eval-synthetic',
  inputPrice: 0.5,
  outputPrice: 1.5,
  contextTokens: 16000,
  outputTokens: 1024
};

export const wait = async (fn, label = 'condition') => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};

export const text = (value) => ({type: 'text', text: value});
export const usage = (input = 100, output = 20) => ({type: 'usage', input, output});
export const done = () => ({type: 'done'});
export const tool = (name, args = {}, callId = id()) => ({type: 'tool', id: callId, name, args});

/** Boots one isolated runtime with a scripted transport and always tears it down. */
export async function withRuntime(script, body) {
  const dir = mkdtempSync(join(tmpdir(), 'iris-eval-'));
  const runtime = new Runtime(dir, {transport: script});
  runtime.profileSet(profile);
  try {
    return await body(runtime);
  } finally {
    await runtime.close();
    rmSync(dir, {recursive: true, force: true});
  }
}

export function send(runtime, body, extra = {}) {
  return runtime.command({id: id(), kind: 'send', payload: {conversationId: 'iris', text: body, ...extra}});
}

export function approve(runtime, action) {
  return runtime.command({
    id: id(),
    kind: 'approve',
    payload: {actionId: action.id, approved: true, originConversationId: 'iris'}
  });
}

export function runState(runtime, runId) {
  return runtime.store.get('SELECT state, reason FROM runs WHERE id=?', runId);
}

export function requestsFor(runtime, rootId) {
  return runtime.store.all('SELECT state, cost, upper_cost FROM requests WHERE root_id=?', rootId);
}
