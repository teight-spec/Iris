import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runtime} from '../core/runtime.mjs';
import {id} from '../core/util.mjs';
import {tool} from './mcp-fixture.mjs';

const profile = {endpoint:'https://provider.example/v1/chat/completions', model:'synthetic', inputPrice:1, outputPrice:2, contextTokens:16000, outputTokens:256};
const endpoint = 'http://127.0.0.1:5000/mcp';
const wait = async fn => { for (let n=0;n<500;n++) { if (fn()) return; await new Promise(r => setTimeout(r, 5)); } throw Error('timeout'); };
const grantKey = (r, name) => 'mcp_grant:iris:'+name+':'+r.profile.fingerprint+':'+r.mcp.fingerprint;
const readTool = {...tool, name:'read_notes', description:'read-only lookup; no write'};
const listTool = {...tool, name:'list_notes'};
const changedTool = {...readTool, inputSchema:{type:'object', properties:{query:{type:'string', maxLength:80}}, required:['query'], additionalProperties:false}};

test('mcp confirmation is once per tool name, including read-only, and a denial writes no grant', async t => {
  let turn = 0;
  let propose = true;
  let toolName = 'read_notes';
  const calls = [];
  const root = mkdtempSync(join(tmpdir(), 'iris-mcp-grant-'));
  const r = new Runtime(root, {fixture:true, mcpClient:{call:async () => { calls.push(toolName); return {text:'synthetic', isError:false, untrustedRemoteText:true}; }}, transport:async function* () {
    turn++;
    if (propose) { propose = false; yield {type:'tool', id:'m'+turn, name:'mcp_call', args:{toolName, inputJson:'{"query":"x"}'}}; }
    else yield {type:'text', text:'已整理'};
    yield {type:'usage', input:10, output:10};
    yield {type:'done'};
  }});
  const ask = text => { propose = true; return r.command({id:id(), kind:'send', payload:{conversationId:'iris', text}}); };
  t.after(async () => { await r.close(); rmSync(root, {recursive:true, force:true}); });
  r.profileSet(profile);
  r.mcpSet({endpoint, tool:readTool});
  const firstKey = grantKey(r, 'read_notes');
  const denied = ask('只读查找，先拒绝');
  await wait(() => r.store.get("SELECT id FROM actions WHERE run_id=? AND type='mcp_call' AND state='pending'", denied.runId));
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', firstKey), undefined);
  assert.equal(r.store.get("SELECT COUNT(*) n FROM meta WHERE key LIKE 'mcp_grant:%'").n, 0);
  assert.equal(calls.length, 0);
  const deniedAction = r.store.get("SELECT * FROM actions WHERE run_id=? AND state='pending'", denied.runId);
  r.command({id:id(), kind:'approve', payload:{actionId:deniedAction.id, approved:false, originConversationId:'iris'}});
  await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', denied.runId).state === 'completed');
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', firstKey), undefined);
  assert.equal(r.store.get("SELECT COUNT(*) n FROM meta WHERE key LIKE 'mcp_grant:%'").n, 0);
  assert.equal(calls.length, 0);
  const still = ask('拒绝后再次只读查找');
  await wait(() => r.store.get("SELECT id FROM actions WHERE run_id=? AND type='mcp_call' AND state='pending'", still.runId));
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', firstKey), undefined);
  assert.equal(calls.length, 0);
  const action = r.store.get("SELECT * FROM actions WHERE run_id=? AND state='pending'", still.runId);
  r.command({id:id(), kind:'approve', payload:{actionId:action.id, approved:true, originConversationId:'iris'}});
  await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', still.runId).state === 'completed');
  assert.ok(r.store.get('SELECT key FROM meta WHERE key=?', firstKey));
  assert.equal(calls.length, 1);

  const second = ask('再查找同一工具');
  await wait(() => r.store.get('SELECT state FROM runs WHERE id=?', second.runId).state === 'completed');
  const secondActions = r.store.all("SELECT state FROM actions WHERE run_id=? AND type='mcp_call'", second.runId);
  assert.equal(secondActions.length, 1);
  assert.equal(secondActions.filter(a => a.state === 'pending').length, 0);
  const receipt = r.store.get("SELECT body, attachment FROM messages WHERE run_id=? AND role='system' AND body='已自动完成'", second.runId);
  assert.equal(receipt.body, '已自动完成');
  assert.match(receipt.attachment, /mcp_receipt/);
  assert.equal(calls.length, 2);

  const profileKeyBefore = r.profile.fingerprint;
  r.profileSet({...profile, model:'other-model'});
  assert.notEqual(r.profile.fingerprint, profileKeyBefore);
  const profileKey = grantKey(r, 'read_notes');
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', profileKey), undefined);
  const afterProfile = ask('换连接后再查找');
  await wait(() => r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'", afterProfile.runId));
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', profileKey), undefined);
  assert.equal(calls.length, 2);

  const configBefore = r.mcp.fingerprint;
  r.mcpSet({endpoint, tool:changedTool});
  assert.equal(r.mcp.tool.name, 'read_notes');
  assert.notEqual(r.mcp.fingerprint, configBefore);
  const configKey = grantKey(r, 'read_notes');
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', configKey), undefined);
  const afterConfig = ask('配置变了再查找');
  await wait(() => r.store.get("SELECT id FROM actions WHERE run_id=? AND state='pending'", afterConfig.runId));
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', configKey), undefined);
  assert.equal(calls.length, 2);

  toolName = 'list_notes';
  r.mcpSet({endpoint, tool:listTool});
  const nameKey = grantKey(r, 'list_notes');
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', nameKey), undefined);
  const other = ask('换一个工具名');
  await wait(() => r.store.get("SELECT id FROM actions WHERE run_id=? AND type='mcp_call' AND state='pending'", other.runId));
  assert.equal(r.store.get('SELECT key FROM meta WHERE key=?', nameKey), undefined);
  assert.equal(r.store.get("SELECT COUNT(*) n FROM actions WHERE run_id=? AND state='pending'", other.runId).n, 1);
  assert.equal(calls.length, 2);
});
