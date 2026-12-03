import {_electron as electron,expect} from '@playwright/test';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync,realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {startThreadProvider} from '../tests/thread-provider.mjs';
import {startMCP} from '../tests/mcp-fixture.mjs';

const require=createRequire(import.meta.url);
const pkgVersion=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const packageArgIndex=process.argv.indexOf('--package');
const packaged=packageArgIndex!==-1;
const appDir=packaged?process.argv[packageArgIndex+1]:null;
if(packaged&&(!appDir||appDir.startsWith('-')))throw Error('Pass the absolute Iris.app bundle path after --package');
const prefix=packaged?'history-app':'history-native';
const root=mkdtempSync(join(tmpdir(),'iris-r8-history-'));
const provider=await startThreadProvider(), mcp=await startMCP({delay:30000});
const report={entry:packaged?'packaged Mac app':'Electron main entry',provider:'synthetic HTTP/SSE loopback',passed:[],failed:[],screens:[],viewports:[],pageErrors:[]};
let app,page,crashed=false;
const connected=async (model,first=false,continueCurrent=false)=>{
  await page.getByRole('button',{name:'设置',exact:true}).click();
  const d=page.getByRole('dialog',{name:'设置'});
  await d.getByLabel('API 地址',{exact:true}).fill(provider.endpoint);
  await d.getByLabel('模型 ID',{exact:true}).fill(model);
  await d.getByLabel('输入单价').fill('1');await d.getByLabel('输出单价').fill('2');
  if(first){await d.getByText('上下文与输出上限',{exact:true}).click();await d.getByLabel('上下文 token 上限').fill('32000');}
  await d.getByLabel('允许此连接处理我发送的消息及明确选择的资料').check();
  if(continueCurrent) await d.getByLabel('沿用当前会话已授权的聊天、记忆与成果').check();
  const calls=provider.requests.length;
  await d.getByRole('button',{name:'保存连接',exact:true}).click();await expect(d.getByRole('status')).toContainText('尚未发送');
  await page.keyboard.press('Escape');assert.equal(provider.requests.length,calls);
};
async function launch(){
  app=await electron.launch({executablePath:packaged?join(appDir,'Contents/MacOS/Electron'):require('electron'),
    args:packaged?[]:[resolve('electron/main.cjs')],env:{...process.env,IRIS_NEXT_DATA_DIR:root,IRIS_NEXT_FIXTURE:'synthetic-local-only'},timeout:45000});
  page=await app.firstWindow();page.on('pageerror',e=>report.pageErrors.push(e.message));
  await page.getByRole('textbox',{name:'给 Iris 的消息'}).waitFor();
  const metadata=await app.evaluate(({app})=>({version:app.getVersion(),path:app.getAppPath(),arch:process.arch,store:app.getPath('userData')}));
  if(packaged){assert.equal(metadata.version,pkgVersion);assert.equal(realpathSync(metadata.path),realpathSync(join(appDir,'Contents/Resources/app')),'exact launched bundle');}
  assert.equal(realpathSync(metadata.store),realpathSync(join(root,'electron')),'isolated app userData');assert.equal(metadata.arch,'arm64');
  report.app={version:metadata.version,arm64:true,isolated:true};
}
async function size(w,h){
  await app.evaluate(({BrowserWindow},[w,h])=>BrowserWindow.getAllWindows()[0].setContentSize(w,h),[w,h]);
  await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(w);
  const bounds=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth}));
  assert.ok(bounds.scrollWidth<=bounds.width+1,'window overflow '+w);report.viewports.push(bounds);
}
async function shot(name){
  const file='evidence/'+prefix+'-'+name+'.png';
  await page.screenshot({path:file,scale:'css',animations:'disabled'});report.screens.push(file);
}
const snapshot=async()=>page.evaluate(async()=> (await window.iris.invoke('snapshot',{conversationId:'iris'})).result);
async function send(value){
  await page.getByRole('textbox',{name:'给 Iris 的消息'}).fill(value);
  await page.getByRole('button',{name:'发送消息',exact:true}).click();
}
async function allow(title){
  const region=page.getByRole('region',{name:title,exact:true});
  await region.getByRole('button',{name:'允许这一次',exact:true}).click();
}
const respond=()=>page.locator('.message.assistant').last();
const noWork=()=>expect(page.locator('.workbar')).toHaveCount(0);
const notes=()=>mcp.requests.filter(x=>x.rpc.method==='tools/call').length;
try{
  await launch();await size(1120,760);await shot('entry');
  const box=await page.locator('.empty').boundingBox(), editor=await page.locator('.composer').boundingBox();
  assert.ok(editor.y-(box.y+box.height)<65,'opening prompt/composer disconnected');
  await connected('Fixture-A',true);
  await send('记住我的交付偏好：校样发在周一上午，首选 PDF。');
  await allow('记住这条信息');await expect(page.getByRole('region',{name:'记住这条信息'})).toContainText('校样格式');
  await allow('记住这条信息');await expect(respond()).toContainText('分别记下');await noWork();
  const goal='根据记忆整理本周校样安排，做成附件。';
  await send(goal);await allow('保存这份附件');await expect(respond()).toContainText('已保存');await noWork();
  const first=await snapshot();const file=first.artifacts[0];const originalRun=file.run_id;
  const modelAnswer=first.messages.findLast(m=>m.run_id===originalRun && m.role==='assistant' && m.body);
  await send('把这份校样安排另存为另一份附件，等我核对。');
  await expect(page.getByRole('region',{name:'保存这份附件'})).toBeVisible();
  const pending=(await snapshot()).actions[0];const beforeEdit=provider.requests.length;
  await page.getByRole('button',{name:'查看记忆记录 · 校样交付：周一上午',exact:true}).click();
  let dialog=page.getByRole('dialog',{name:'记忆记录',exact:true});
  await dialog.getByRole('button',{name:'更正这条记忆'}).click();await dialog.getByLabel('更正内容').fill('校样交付：周三下午');
  await dialog.getByRole('button',{name:'保存更正'}).click();await expect(dialog.getByRole('status')).toContainText('第 2 版');
  await expect(dialog).toContainText('当时保存 · 第 1 版');await expect(dialog).toContainText('当前记录 · 第 2 版');await shot('correction');
  await page.keyboard.press('Escape');await noWork();
  assert.equal(provider.requests.length,beforeEdit);
  const corrected=await snapshot();
  assert.equal(corrected.artifacts.length,1);assert.equal(corrected.runs.find(r=>r.id===pending.run_id).state,'cancelled');assert.equal(corrected.actions.length,0);
  const rejected=await page.evaluate(async a=>window.iris.invoke('command',{id:crypto.randomUUID(),kind:'approve',payload:{actionId:a.id,originConversationId:'iris',approved:true,expectedSignature:a.signature}}),pending);
  assert.equal(rejected.error.code,'APPROVAL_STALE');assert.equal(provider.requests.length,beforeEdit);
  report.passed.push('direct local correction from original chat receipt cancels a waiting save; delayed approval has no effect, zero provider requests and no second file');
  async function oldReply(){
    // Locate the reply by its visible content and inspect the record associated with that exact message.
    await page.locator('.message.assistant').filter({hasText:modelAnswer.body}).first().getByRole('button',{name:'回复依据'}).click();
    const d=page.getByRole('dialog',{name:'回复依据',exact:true});
    await expect(d).toContainText('Fixture-A');await expect(d).toContainText('周一上午');
    await expect(d).toContainText('周三下午');await expect(d).toContainText('校样格式：PDF');
    await expect(d).toContainText('输入 180 / 输出 47 token');return d;
  }
  await oldReply();await shot('reply-record');await page.keyboard.press('Escape');
  await app.close();app=null;await launch();
  await expect(page.getByRole('button',{name:'连接模型',exact:true})).toBeVisible();
  assert.equal(provider.requests.length,beforeEdit);
  await oldReply();await page.keyboard.press('Escape');await connected('Fixture-B');
  assert.equal(provider.requests.length,beforeEdit);
  await send('换一个话题。');await expect(respond()).toContainText('从这里开始');await noWork();
  const firstB=provider.requests.find(q=>q.model==='Fixture-B');
  assert.ok(!/周一|周三|PDF|校样安排\.md|交付偏好/.test(JSON.stringify(firstB.messages)),'old user data entered new default model context');
  await send('只查询本连接可用的校样记忆。');await expect(respond()).toContainText('返回 0 条');await noWork();
  await oldReply();await page.keyboard.press('Escape');
  report.passed.push('old reply keeps original model, reported token counts and past/current fact versions across real restart and model switch; new default connection receives no prior chat, file label or facts');
  await page.getByRole('button',{name:'任务与成果',exact:true}).click();
  await page.locator('.inspector .result-row').filter({hasText:'校样安排.md'}).click();
  dialog=page.getByRole('dialog',{name:'校样安排.md',exact:true});await expect(dialog).toContainText('历史成果');
  await expect(dialog.locator('.artifact-body')).toContainText('周一上午');
  await dialog.getByRole('button',{name:'继续这项任务'}).click();
  dialog=page.getByRole('dialog',{name:'按修正继续',exact:true});
  await expect(dialog).toContainText('Fixture-B');await expect(dialog).toContainText('周三下午');await expect(dialog).toContainText('校样格式：PDF');
  await dialog.getByLabel('本次修正').fill('按更正后的交付日更新本周安排。');
  const beforeRevise=provider.requests.length;await dialog.getByRole('button',{name:'确认并继续',exact:true}).click();
  await allow('保存这份附件');await expect(respond()).toContainText('已保存');await noWork();
  const revised=await snapshot();assert.equal(revised.artifacts.length,2);
  const freshFile=revised.artifacts.find(a=>a.id!==file.id);
  const fresh=await page.evaluate(async id=>(await window.iris.invoke('artifact.read',{artifactId:id})).result,freshFile.id);
  assert.ok(fresh.current && fresh.body.includes('周三下午') && fresh.body.includes('PDF'));
  const transfer=provider.requests.slice(beforeRevise);
  assert.ok(transfer.every(q=>q.model==='Fixture-B'&&!JSON.stringify(q.messages).includes('周一上午')));
  assert.ok(transfer.some(q=>JSON.stringify(q.messages).includes('周三下午')));
  const oldFile=await page.evaluate(async id=>(await window.iris.invoke('artifact.read',{artifactId:id})).result,file.id);
  assert.equal(oldFile.current,false);assert.equal(oldFile.task.runId,freshFile.run_id);assert.equal(oldFile.task.revision,2);
  report.passed.push('from an older attachment, review the receiving connection and the two exact current facts; only confirmation sends the revised task; immutable first file resolves to the new head');
  await send('换一个话题，只在当前段保留记号「雪松页签」。');await expect(respond()).toContainText('从这里开始');await noWork();
  await connected('Fixture-C',false,true);await send('接着刚才的话题。');await expect(respond()).toContainText('隔离验收服务的回复');await noWork();
  const continued=provider.requests.find(q=>q.model==='Fixture-C');
  assert.ok(continued && JSON.stringify(continued.messages).includes('雪松页签'),'continued segment omitted its own message');
  assert.ok(!JSON.stringify(continued.messages).includes('周一上午'),'opt-in reopened an older excluded segment');
  await oldReply();await page.keyboard.press('Escape');
  report.passed.push('explicitly carrying the current segment to a third model sends its marker on the next request only, keeps the earlier excluded segment closed, and preserves A attribution');
  await send('试一下没有开放的排版工具。');
  await expect(page.locator('.message-outcome').filter({hasText:'未开放'})).toBeVisible();await noWork();
  assert.equal((await snapshot()).actions.length,0);assert.equal((await snapshot()).artifacts.length,2);
  report.passed.push('unrecognized benign tool request through real provider parser creates no approval and no effect');
  await page.getByRole('button',{name:'设置',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'设置',exact:true});await dialog.getByRole('tab',{name:'工具 MCP'}).click();
  await dialog.getByLabel('MCP 地址').fill(mcp.endpoint);await dialog.getByRole('checkbox',{name:/允许向此地址/}).check();
  await dialog.getByRole('button',{name:'读取工具列表'}).click();await dialog.getByLabel('固定一项工具').selectOption('0');
  await dialog.getByRole('button',{name:'固定工具',exact:true}).click();await expect(dialog.getByRole('status')).toContainText('已固定');
  await page.keyboard.press('Escape');
  await send('请向样例笔记索引查询校样交付。');await allow('调用这项远程工具');
  await expect.poll(notes).toBe(1);const callsBeforeCrash=provider.requests.length;
  const proc=app.process(),closed=app.waitForEvent('close');assert.ok(proc.pid>1 && proc.pid!==process.pid);
  proc.kill('SIGKILL');await closed;app=null;crashed=true;
  await launch();assert.equal(notes(),1);assert.equal(provider.requests.length,callsBeforeCrash);
  await expect(page.getByRole('region',{name:'当前任务'})).toContainText('已中断');
  await expect(page.locator('.work-outcome')).toContainText('没有回执');
  const previousFailure=page.locator('.message-outcome').filter({hasText:'未开放'});
  await previousFailure.getByRole('button',{name:'执行记录'}).click();
  await expect(page.getByRole('dialog',{name:'执行记录'})).toContainText('没有开放的排版工具');
  await page.keyboard.press('Escape');
  await page.locator('.work-outcome').getByRole('button',{name:'执行记录'}).click();
  dialog=page.getByRole('dialog',{name:'执行记录'});await expect(dialog).toContainText('结果未知');await expect(dialog).toContainText('search_notes');
  await shot('unknown-receipt');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'按修正继续',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'按修正继续'})).toContainText('上次远程调用可能已执行');
  await page.keyboard.press('Escape');await connected('Fixture-C');
  assert.equal(notes(),1);assert.equal(provider.requests.length,callsBeforeCrash);assert.equal((await snapshot()).actions.length,0);
  report.passed.push('force-quit only the isolated app after synthetic remote receipt of the approved call; restart and reconnect preserve unknown outcome and never replay the single remote call');
  await size(390,720);await page.locator('.work-outcome').getByRole('button',{name:'执行记录'}).click();
  dialog=page.getByRole('dialog',{name:'执行记录'});assert.ok(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await shot('narrow-record');await page.keyboard.press('Escape');await expect(page.locator('.work-outcome .record-link')).toBeFocused();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await size(1120,760);await shot('return');assert.deepEqual(report.pageErrors,[]);
  report.passed.push('real native window resize, narrow record sheet, focus return, 200% zoom and clean renderer error log');
  report.status='passed';report.syntheticModelCalls=provider.requests.length;report.remoteToolCalls=notes();
}catch(e){report.status='failed';report.failed.push(e.stack);if(page)try{await shot('failure');}catch{}process.exitCode=1;}
finally{
  if(app)await app.close();
  await provider.close();await mcp.close();
  report.fixtureCrashOnly=crashed;
  writeFileSync('evidence/'+prefix+'-journey.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,passed:report.passed,failed:report.failed}));
  if(report.status==='passed')rmSync(root,{recursive:true,force:true});
}
