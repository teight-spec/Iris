import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../core/runtime.mjs';
import {Dictation} from '../core/dictation.mjs';
import {Recovery, inspectDatabase} from '../core/recovery.mjs';
import {profileInput} from '../core/provider.mjs';
import {buildRunLedger} from '../core/ledger.mjs';
import {verifyLocalModel} from '../core/local-bindings.mjs';
import {RemoteMCP} from '../core/mcp.mjs';
import {id, json, time} from '../core/util.mjs';

const profile = {
  endpoint: 'http://127.0.0.1:9876/v1/chat/completions',
  model: 'synthetic-audit',
  inputPrice: 1,
  outputPrice: 2,
  contextTokens: 16000,
  outputTokens: 256
};

async function wait(predicate, label = 'condition') {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for ' + label);
}

test('concurrent foreground runs queue cleanly without microtask starvation and drain in order', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'iris-audit-queue-'));
  let releaseFirst, enteredFirst;
  const firstPending = new Promise(resolve => { releaseFirst = resolve; });
  const firstEntered = new Promise(resolve => { enteredFirst = resolve; });
  const seen = [];
  const r = new Runtime(dir, {
    fixture: true,
    transport: async function* (_p, ctx) {
      const userText = ctx.messages.at(-1).content;
      seen.push(userText);
      if (userText === 'first-main') {
        enteredFirst();
        await firstPending;
      }
      yield {type: 'text', text: 'reply:' + userText};
      yield {type: 'usage', input: 10, output: 5};
      yield {type: 'done'};
    }
  });
  t.after(async () => {
    await r.close();
    rmSync(dir, {recursive: true, force: true});
  });
  r.profileSet(profile);

  const first = r.command({id: id(), kind: 'send', payload: {conversationId: 'iris', text: 'first-main'}});
  await firstEntered;
  const second = r.command({id: id(), kind: 'send', payload: {conversationId: 'prices', text: 'second-prices'}});

  // Yield briefly to timers/I/O: if capacity deferral spun in microtasks, this timer would starve.
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(r.store.get('SELECT state FROM runs WHERE id=?', first.runId).state, 'running');
  assert.equal(r.store.get('SELECT state FROM runs WHERE id=?', second.runId).state, 'queued');
  assert.deepEqual(seen, ['first-main']);

  releaseFirst();
  await wait(() =>
    r.store.get('SELECT state FROM runs WHERE id=?', first.runId).state === 'completed' &&
    r.store.get('SELECT state FROM runs WHERE id=?', second.runId).state === 'completed',
    'both queued runs complete');
  assert.deepEqual(seen, ['first-main', 'second-prices']);
});

test('dictation spanning a UTC month boundary keeps matching period across claim, completion and restore inspection', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'iris-audit-dictation-'));
  let now = Date.parse('2026-11-30T23:59:59.500Z');
  t.mock.timers.enable({apis: ['Date'], now});
  const r = new Runtime(dir, {fixture: true});
  t.after(async () => {
    t.mock.timers.reset();
    await r.close();
    rmSync(dir, {recursive: true, force: true});
  });
  r.profileSet(profile);
  const d = new Dictation(r, {
    transport: async () => {
      // Cross month boundary into 2026-12 while request is in flight.
      t.mock.timers.setTime(Date.parse('2026-12-01T00:00:01.000Z'));
      return Response.json({text: '跨月听写'});
    }
  });
  d.save({endpoint: 'http://127.0.0.1:9876/v1/audio/transcriptions', model: 'synthetic-asr', minutePriceCNY: 1});
  const arm = d.arm('iris');
  const result = await d.transcribe({
    token: arm.token,
    conversationId: 'iris',
    base64: Buffer.from('SYNTHETIC AUDIO').toString('base64'),
    mime: 'audio/webm',
    consent: true
  });
  assert.equal(result.text, '跨月听写');
  const claimed = JSON.parse(r.store.get("SELECT detail FROM audits WHERE type='DictationClaimed'").detail);
  const completed = JSON.parse(r.store.get("SELECT detail FROM audits WHERE type='DictationCompleted'").detail);
  assert.equal(claimed.period, '2026-11');
  assert.equal(completed.period, '2026-11');
  assert.equal(r.store.usage(null, '2026-11').dictationUnknown, 0);
  assert.equal(r.store.usage(null, '2026-12').dictationCalls, 0);
  assert.doesNotThrow(() => inspectDatabase(join(dir, 'iris.sqlite')));
});

