import assert from 'node:assert/strict';
import {Runtime} from '../../core/runtime.mjs';
import {chatStream} from '../../core/provider.mjs';
import {workPreview} from '../../core/work.mjs';
import {id} from '../../core/util.mjs';

const [directory, stage, outcome] = process.argv.slice(2);
const oldReason = 'synthetic_private_reason_seed';
const profile = {
  endpoint: 'http://127.0.0.1:5999/v1/chat/completions',
  model: 'deepseek-flash', inputPrice: 1, outputPrice: 2,
  contextTokens: 32000, outputTokens: 256,
};
const tool = {
  name: 'submit_work',
  inputSchema: {
    type: 'object', properties: {ticket: {type: 'string'}},
    required: ['ticket'], additionalProperties: false,
  },
};
let requestCount = 0;
const encoder = new TextEncoder();
// Keeps the intentionally hung synthetic runtime alive until its owner kills it.
const keepAlive = setInterval(() => {}, 1000);

function response(delta, finish = 'stop', hang = false) {
  const body = new ReadableStream({
    start(controller) {
      const emit = frame => controller.enqueue(encoder.encode(
        'data: ' + JSON.stringify(frame) + '\n\n'));
      emit({choices: [{index: 0, delta, finish_reason: hang ? null : finish}]});
      if (!hang) {
        emit({choices: [], usage: {prompt_tokens: 240, completion_tokens: 90}});
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      }
    },
  });
  return new Response(body, {status: 200, headers: {'content-type': 'text/event-stream'}});
}

async function fetchImpl(_url, options) {
  // This replaces Fetch only: the real chatStream encoder/parser still executes.
  const body = JSON.parse(options.body);
  assert.equal(body.thinking.type, 'enabled');
  requestCount++;
  if (stage === 'reopen') {
    if (requestCount === 1) {
      assert.equal(body.messages.some(message => message.role === 'tool'), false);
      assert.equal(body.messages.some(message => message.reasoning_content), false);
      assert.equal(JSON.stringify(body.messages).includes(oldReason), false);
    } else {
      const prior = body.messages.findLast(message =>
        message.role === 'assistant' && message.tool_calls);
      // Boolean assertions deliberately avoid emitting reasoning values on failure.
      assert.equal(prior?.reasoning_content === 'new_revision_reason', true);
      const receipt = body.messages.at(-1);
      assert.equal(receipt.role, 'tool');
      assert.equal(receipt.tool_call_id, prior.tool_calls[0].id);
      const local = JSON.parse(receipt.content);
      assert.equal(local.dispatched, false);
      assert.equal(local.previousOutcome, outcome);
      return response({content: '仅核对旧状态，未重复执行。', reasoning_content: 'new_final_reason'});
    }
  } else if (requestCount === 1) {
    return response({content: '合成普通上一问。', reasoning_content: oldReason});
  } else if (body.messages.at(-1)?.role === 'tool') {
    // Known result was persisted before the subsequent model stream is killed.
    process.send({type: 'ready', outcome});
    return response({content: '合成尚未完成的续流', reasoning_content: 'old_after_tool'}, 'stop', true);
  }

  return response({
    reasoning_content: stage === 'seed' ? 'old_tool_reason' : 'new_revision_reason',
    tool_calls: [{
      index: 0, id: stage === 'seed' ? 'old-tool-call' : 'new-tool-call',
      type: 'function', function: {
        name: 'mcp_call',
        arguments: JSON.stringify({toolName: tool.name, inputJson: '{"ticket":"QA-001"}'}),
      },
    }],
  }, 'tool_calls');
}

const runtime = new Runtime(directory, {
  fixture: true,
  transport: (profile, request, options) => chatStream(profile, request, {
    ...options, fixture: true, fetchImpl,
  }),
  mcpClient: {
    async call() {
      // Unknown adapters are intentionally conservatively claimed by production.
      process.send({type: 'remote-dispatch'});
      if (outcome === 'unknown') {
        process.send({type: 'ready', outcome});
        return new Promise(() => {});
      }
      return {
        text: 'SYNTHETIC_RECEIPT', untrustedRemoteText: true, isError: false,
        endpoint: 'http://127.0.0.1:5999/mcp', tool: tool.name,
      };
    },
  },
});
const command = (kind, payload) => runtime.command({id: id(), kind, payload});
async function waitFor(checkpoint) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (checkpoint()) return;
    await new Promise(resolve => setTimeout(resolve, 3));
  }
  throw Error('Bounded synthetic runtime checkpoint timed out');
}

try {
  runtime.profileSet(profile, {continueContextFor: stage === 'reopen' ? 'iris' : null});
  if (stage === 'seed') {
    runtime.mcpSet({endpoint: 'http://127.0.0.1:5999/mcp', tool});
    let sent = command('send', {conversationId: 'iris', text: '先确认合成工作目标。'});
    await waitFor(() => runtime.store.get('SELECT state FROM runs WHERE id=?', sent.runId).state === 'completed');
    sent = command('send', {conversationId: 'iris', text: '提交合成QA-001工单。'});
    await waitFor(() => runtime.store.get("SELECT id FROM actions WHERE state='pending'"));
    const action = runtime.store.get("SELECT * FROM actions WHERE state='pending'");
    command('approve', {
      actionId: action.id, approved: true, originConversationId: 'iris',
      expectedSignature: action.signature,
    });
    // Parent waits for ready IPC and sends SIGKILL; no graceful cleanup here.
  } else {
    const previous = runtime.store.get('SELECT * FROM runs ORDER BY rowid DESC LIMIT 1');
    const preview = workPreview(runtime.store, previous.id, {fixture: true, connected: true});
    assert.equal(preview.recovery.remote[0].state, outcome);
    const next = command('work.revise', {
      runId: previous.id, changes: '只核对状态，不再次提交',
      previewFingerprint: preview.fingerprint, receiptIds: [],
    });
    await waitFor(() => runtime.store.get('SELECT state FROM runs WHERE id=?', next.runId).state === 'completed');
    assert.equal(runtime.store.get("SELECT count(*) n FROM audits WHERE type='RemoteRepeatPrevented'").n, 1);
    assert.equal(runtime.store.get("SELECT count(*) n FROM actions WHERE state='pending'").n, 0);
    assert.equal(requestCount, 2);
    process.send({
      type: 'verified', outcome, newTaskCalls: requestCount,
      noOldReasoning: true, noOldToolReplay: true, localToolReceipt: true,
    });
    await runtime.close();
    clearInterval(keepAlive);
    process.disconnect();
  }
} catch {
  // No exception body, provider messages or reasoning is exposed through IPC.
  process.send({type: 'failure'});
  clearInterval(keepAlive);
  process.exitCode = 1;
  await runtime.close();
  process.disconnect();
}
