'use strict';
const {app,BrowserWindow,ipcMain,session,dialog,safeStorage,nativeImage}=require('electron');const {join,resolve}=require('node:path');const {pathToFileURL}=require('node:url');
const {createProbeController}=require('./address-check.cjs');
const {saveLedger}=require('./save-ledger.cjs');
const addressCheck=createProbeController();
const handoffReconnect=require('./reconnect-handoff.cjs').createHandoffReconnect();
const root=resolve(__dirname,'..');app.setName('Iris');const storage=require('./startup-storage.cjs').prepareStorage(app,process.env.IRIS_NEXT_DATA_DIR);const data=storage.root;app.commandLine.appendSwitch('disable-background-networking');let win,runtime,rooms,dictation,key,recovery,vault,startupError=null,restoreRootKnown=false,maintenance=false,closing=false;const inFlight=new Set();const fixture=process.env.IRIS_NEXT_FIXTURE==='synthetic-local-only'&&!!process.env.IRIS_NEXT_DATA_DIR;
let preparing=false,rendererReady=false,waitingForFlush=null,mcpInspectController=null,lastRestore=null;
async function shutdown(){
 if(closing||preparing)return;preparing=true;
 if(rendererReady&&win&&!win.isDestroyed()&&!win.webContents.isCrashed()&&!startupError){
   const ticket=require('node:crypto').randomUUID();
   const saved=await new Promise(resolve=>{
     const timer=setTimeout(()=>{waitingForFlush=null;resolve(false);},3000);
     waitingForFlush={ticket,finish:ok=>{clearTimeout(timer);waitingForFlush=null;resolve(ok);}};
     win.webContents.send('iris:prepare-close',ticket);
   });
   if(saved)console.info('[Iris lifecycle] DRAFT_FLUSH_CONFIRMED');
   if(!saved){
     const choice=await dialog.showMessageBox(win,{type:'warning',message:'还有草稿未存入本机',detail:'返回可保留当前输入并重试保存。',buttons:['返回草稿','放弃未保存的更改并退出'],defaultId:0,cancelId:0});
     if(choice.response!==1){preparing=false;return;}
     console.info('[Iris lifecycle] UNSAVED_DISCARD_CONFIRMED');
   }
 }
 closing=true;addressCheck.stop();handoffReconnect.stop();mcpInspectController?.abort();key=undefined;const timer=setTimeout(()=>app.exit(1),5000);try{const result=await runtime?.close();console.info('[Iris lifecycle] '+(result?.closed?'STORE_CLOSED':runtime?'STORE_CLOSE_PENDING':'NO_ACTIVE_STORE'));}finally{clearTimeout(timer);app.exit(0);}}