test('invalid recovery_charge_hold preserves known request subtotal and rejects invalid months', t => {
  const dir = mkdtempSync(join(tmpdir(), 'iris-audit-hold-'));
  const r = new Runtime(dir, {fixture: true});
  t.after(async () => {
    await r.close();
    rmSync(dir, {recursive: true, force: true});
  });
  r.profileSet(profile);
  const period = time().slice(0, 7);
  const source = r.store.message('iris', 'user', 'settled');
  const runId = r.newRun('iris', source);
  r.store.run('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id(), runId, runId, period, 'settled', 100, 50, 200, 20, 10, 40,
    profileInput(profile, {fixture: true}).fingerprint, time(), json(profileInput(profile, {fixture: true})));
  r.store.run("INSERT INTO meta VALUES('recovery_charge_hold',?)", JSON.stringify({period, amount: 'bad'}));
  const invalidAmount = r.store.usage(null, period);
  assert.equal(invalidAmount.recoveryHold, null);
  assert.equal(invalidAmount.recoveryHoldInvalid, true);
  assert.equal(invalidAmount.budgetBlocked, true);
  assert.equal(invalidAmount.committed, null);
  assert.equal(invalidAmount.knownCommitted, 40);

  r.store.run("UPDATE meta SET value=? WHERE key='recovery_charge_hold'", JSON.stringify({period: '2026-99', amount: 100}));
  const invalidMonth = r.store.usage(null, period);
  assert.equal(invalidMonth.recoveryHoldInvalid, true);
  assert.equal(invalidMonth.budgetBlocked, true);
});

test('endpointInput rejects trailing-dot and .internal hostnames', () => {
  for (const endpoint of [
    'https://localhost./v1/chat/completions',
    'https://model.local./v1/chat/completions',
    'https://model.internal/v1/chat/completions'
  ]) {
    assert.throws(() => profileInput({
      endpoint, model: 'fixture', inputPrice: 1, outputPrice: 2, contextTokens: 8192, outputTokens: 256
    }), {code: 'ENDPOINT_INVALID'});
  }
});

test('buildRunLedger distinguishes exact 256 requests from truncated 257+ requests', t => {
  const dir = mkdtempSync(join(tmpdir(), 'iris-audit-ledger-'));
  const r = new Runtime(dir, {fixture: true});
  t.after(async () => {
    await r.close();
    rmSync(dir, {recursive: true, force: true});
  });
  r.profileSet({...profile, inputPrice: 0, outputPrice: 0});
  const s = r.store;
  const source = s.message('iris', 'user', 'exact 256');
  const runId = r.newRun('iris', source);
  s.run("UPDATE runs SET state='completed' WHERE id=?", runId);
  const snap = json(r.profile);
  const insert = s.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  s.tx(() => {
    for (let i = 0; i < 256; i++) {
      insert.run(id(), runId, runId, '2026-12', 'settled', 100, 64, 0, 10, 5, 0, r.profile.fingerprint, time(), snap);
    }
  });
  const exact = buildRunLedger(s, {conversationId: 'iris', runId});
  assert.equal(exact.counts.requests, 256);
  assert.equal(exact.counts.upperCost, 0);
  assert.equal(exact.counts.measuredCost, 0);

  insert.run(id(), runId, runId, '2026-12', 'settled', 100, 64, 0, 10, 5, 0, r.profile.fingerprint, time(), snap);
  const over = buildRunLedger(s, {conversationId: 'iris', runId});
  assert.equal(over.counts.requests, 256);
  assert.equal(over.counts.upperCost, null);
  assert.equal(over.counts.measuredCost, null);
});

