import {visitPriceReview} from '../tests/review-route-journey.mjs';
import {seedReviewHistory,reviewFromHistory} from '../tests/history-review.mjs';
import {_electron as electron,expect} from '@playwright/test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {startComposeFixture} from '../tests/compose-provider.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),require=createRequire(import.meta.url);
const pkgVersion=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const [, ,mode,outputDir,appPath]=process.argv;
if(!['dev','package'].includes(mode)||!outputDir||(mode==='package'&&!appPath))throw Error('Expected dev|package, evidence folder and optional exact bundle');
const out=resolve(outputDir),bundle=appPath&&realpathSync(appPath),data=mkdtempSync(join(tmpdir(),'iris-r8-synthetic-'));
mkdirSync(out,{recursive:true});
const file=join(data,'采购单.txt'),original='商品：燕麦片\r\n数量：2 袋\r\n金额：32.80 元\r\n批号：雪松页签';
const mainText='根据这份采购单记下本次购买。',paper='纸巾 12 元',finalEdit='先保留这份采购草稿，周末再决定。';
const handoff=join(data,'交接原文.md'),handoffText='时间：周三下午\n交付：带目录的 PDF\n核验字：海棠';
writeFileSync(file,original);writeFileSync(handoff,handoffText);
const provider=await startComposeFixture(),log={mode,bundle,fixture:'loopback, deterministic; real app IPC, SQLite, approvals and renderer. Only the native picker choice and the fault-dialog reply are predetermined.',launches:[],journeys:[],screens:[]};
let app,page,db,stage='launch';
const button=name=>page.getByRole('button',{name,exact:true}),editor=()=>page.locator('#message');
const saved=()=>expect(page.locator('.draft-status')).toContainText('草稿已存本机');
const title=()=>page.locator('#page-title');
const snapshot=cid=>page.evaluate(async id=>(await window.iris.invoke('snapshot',{conversationId:id})).result,cid);
const screen=async name=>{await page.screenshot({path:join(out,name+'.png'),scale:'css',animations:'disabled'});log.screens.push(name);};
const done=(name,facts={})=>{log.journeys.push({name,requests:provider.requests.length,...facts});};
async function launch(){
  app=await electron.launch({executablePath:bundle?join(bundle,'Contents/MacOS/Electron'):require('electron'),
    args:bundle?[]:[join(root,'electron/main.cjs')],env:{...process.env,IRIS_NEXT_DATA_DIR:data,IRIS_NEXT_FIXTURE:'synthetic-local-only'}});
  page=await app.firstWindow();page.setDefaultTimeout(8000);
  await expect(editor()).toBeEnabled({timeout:12000});
  const info=await app.evaluate(({app,BrowserWindow})=>{BrowserWindow.getAllWindows()[0].setContentSize(1120,760);return {path:app.getAppPath(),version:app.getVersion(),data:app.getPath('userData')};});
  if(bundle){assert.equal(realpathSync(info.path),realpathSync(join(bundle,'Contents/Resources/app')));assert.equal(info.version,pkgVersion);}
  assert.equal(realpathSync(info.data),realpathSync(join(data,'electron')));
  log.launches.push({version:info.version,exactData:true,exactApp:bundle?true:null});
}
async function setPicker(path){await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});},path);}
async function quit(){await app.close();app=null;}
async function inspectFile(submitted=false){
  const opener=submitted?page.locator('.submitted-file').filter({hasText:'采购单.txt'}):button('查看草稿附件 采购单.txt');
  await opener.click();const d=page.getByRole('dialog',{name:'采购单.txt'});await expect(d).toBeVisible();
  assert.equal(await d.locator('pre').textContent(),original);
  await expect(d).toContainText(submitted?'提交时的文本副本':'选取时的文本副本');
  await page.keyboard.press('Escape');await expect(d).toHaveCount(0);await expect(opener).toBeFocused();
}
async function connectFromDraft(model){
  const before=provider.requests.length;await button('连接以发送').click();
  const d=page.getByRole('dialog',{name:'设置'});await d.getByLabel('API 地址',{exact:true}).fill(provider.endpoint);
  await d.getByLabel('模型 ID',{exact:true}).fill(model);await d.getByLabel('输入单价').fill('1');await d.getByLabel('输出单价').fill('2');
  await d.getByLabel('允许此连接处理我发送的消息及明确选择的资料').check();
  await d.getByRole('button',{name:'保存并返回草稿',exact:true}).click();await expect(d).toHaveCount(0);
  await expect(editor()).toBeFocused();await expect(button('发送消息')).toBeEnabled();assert.equal(provider.requests.length,before);
}
async function approve(name){
  const panel=page.getByRole('region',{name});await expect(panel).toBeVisible({timeout:10000});
  await panel.getByRole('button',{name:'允许这一次'}).click();await expect(panel).toHaveCount(0);
  await expect.poll(async()=>{const s=await snapshot((await title().innerText())==='价格记录'?'prices':'iris');return s.runs[0]?.state;}).toBe('completed');
}
async function layout(width,height,zoom){
  await app.evaluate(({BrowserWindow},{width,height,zoom})=>{const w=BrowserWindow.getAllWindows()[0];w.setContentSize(width,height);w.webContents.setZoomFactor(zoom);},{width,height,zoom});
  await expect.poll(()=>page.evaluate(()=>window.innerWidth)).toBe(Math.round(width/zoom));
  const result=await page.evaluate(()=>{
    const body=document.documentElement,area=document.querySelector('.composer'),rect=area.getBoundingClientRect();
    const controls=[...area.querySelectorAll('button,textarea')].filter(e=>e.getBoundingClientRect().width>0);
    return {width:innerWidth,document:body.scrollWidth,composer:[Math.round(rect.x),Math.round(rect.right)],controlsInView:controls.every(e=>{const b=e.getBoundingClientRect();return b.x>=-1&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1&&b.top>=-1;})};
  });
  assert.ok(result.document<=result.width+1,JSON.stringify(result));assert.ok(result.controlsInView,JSON.stringify(result));
  return result;
}
try{
  await launch();db=new DatabaseSync(join(data,'state','iris.sqlite'));db.exec('PRAGMA busy_timeout=3000');seedReviewHistory(db,'prices');
  stage='first use';await button('记一笔价格').click();await expect(title()).toHaveText('价格记录');await button('Iris 主会话').click();
  await button('整理文本文件').waitFor();await screen('01-entry');await setPicker(file);await button('整理文本文件').click();await editor().fill(mainText);await saved();
  await inspectFile();writeFileSync(file,'商品：错误数据\n数量：9 袋\n金额：999.99 元');await inspectFile();
  const invalid=join(data,'空资料.txt');writeFileSync(invalid,'');await setPicker(invalid);await button('添加文本附件').click();
  await expect(page.getByRole('alert')).toContainText('非空文本');await button('关闭错误').click();await inspectFile();
  await screen('02-local-file');done('first-use and changed or invalid original file',{priceEntry:true,exactFrozenText:true,invalidSelectionPreservedOriginal:true});
  stage='occupied target';await button('价格记录').click();await expect(editor()).toHaveValue('');await editor().fill(paper);await saved();
  await button('Iris 主会话').click();await expect(editor()).toHaveValue(mainText);await button('移至价格记录').click();
  const occupied=page.getByRole('dialog',{name:'目标会话已有草稿'});await expect(occupied).toBeVisible();await screen('03-occupied');await page.keyboard.press('Escape');
  await expect(button('移至价格记录')).toBeFocused();await button('移至价格记录').click();await occupied.getByRole('button',{name:'查看目标草稿'}).click();
  await expect(editor()).toHaveValue(paper);assert.equal((await snapshot('iris')).draft.attachment.text,original);
  assert.equal(provider.requests.length,0);done('occupied destination preserved two separate drafts and focus');
  stage='connection and first approval';await connectFromDraft('SYNTHETIC-R8-A');await expect(editor()).toHaveValue(paper);
  seedReviewHistory(db,'iris',140);await button('发送消息').click();await visitPriceReview(page,provider.requests,mainText,{olderReading:true});await reviewFromHistory(page,'记下这笔价格',true);
  await expect.poll(async()=>(await snapshot('prices')).runs[0]?.state).toBe('completed');assert.equal(provider.requests.length,2);
  assert.equal(db.prepare('SELECT amount_minor FROM prices WHERE item=?').get('纸巾').amount_minor,1200);
  assert.ok(!JSON.stringify(provider.requests).includes('雪松页签'));done('save connection -> editable draft -> explicit send -> one approved paper receipt');
  stage='transfer and kill';await button('Iris 主会话').click();await expect(editor()).toHaveValue(mainText);await button('移至价格记录').click();
  await expect(title()).toHaveText('价格记录');await expect(editor()).toHaveValue(mainText);await saved();await inspectFile();
  const empty=(await snapshot('iris')).draft;assert.equal(empty.body,'');assert.equal(empty.attachment,null);
  const own=app.process();const exiting=app.waitForEvent('close');own.kill('SIGKILL');await exiting;app=null;
  await launch();await expect(title()).toHaveText('价格记录');await expect(editor()).toHaveValue(mainText);await inspectFile();await screen('04-resumed');
  const resumedNarrow=await layout(390,720,1);await screen('04b-narrow-file');await inspectFile();await layout(1120,760,1);
  assert.equal(provider.requests.length,2);done('one-step move to empty target and forced process exit',{restoredConversation:'prices',sourceEmpty:true,fileMatches:true,resumedNarrow});
  stage='second connection and delivery';await connectFromDraft('SYNTHETIC-R8-B');
  await editor().press('Enter');await editor().press('Enter',{timeout:1500}).catch(()=>{});
  const approval=page.getByRole('region',{name:'记下这笔价格'});await expect(approval).toContainText('32.80');await screen('05-approval');
  assert.equal(provider.requests.length,3);const wire=JSON.stringify(provider.requests[2]);
  assert.ok(provider.requests[2].messages.some(m=>m.role==='user'&&m.content.includes(mainText)&&m.content.endsWith(original)));
  assert.ok(!wire.includes('999.99')&&!wire.includes('纸巾'));assert.equal(provider.requests[2].model,'SYNTHETIC-R8-B');
  await approve('记下这笔价格');await inspectFile(true);assert.equal((await snapshot('prices')).draft.attachment,null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM prices WHERE item=? AND amount_minor=?').get('燕麦片',3280).n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM prices').get().n,2);assert.equal(provider.requests.length,4);
  await screen('06-price-receipt');done('double send, scoped segment, one reviewed price and submitted file',{amountMinor:3280,priceRows:2});
  stage='narrow and zoom';await button('Iris 主会话').click();await expect(editor()).toHaveValue('');await screen('07-main-after');
  const narrow=await layout(390,720,1);await screen('08-narrow');const zoom=await layout(980,760,2);
  await layout(1120,760,1);done('native window at 390 px and 200% zoom',{narrow,zoom});
  stage='main file deliverable';await setPicker(handoff);await button('添加文本附件').click();await editor().fill('根据随附文字形成一份交接清单。');
  await button('发送消息').click();await approve('保存这份附件');
  const main=(await snapshot('iris'));assert.equal(main.artifacts.length,1);assert.equal(provider.requests.length,6);
  assert.ok(!JSON.stringify(provider.requests.slice(4)).includes('雪松页签'));
  await button('任务与成果').click();await page.locator('.inspector .result-row').filter({hasText:'交接清单.md'}).click();
  const result=page.getByRole('dialog',{name:'交接清单.md'});await expect(result).toContainText('带目录的 PDF');await expect(result).toContainText('海棠');
  await screen('09-artifact');await page.keyboard.press('Escape');await button('关闭任务与成果').click();
  done('main conversation file -> approval -> inspect generated handoff, no price conversation contents');
  stage='oversized input';const over=join(data,'长目录.txt');writeFileSync(over,'目'.repeat(18000));await setPicker(over);
  await button('添加文本附件').click();await editor().fill('请整理目录');await saved();await button('发送消息').click();
  await expect(page.getByRole('alert')).toContainText('超过上下文预算');await expect(editor()).toHaveValue('请整理目录');
  await expect(button('查看草稿附件 长目录.txt')).toBeVisible();assert.equal((await snapshot('iris')).runs.length,1);assert.equal(provider.requests.length,6);
  await button('关闭错误').click();await button('移除附件').click();await editor().fill('');await expect.poll(async()=>(await snapshot('iris')).draft.body).toBe('');
  done('draft exceeds admitted context: zero additional requests or task rows; source and text remain editable');
  stage='normal quit';await button('价格记录').click();await expect(editor()).toHaveValue('');
  await editor().fill(finalEdit);await quit();await launch();await expect(title()).toHaveText('价格记录');await expect(editor()).toHaveValue(finalEdit);done('normal quit immediately after edit retained location and final input');
  stage='save failure';db.exec("CREATE TRIGGER fixture_full BEFORE UPDATE ON drafts BEGIN SELECT RAISE(ABORT,'synthetic full'); END");
  await editor().fill('尚未存入的最后一句');await expect(page.locator('.draft-status')).toContainText('草稿未存好');
  await app.evaluate(({dialog,BrowserWindow})=>{dialog.showMessageBox=async(_w,opt)=>{globalThis.__irisWarning=opt.message;return {response:0};};BrowserWindow.getAllWindows()[0].close();});
  await expect.poll(()=>app.evaluate(()=>globalThis.__irisWarning)).toBe('还有草稿未存入本机');await expect(editor()).toHaveValue('尚未存入的最后一句');
  db.exec('DROP TRIGGER fixture_full');await button('重试').click();await saved();
  assert.equal((await snapshot('prices')).draft.body,'尚未存入的最后一句');done('synthetic storage failure, native close default returns to editable draft, retry persists');
  stage='version conflict';db.exec('BEGIN IMMEDIATE');db.prepare('UPDATE drafts SET body=?,revision=revision+1 WHERE conversation_id=?').run('另一份本机版本','prices');
  await editor().fill('本次保留的输入');db.exec('COMMIT');await expect(page.locator('.draft-status')).toContainText('草稿未存好');
  // The WAL writer can return SQLITE_BUSY while the fixture holds its transaction. Retry reads the newer revision.
  if(await button('重试').isVisible())await button('重试').click();
  await button('核对版本').click();const compare=page.getByRole('dialog',{name:'核对两个草稿版本'});
  await expect(compare).toContainText('另一份本机版本');await expect(compare).toContainText('本次保留的输入');await compare.getByRole('button',{name:'保存当前输入'}).click();
  await expect(compare).toHaveCount(0);await saved();assert.equal((await snapshot('prices')).draft.body,'本次保留的输入');assert.equal(provider.requests.length,6);
  done('concurrent revision requires explicit comparison and resolution');log.status='passed';
}catch(e){log.status='failed';log.failedAt=stage;log.error=String(e.stack??e);if(page&&!page.isClosed()){await screen('failure').catch(()=>{});log.visibleAlerts=await page.getByRole('alert').allTextContents().catch(()=>[]);}process.exitCode=1;}
finally{
  if(db){db.exec('DROP TRIGGER IF EXISTS fixture_full');db.close();}
  if(app){await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});}).catch(()=>{});await quit().catch(()=>{});}
  await provider.close();log.totalSyntheticRequests=provider.requests.length;
  writeFileSync(join(out,'acceptance.json'),JSON.stringify(log,null,2)+'\n');console.log(JSON.stringify({status:log.status,stage,journeys:log.journeys.length,requests:provider.requests.length,error:log.error},null,2));
}