if(!data){
 console.error('[Iris startup] '+storage.code);
 try{dialog.showErrorBox('Iris 无法打开本机资料',storage.detail+'\n\n诊断代码 '+storage.code);}
 finally{app.exit(1);}
}else if(!app.requestSingleInstanceLock()){console.info('[Iris lifecycle] INSTANCE_LOCK_NOT_ACQUIRED');app.quit();}else{app.on('second-instance',()=>{win?.show();win?.focus();});app.whenReady().then(async()=>{const {Runtime}=await import(pathToFileURL(join(root,'core/runtime.mjs')).href);const {Recovery,chargeHoldForRestore}=await import(pathToFileURL(join(root,'core/recovery.mjs')).href);const {CredentialVault}=await import(pathToFileURL(join(root,'core/vault.mjs')).href);const options={fixture,key:()=>key,onChange:()=>{if(win&&!win.isDestroyed())win.webContents.send('iris:changed');}};try{recovery=new Recovery(data);const activeStore=recovery.storePath();
 vault=new CredentialVault(join(data,'vault'),process.platform==='darwin'?safeStorage:null);restoreRootKnown=true;runtime=new Runtime(activeStore,options);const {Rooms}=await import(pathToFileURL(join(root,'core/rooms.mjs')).href);rooms=new Rooms(runtime);const {Dictation}=await import(pathToFileURL(join(root,'core/dictation.mjs')).href);dictation=new Dictation(runtime);}catch(e){startupError=typeof e.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(e.code)?e.code:'STARTUP_FAILED';console.error('[Iris startup] '+startupError);}
 const {probeEndpoint}=await import(pathToFileURL(join(root,'core/provider.mjs')).href);
 const {readSelectedText}=await import(pathToFileURL(join(root,'core/local-text.mjs')).href);
 const copyReader=require('./verify-copy.cjs');
 const copyHelper=app.isPackaged?join(process.resourcesPath,'..','Helpers','iris-copy-check'):join(root,'dist','native','iris-copy-check');
 const pageURL=pathToFileURL(join(root,'dist/index.html')).href;
 const ownFrame=e=>win&&!win.isDestroyed()&&e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame&&e.senderFrame.url===pageURL;
 ipcMain.on('iris:drafts-ready',e=>{if(ownFrame(e)&&!rendererReady){rendererReady=true;console.info('[Iris lifecycle] WINDOW_READY');}});
 ipcMain.on('iris:flush-result',(e,ticket,ok)=>{if(ownFrame(e)&&waitingForFlush?.ticket===ticket)waitingForFlush.finish(ok===true);});const capture=require('./capture-policy.cjs').capturePolicy({getWindow:()=>win,getDictation:()=>dictation,pageURL});session.defaultSession.setPermissionRequestHandler(capture.request);session.defaultSession.setPermissionCheckHandler(capture.check);session.defaultSession.on('will-download',e=>e.preventDefault());
 ipcMain.handle('iris:invoke',async(event,kind,payload={})=>{if(!ownFrame(event))return {ok:false,error:{code:'SENDER_DENIED',message:'请求来源不可用'}};if(typeof kind!=='string'||!payload||typeof payload!=='object'||Array.isArray(payload))return {ok:false,error:{code:'INVALID_INPUT',message:'请求格式不符'}};if(JSON.stringify(payload).length>650000)return {ok:false,error:{code:'INPUT_LIMIT',message:'请求过大'}};const control=(kind==='command'&&payload?.kind==='stop')||kind==='connect.probe.cancel'||kind==='connect.resumeHandoff.cancel';if(inFlight.size>=(control?28:24))return {ok:false,error:{code:'LOCAL_BUSY',message:'本地请求容量暂满，此请求未执行'}};const ticket={};inFlight.add(ticket);try{if(maintenance)throw Object.assign(new Error('本地备份或恢复正在处理，请稍后再试'),{code:'MAINTENANCE_BUSY'});if(startupError){
 const switched=startupError.startsWith('RECOVERY_READY_'),canRestore=restoreRootKnown&&!switched&&startupError!=='RECOVERY_RESTART_REQUIRED';
 if(kind==='snapshot')return {ok:true,result:{startupError,canRestore}};
 if(switched&&kind==='recovery.activate'&&lastRestore&&lastRestore.id===payload.restoreId)return {ok:true,result:{...lastRestore.result,repeated:true}};
 if(kind!=='app.quit'&&(!canRestore||!['recovery.prepare','recovery.activate'].includes(kind)))throw Object.assign(new Error('本地数据需要核验，未创建空库替代'),{code:startupError});}let result;switch(kind){case 'dictation.status':result=dictation.status();break;case 'dictation.save':result=dictation.save(payload);break;case 'dictation.arm':result=dictation.arm(payload.conversationId);break;case 'dictation.cancel':result=dictation.cancel(payload.token);break;case 'dictation.transcribe':result=await dictation.transcribe(payload);break;case 'compose.location':case 'compose.focus':case 'compose.save':{
 const {location,focusDraft,saveDraft}=await import(pathToFileURL(join(root,'core/composition.mjs')).href);
 if(kind==='compose.location'){result=location(runtime.store);break;}
 result=runtime.store.tx(()=>{const out=kind==='compose.focus'?focusDraft(runtime.store,payload.conversationId):saveDraft(runtime.store,payload);if(kind==='compose.save')runtime.store.bump();return out;});break;
 }case 'snapshot':result=runtime.snapshot(payload.conversationId??'iris',payload.revision);break;case 'message.record':{const {messageRecord}=await import(pathToFileURL(join(root,'core/conversation-records.mjs')).href);result=messageRecord(runtime.store,payload);break;}case 'task.record':{const {taskRecord}=await import(pathToFileURL(join(root,'core/conversation-records.mjs')).href);result=taskRecord(runtime.store,payload);break;}case 'context.handoff.preview':result=runtime.previewHandoff(payload);break;case 'firstRetry.preview':result=runtime.reviewFirstRetry(payload);break;
 case 'document.preview':{const {reviewReplyDocument}=await import(pathToFileURL(join(root,'core/reply-document.mjs')).href);result=reviewReplyDocument(runtime.store,payload);break;}
 case 'roleReturn.preview':result=runtime.reviewRoleReturn(payload);break;case 'work.preview':{const {workPreview}=await import(pathToFileURL(join(root,'core/work.mjs')).href);const {revisionDraft}=await import(pathToFileURL(join(root,'core/revision-drafts.mjs')).href);result={...workPreview(runtime.store,payload.runId,{fixture:runtime.fixture,connected:!!runtime.connected}),executionReady:!!runtime.profile&&!!runtime.connected,draft:revisionDraft(runtime.store,payload.runId)};break;}case 'history':result=runtime.store.history(payload.conversationId,payload.before);break;case 'command':result=runtime.command(payload);break;case 'rooms.bindings':result=rooms.bindings();break;
case 'rooms.bind':result=await rooms.bind(payload);break;
case 'rooms.unbind':result=rooms.unbind(payload);break;
case 'rooms.list':result=rooms.list(payload.id);break;case 'rooms.create':result=rooms.create(payload);break;case 'rooms.start':result=rooms.start(payload.id,{resume:payload.resume,acknowledged:payload.acknowledged});break;case 'rooms.pause':result=rooms.pause(payload.id);break;case 'rooms.stop':result=rooms.pause(payload.id,true);break;case 'rooms.publish':result=rooms.publish(payload.id);break;case 'mcp.status':result={configured:!!runtime.mcp,config:runtime.mcp,limits:{rootCalls:4,totalSeconds:15,resultBytes:16000},authenticationSupported:false};break;case 'mcp.inspect':{if(mcpInspectController)throw Object.assign(new Error('正在读取远程工具列表，请稍候'),{code:'MCP_BUSY'});const controller=new AbortController();mcpInspectController=controller;try{result=await runtime.mcpClient.list(payload.endpoint,controller.signal);}finally{if(mcpInspectController===controller)mcpInspectController=null;}break;}case 'mcp.save':result=runtime.mcpSet(payload.config);break;case 'vault.status':result=vault.status();break;case 'vault.retire':result=vault.retire();break;case 'connect.probe':{
 result=await addressCheck.start(payload,probeEndpoint,{fixture});break;
}
case 'connect.probe.cancel':result=addressCheck.cancel(payload);break;
case 'connect.resumeHandoff.cancel':result=handoffReconnect.cancel(payload);break;
case 'connect.resumeHandoff':{
 const owner=runtime;
 result=await handoffReconnect.run({payload,runtime:owner,
  available:()=>owner===runtime&&!closing&&!preparing&&!maintenance&&!startupError&&ownFrame(event),
  loadSavedKey:profile=>vault.load(profile),installKey:value=>{key=value;}});
 break;
}
case 'connect':{handoffReconnect.stop();for(const token of dictation.active.keys())dictation.cancel(token);maintenance=true;try{const {apiKey,continueContextFor=null,saveKey=false,useSavedKey=false,...profile}=payload;if(typeof apiKey!=='string'||apiKey.length>16384||/[\r\n\0]/.test(apiKey))throw Object.assign(new Error('密钥格式不可用'),{code:'KEY_INVALID'});const {profileInput}=await import(pathToFileURL(join(root,'core/provider.mjs')).href);const validated=profileInput(profile,{fixture});if(continueContextFor!==null)runtime.store.conversation(continueContextFor);if(saveKey&&useSavedKey)throw Object.assign(new Error('请选择输入或使用已保存密钥'),{code:'KEY_INVALID'});const chosen=useSavedKey?await vault.load(validated):apiKey;if(saveKey)await vault.save(validated,chosen);result=runtime.profileSet(profile,{continueContextFor});key=chosen||undefined;result.keyPersisted=saveKey||useSavedKey;}finally{maintenance=false;}break;}case 'disconnect':handoffReconnect.stop();addressCheck.stop();mcpInspectController?.abort();for(const token of dictation.active.keys())dictation.cancel(token);key=undefined;result=runtime.disconnect();break;case 'recovery.export':{maintenance=true;try{const chosen=await dialog.showSaveDialog(win,{title:'保存加密备份',defaultPath:'Iris-'+new Date().toISOString().slice(0,10)+'.irisbackup',filters:[{name:'Iris 加密备份',extensions:['irisbackup']}]});result=chosen.canceled?{cancelled:true}:recovery.export(runtime.store,chosen.filePath,payload.passphrase);}finally{maintenance=false;}break;}case 'recovery.prepare':{maintenance=true;try{if(!recovery)throw Object.assign(new Error('数据根目录不可用，请保留当前文件'),{code:'RECOVERY_UNAVAILABLE'});const chosen=await dialog.showOpenDialog(win,{title:'选择加密备份',properties:['openFile'],filters:[{name:'Iris 加密备份',extensions:['irisbackup']}]});result=chosen.canceled?{cancelled:true}:recovery.prepare(chosen.filePaths[0],payload.passphrase);}finally{maintenance=false;}break;}case 'recovery.activate':{handoffReconnect.stop();addressCheck.stop();mcpInspectController?.abort();maintenance=true;try{const chargeHold=chargeHoldForRestore(runtime?.store.usage());if(runtime){const closed=await runtime.close();if(!closed.closed){startupError='RECOVERY_RESTART_REQUIRED';throw Object.assign(new Error('旧请求尚未完全退出，请关闭并重新打开后恢复'),{code:'RECOVERY_RESTART_REQUIRED'});}runtime=null;}key=undefined;try{result=recovery.activate(payload.restoreId,{chargeHold});lastRestore={id:payload.restoreId,result};startupError=result.durabilityUncertain?'RECOVERY_READY_UNCERTAIN':'RECOVERY_READY_RESTART';win.webContents.send('iris:changed');}catch(e){try{runtime=new Runtime(recovery.storePath(),options);const {Rooms}=await import(pathToFileURL(join(root,'core/rooms.mjs')).href);rooms=new Rooms(runtime);const {Dictation}=await import(pathToFileURL(join(root,'core/dictation.mjs')).href);dictation=new Dictation(runtime);startupError=null;}catch{startupError='RECOVERY_REVIEW_REQUIRED';}throw e;}}finally{maintenance=false;}break;}case 'app.quit':result={quitting:true};setImmediate(()=>void shutdown());break;case 'source.read':{const source=runtime.store.get('SELECT m.body,m.created_at,c.name AS conversation_name FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?',payload.sourceId);if(!source)throw Object.assign(new Error('来源消息不可用'),{code:'SOURCE_MISSING'});result=source;break;}case 'ledger.save':case 'ledger.saveMonth':{
 const ops=await import(pathToFileURL(join(root,'core/ledger.mjs')).href);
 const {durableFile}=await import(pathToFileURL(join(root,'core/secure-io.mjs')).href);
 result=await saveLedger({kind,payload,currentRuntime:()=>runtime,available:()=>!closing&&!maintenance&&!startupError,
   choose:options=>dialog.showSaveDialog(win,options),ops,write:durableFile});break;
}
case 'artifact.list':{
 const {listConversationArtifacts}=await import(pathToFileURL(join(root,'core/artifact-list.mjs')).href);
 result=listConversationArtifacts(runtime.store,payload);break;
}
case 'poster.preview':case 'poster.save':{
  const {reviewPoster,savePoster}=await import(pathToFileURL(join(root,'core/poster.mjs')).href);
  result=kind==='poster.preview'?reviewPoster(runtime,rooms,payload):await savePoster(runtime,rooms,payload,{
    choose:options=>dialog.showSaveDialog(win,options),active:()=>!closing&&!maintenance&&!startupError,
    decode:bytes=>nativeImage.createFromBuffer(bytes)
  });break;
}case 'artifact.read':{const a=runtime.artifact(payload.artifactId,payload.conversationId);const {reviewLocalArtifact}=await import(pathToFileURL(join(root,'core/file-delivery.mjs')).href);result={...reviewLocalArtifact(runtime.store,a),copyVerificationAvailable:copyReader.readerAvailable(copyHelper)};break;}case 'artifact.exportHistory':{
  const {exportHistory}=await import(pathToFileURL(join(root,'core/export-receipts.mjs')).href);
  const {object,text}=await import(pathToFileURL(join(root,'core/util.mjs')).href);
  object(payload,['artifactId','conversationId','before']);
  const a=runtime.artifact(payload.artifactId,text(payload.conversationId,100));
  result=exportHistory(runtime.store,a,payload.before);break;
}case 'artifact.save':case 'artifact.verifyCopy':{
  const {handleArtifactCopy}=await import(pathToFileURL(join(root,'core/artifact-copies.mjs')).href);
  result=await handleArtifactCopy(kind,payload,{currentRuntime:()=>runtime,
    available:()=>!closing&&!preparing&&!maintenance&&!startupError&&ownFrame(event),
    saveDialog:options=>dialog.showSaveDialog(win,options),openDialog:options=>dialog.showOpenDialog(win,options),
    canVerify:copyReader.readerAvailable(copyHelper),verify:(path,bytes,digest)=>copyReader.verifyCopy(copyHelper,path,bytes,digest)});
  break;
}case 'attachment.choose':{const chosen=await dialog.showOpenDialog(win,{title:'选择本次消息附带的文本',properties:['openFile'],filters:[{name:'文本资料',extensions:['txt','md','csv','json']} ]});if(chosen.canceled){result={cancelled:true};break;}result=readSelectedText(chosen.filePaths[0]);break;}default:throw Object.assign(new Error('此能力未开放'),{code:'METHOD_DENIED'});}return {ok:true,result};}catch(e){const code=e.code&&/^[A-Z_0-9]+$/.test(e.code)?e.code:'LOCAL_FAILED';return {ok:false,error:{code,message:code==='LOCAL_FAILED'?'本地操作未完成，请保留当前输入':e.message}};}finally{inFlight.delete(ticket);}});
 win=new BrowserWindow({width:1440,height:960,minWidth:320,minHeight:600,title:'Iris',titleBarStyle:'hiddenInset',backgroundColor:'#f8f7f5',webPreferences:{preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,spellcheck:false}});win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',(e,url)=>{if(url!==pageURL)e.preventDefault();});win.webContents.on('will-attach-webview',e=>e.preventDefault());await win.loadURL(pageURL);win.on('close',e=>{e.preventDefault();void shutdown();});});app.on('before-quit',e=>{e.preventDefault();void shutdown();});app.on('window-all-closed',()=>void shutdown());}