test('Recovery.export cleans up plaintext backup-staging directory and Store.tx preserves original error', t => {
  const root = mkdtempSync(join(tmpdir(), 'iris-audit-export-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const recovery = new Recovery(root);
  const r = new Runtime(recovery.storePath(), {fixture: true});
  t.after(() => r.close());
  const target = join(root, 'backup.irisbackup');
  recovery.export(r.store, target, 'synthetic long passphrase');
  assert.equal(existsSync(join(root, 'backup-staging')), true);
  assert.deepEqual(readdirSync(join(root, 'backup-staging')), []);

  assert.throws(() => r.store.tx(() => {
    r.store.db.exec('ROLLBACK');
    throw Object.assign(new Error('original failure'), {code: 'ORIGINAL_ERR'});
  }), {code: 'ORIGINAL_ERR'});
});

test('verifyLocalModel and RemoteMCP reject cleanly on premature connection close', async t => {
  const server = createServer((req, res) => {
    res.writeHead(200, {'content-type': 'application/json'});
    res.write(req.url === '/v1/models' ? '{"data":[{"id":"partial"' : '{"jsonrpc":"2.0"');
    setTimeout(() => req.socket.destroy(), 10);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  await assert.rejects(() => verifyLocalModel(base + '/v1/chat/completions', 'partial'),
    e => ['LOCAL_BINDING_NETWORK', 'LOCAL_BINDING_FORMAT'].includes(e.code));
  const mcp = new RemoteMCP({fixture: true});
  await assert.rejects(() => mcp.post(base + '/mcp', {jsonrpc: '2.0', id: '1', method: 'initialize', params: {}}),
    e => ['MCP_INTERRUPTED', 'MCP_PROTOCOL', 'MCP_NETWORK'].includes(e.code));
});

test('finishing an explicit transcription frees its execution slot for one queued chat', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'iris-audit-slot-'));
  let releaseAudio;
  const audioPending = new Promise(resolve => { releaseAudio = resolve; });
  let audioCalls = 0, chatCalls = 0;
  const r = new Runtime(dir, {fixture: true, transport: async function* () {
    chatCalls++;
    yield {type: 'text', text: 'Synthetic chat completed'};
    yield {type: 'usage', input: 8, output: 3};
    yield {type: 'done'};
  }});
  t.after(async () => {
    releaseAudio();
    await r.close();
    rmSync(dir, {recursive: true, force: true});
  });
  r.profileSet(profile);
  const d = new Dictation(r, {transport: async () => {
    audioCalls++;
    await audioPending;
    return Response.json({text: 'Synthetic local transcript'});
  }});
  d.save({endpoint: 'http://127.0.0.1:9876/v1/audio/transcriptions', model: 'synthetic-asr', minutePriceCNY: 1});
  const packet = () => ({
    token: d.arm('iris').token, conversationId: 'iris', consent: true,
    mime: 'audio/webm', base64: Buffer.from('Synthetic audio').toString('base64')
  });
  // Occupancy fixtures stand in for already-running work. Both new operations use real admission.
  for (const slot of ['other-one', 'other-two', 'other-three']) r.controllers.set(slot, new AbortController());
  const selected = packet();
  await assert.rejects(d.transcribe(selected), {code: 'DICTATION_CAPACITY'});
  assert.equal(audioCalls, 0);
  assert.equal(r.store.get("SELECT count(*) n FROM audits WHERE type='DictationClaimed'").n, 0);

  r.controllers.delete('other-three');
  const transcribing = d.transcribe(selected);
  assert.equal(audioCalls, 1);
  const chat = r.command({id: id(), kind: 'send', payload: {conversationId: 'prices', text: 'Wait for a free slot'}});
  const state = () => r.store.get('SELECT state,reason FROM runs WHERE id=?', chat.runId);
  await wait(() => state().reason === '等待本地执行位置', 'chat waits for capacity');
  assert.equal(state().state, 'queued');
  assert.equal(chatCalls, 0);
  releaseAudio();
  assert.equal((await transcribing).text, 'Synthetic local transcript');
  await wait(() => state().state === 'completed', 'queued chat completes without another user action');
  assert.equal(chatCalls, 1);
  assert.equal(r.store.get('SELECT count(*) n FROM requests WHERE run_id=?', chat.runId).n, 1);
  assert.equal(r.store.get("SELECT count(*) n FROM audits WHERE type='DictationClaimed'").n, 1);

  r.controllers.set('other-three', new AbortController());
  const old = packet();
  await assert.rejects(d.transcribe(old), {code: 'DICTATION_CAPACITY'});
  r.command({id: id(), kind: 'new_context', payload: {conversationId: 'iris', expectedEpoch: r.store.conversation('iris').epoch}});
  r.controllers.delete('other-three');
  await assert.rejects(d.transcribe(old), {code: 'DICTATION_CAPTURE_EXPIRED'});
  assert.equal(audioCalls, 1);
});
