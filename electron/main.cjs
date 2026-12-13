'use strict';

const {app, BrowserWindow, ipcMain, session, dialog, safeStorage, nativeImage} = require('electron');
const {randomUUID} = require('node:crypto');
const {join, resolve} = require('node:path');
const {pathToFileURL} = require('node:url');
const {createProbeController} = require('./address-check.cjs');
const {saveLedger} = require('./save-ledger.cjs');
const {IPC_METHODS, IPC_METHOD_SET} = require('./ipc-methods.cjs');
const {createHandoffReconnect} = require('./reconnect-handoff.cjs');
const {prepareStorage} = require('./startup-storage.cjs');
const {capturePolicy} = require('./capture-policy.cjs');
const copyReader = require('./verify-copy.cjs');

const addressCheck = createProbeController();
const handoffReconnect = createHandoffReconnect();
const root = resolve(__dirname, '..');

app.setName('Iris');
const storage = prepareStorage(app, process.env.IRIS_NEXT_DATA_DIR);
const data = storage.root;
app.commandLine.appendSwitch('disable-background-networking');

let win;
let runtime;
let rooms;
let dictation;
let key;
let recovery;
let vault;
let startupError = null;
let restoreRootKnown = false;
let maintenance = false;
let maintenancePromise = null;
let keyPersisted = false;
let closing = false;
let preparing = false;
let rendererReady = false;
let waitingForFlush = null;
let mcpInspectController = null;
let lastRestore = null;

const inFlight = new Set();
const fixture = process.env.IRIS_NEXT_FIXTURE === 'synthetic-local-only' && !!process.env.IRIS_NEXT_DATA_DIR;
const CONTROL_METHODS = new Set(['connect.probe.cancel', 'connect.resumeHandoff.cancel']);

const coreModules = new Map();
function loadCore(relativePath) {
  let pending = coreModules.get(relativePath);
  if (!pending) {
    pending = import(pathToFileURL(join(root, relativePath)).href);
    coreModules.set(relativePath, pending);
  }
  return pending;
}

async function runMaintenance(task) {
  maintenance = true;
  const op = (async () => task())();
  maintenancePromise = op;
  try {
    return await op;
  } finally {
    maintenance = false;
    if (maintenancePromise === op) maintenancePromise = null;
  }
}

async function flushRendererDraftsBeforeClose() {
  if (!rendererReady || !win || win.isDestroyed() || win.webContents.isCrashed() || startupError) {
    return true;
  }
  const ticket = randomUUID();
  const saved = await new Promise(resolveFlush => {
    const timer = setTimeout(() => {
      waitingForFlush = null;
      resolveFlush(false);
    }, 3000);
    waitingForFlush = {
      ticket,
      finish: ok => {
        clearTimeout(timer);
        waitingForFlush = null;
        resolveFlush(ok);
      },
    };
    win.webContents.send('iris:prepare-close', ticket);
  });
  if (saved) {
    console.info('[Iris lifecycle] DRAFT_FLUSH_CONFIRMED');
    return true;
  }
  const choice = await dialog.showMessageBox(win, {
    type: 'warning',
    message: '还有草稿未存入本机',
    detail: '返回可保留当前输入并重试保存。',
    buttons: ['返回草稿', '放弃未保存的更改并退出'],
    defaultId: 0,
    cancelId: 0,
  });
  if (choice.response !== 1) return false;
  console.info('[Iris lifecycle] UNSAVED_DISCARD_CONFIRMED');
  return true;
}

async function shutdown() {
  if (closing || preparing) return;
  preparing = true;

  const canProceed = await flushRendererDraftsBeforeClose();
  if (!canProceed) {
    preparing = false;
    return;
  }

  closing = true;
  addressCheck.stop();
  handoffReconnect.stop();
  mcpInspectController?.abort();
  key = undefined;
  keyPersisted = false;

  const timer = setTimeout(() => app.exit(1), 6000);
  try {
    if (maintenancePromise) {
      await Promise.race([
        maintenancePromise.catch(() => {}),
        new Promise(resolveTimer => setTimeout(resolveTimer, 4000)),
      ]);
    }
    const result = await runtime?.close();
    const stateLabel = result?.closed ? 'STORE_CLOSED' : runtime ? 'STORE_CLOSE_PENDING' : 'NO_ACTIVE_STORE';
    console.info('[Iris lifecycle] ' + stateLabel);
  } finally {
    clearTimeout(timer);
    app.exit(0);
  }
}

function validateIpcEnvelope(ownFrame, event, kind, payload) {
  if (!ownFrame(event)) {
    return {code: 'SENDER_DENIED', message: '请求来源不可用'};
  }
  if (typeof kind !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {code: 'INVALID_INPUT', message: '请求格式不符'};
  }
  if (!IPC_METHOD_SET.has(kind)) {
    return {code: 'METHOD_DENIED', message: '此能力未开放'};
  }
  let serializedLength = 0;
  try {
    serializedLength = JSON.stringify(payload).length;
  } catch {
    return {code: 'INVALID_INPUT', message: '请求格式不符'};
  }
  if (serializedLength > 650000) {
    return {code: 'INPUT_LIMIT', message: '请求过大'};
  }
  const isControl = (kind === 'command' && payload?.kind === 'stop') || CONTROL_METHODS.has(kind);
  if (inFlight.size >= (isControl ? 28 : 24)) {
    return {code: 'LOCAL_BUSY', message: '本地请求容量暂满，此请求未执行'};
  }
  return null;
}

function resolveStartupErrorGate(kind, payload) {
  if (!startupError) return null;
  const switched = startupError.startsWith('RECOVERY_READY_');
  const canRestore = restoreRootKnown && !switched && startupError !== 'RECOVERY_RESTART_REQUIRED';
  if (kind === 'snapshot') {
    return {ok: true, result: {startupError, canRestore}};
  }
  if (switched && kind === 'recovery.activate' && lastRestore && lastRestore.id === payload.restoreId) {
    return {ok: true, result: {...lastRestore.result, repeated: true}};
  }
  if (kind !== 'app.quit' && (!canRestore || !['recovery.prepare', 'recovery.activate'].includes(kind))) {
    throw Object.assign(new Error('本地数据需要核验，未创建空库替代'), {code: startupError});
  }
  return null;
}

function createIpcHandlers({
  ownFrame,
  copyHelper,
  createCoreServices,
  chargeHoldForRestore,
  probeEndpoint,
  profileInput,
  readSelectedText,
}) {
  const handleCompose = async (payload, _event, kind) => {
    const {location, focusDraft, saveDraft} = await loadCore('core/composition.mjs');
    if (kind === 'compose.location') return location(runtime.store);
    return runtime.store.tx(() => {
      const out =
        kind === 'compose.focus'
          ? focusDraft(runtime.store, payload.conversationId)
          : saveDraft(runtime.store, payload);
      if (kind === 'compose.save') runtime.store.bump();
      return out;
    });
  };

  const handleLedgerSave = async (payload, _event, kind) => {
    const [ops, {durableFile}] = await Promise.all([
      loadCore('core/ledger.mjs'),
      loadCore('core/secure-io.mjs'),
    ]);
    return saveLedger({
      kind,
      payload,
      currentRuntime: () => runtime,
      available: () => !closing && !maintenance && !startupError,
      choose: options => dialog.showSaveDialog(win, options),
      ops,
      write: durableFile,
    });
  };

  const handlePoster = async (payload, _event, kind) => {
    const {reviewPoster, savePoster} = await loadCore('core/poster.mjs');
    if (kind === 'poster.preview') return reviewPoster(runtime, rooms, payload);
    return savePoster(runtime, rooms, payload, {
      choose: options => dialog.showSaveDialog(win, options),
      active: () => !closing && !maintenance && !startupError,
      decode: bytes => nativeImage.createFromBuffer(bytes),
    });
  };

  const handleArtifactCopyRoute = async (payload, event, kind) => {
    const {handleArtifactCopy} = await loadCore('core/artifact-copies.mjs');
    return handleArtifactCopy(kind, payload, {
      currentRuntime: () => runtime,
      available: () => !closing && !preparing && !maintenance && !startupError && ownFrame(event),
      saveDialog: options => dialog.showSaveDialog(win, options),
      openDialog: options => dialog.showOpenDialog(win, options),
      canVerify: copyReader.readerAvailable(copyHelper),
      verify: (path, bytes, digest) => copyReader.verifyCopy(copyHelper, path, bytes, digest),
    });
  };

  return {
    'dictation.status': () => dictation.status(),
    'dictation.save': payload => dictation.save(payload),
    'dictation.arm': payload => dictation.arm(payload.conversationId),
    'dictation.cancel': payload => dictation.cancel(payload.token),
    'dictation.transcribe': payload => dictation.transcribe(payload),

    'compose.location': handleCompose,
    'compose.focus': handleCompose,
    'compose.save': handleCompose,

    snapshot: payload => {
      const result = runtime.snapshot(payload.conversationId ?? 'iris', payload.revision);
      if (result?.connection) {
        result.connection.keyPersisted = Boolean(keyPersisted && result.connection.connected);
      }
      return result;
    },
    'message.record': async payload => {
      const {messageRecord} = await loadCore('core/conversation-records.mjs');
      return messageRecord(runtime.store, payload);
    },
    'task.record': async payload => {
      const {taskRecord} = await loadCore('core/conversation-records.mjs');
      return taskRecord(runtime.store, payload);
    },
    'context.handoff.preview': payload => runtime.previewHandoff(payload),
    'firstRetry.preview': payload => runtime.reviewFirstRetry(payload),
    'document.preview': async payload => {
      const {reviewReplyDocument} = await loadCore('core/reply-document.mjs');
      return reviewReplyDocument(runtime.store, payload);
    },
    'roleReturn.preview': payload => runtime.reviewRoleReturn(payload),
    'work.preview': async payload => {
      const [{workPreview}, {revisionDraft}] = await Promise.all([
        loadCore('core/work.mjs'),
        loadCore('core/revision-drafts.mjs'),
      ]);
      return {
        ...workPreview(runtime.store, payload.runId, {fixture: runtime.fixture, connected: !!runtime.connected}),
        executionReady: !!runtime.profile && !!runtime.connected,
        draft: revisionDraft(runtime.store, payload.runId),
      };
    },
    history: payload => runtime.store.history(payload.conversationId, payload.before),
    command: payload => runtime.command(payload),

    'rooms.bindings': () => rooms.bindings(),
    'rooms.bind': payload => rooms.bind(payload),
    'rooms.unbind': payload => rooms.unbind(payload),
    'rooms.list': payload => rooms.list(payload.id),
    'rooms.create': payload => rooms.create(payload),
    'rooms.start': payload => rooms.start(payload.id, {resume: payload.resume, acknowledged: payload.acknowledged}),
    'rooms.pause': payload => rooms.pause(payload.id),
    'rooms.stop': payload => rooms.pause(payload.id, true),
    'rooms.publish': payload => rooms.publish(payload.id),

    'mcp.status': () => ({
      configured: !!runtime.mcp,
      config: runtime.mcp,
      limits: {rootCalls: 4, totalSeconds: 15, resultBytes: 16000},
      authenticationSupported: false,
    }),
    'mcp.inspect': async payload => {
      if (mcpInspectController) {
        throw Object.assign(new Error('正在读取远程工具列表，请稍候'), {code: 'MCP_BUSY'});
      }
      const controller = new AbortController();
      mcpInspectController = controller;
      try {
        return await runtime.mcpClient.list(payload.endpoint, controller.signal);
      } finally {
        if (mcpInspectController === controller) mcpInspectController = null;
      }
    },
    'mcp.save': payload => runtime.mcpSet(payload.config),

    'vault.status': () => vault.status(),
    'vault.retire': () => {
      keyPersisted = false;
      return vault.retire();
    },

    'connect.probe': payload => addressCheck.start(payload, probeEndpoint, {fixture}),
    'connect.probe.cancel': payload => addressCheck.cancel(payload),
    'connect.resumeHandoff.cancel': payload => handoffReconnect.cancel(payload),
    'connect.resumeHandoff': (payload, event) => {
      const owner = runtime;
      return handoffReconnect.run({
        payload,
        runtime: owner,
        available: () =>
          owner === runtime && !closing && !preparing && !maintenance && !startupError && ownFrame(event),
        loadSavedKey: profile => vault.load(profile),
        installKey: value => {
          key = value;
        },
      });
    },
    connect: payload => {
      handoffReconnect.stop();
      for (const token of dictation.active.keys()) dictation.cancel(token);
      return runMaintenance(async () => {
        const {apiKey, continueContextFor = null, saveKey = false, useSavedKey = false, ...profile} = payload;
        if (typeof apiKey !== 'string' || apiKey.length > 16384 || /[\r\n\0]/.test(apiKey)) {
          throw Object.assign(new Error('密钥格式不可用'), {code: 'KEY_INVALID'});
        }
        const validated = profileInput(profile, {fixture});
        if (continueContextFor !== null) runtime.store.conversation(continueContextFor);
        if (saveKey && useSavedKey) {
          throw Object.assign(new Error('请选择输入或使用已保存密钥'), {code: 'KEY_INVALID'});
        }
        const chosen = useSavedKey ? await vault.load(validated) : apiKey;
        if (saveKey) await vault.save(validated, chosen);
        const res = runtime.profileSet(profile, {continueContextFor});
        key = chosen || undefined;
        keyPersisted = Boolean(saveKey || useSavedKey);
        res.keyPersisted = keyPersisted;
        return res;
      });
    },
    disconnect: () => {
      handoffReconnect.stop();
      addressCheck.stop();
      mcpInspectController?.abort();
      for (const token of dictation.active.keys()) dictation.cancel(token);
      key = undefined;
      keyPersisted = false;
      return runtime.disconnect();
    },

    'recovery.export': payload =>
      runMaintenance(async () => {
        const chosen = await dialog.showSaveDialog(win, {
          title: '保存加密备份',
          defaultPath: 'Iris-' + new Date().toISOString().slice(0, 10) + '.irisbackup',
          filters: [{name: 'Iris 加密备份', extensions: ['irisbackup']}],
        });
        return chosen.canceled
          ? {cancelled: true}
          : recovery.export(runtime.store, chosen.filePath, payload.passphrase);
      }),
    'recovery.prepare': payload =>
      runMaintenance(async () => {
        if (!recovery) {
          throw Object.assign(new Error('数据根目录不可用，请保留当前文件'), {code: 'RECOVERY_UNAVAILABLE'});
        }
        const chosen = await dialog.showOpenDialog(win, {
          title: '选择加密备份',
          properties: ['openFile'],
          filters: [{name: 'Iris 加密备份', extensions: ['irisbackup']}],
        });
        return chosen.canceled ? {cancelled: true} : recovery.prepare(chosen.filePaths[0], payload.passphrase);
      }),
    'recovery.activate': payload => {
      handoffReconnect.stop();
      addressCheck.stop();
      mcpInspectController?.abort();
      return runMaintenance(async () => {
        const chargeHold = chargeHoldForRestore(runtime?.store.usage());
        if (runtime) {
          const closed = await runtime.close();
          if (!closed.closed) {
            startupError = 'RECOVERY_RESTART_REQUIRED';
            throw Object.assign(new Error('旧请求尚未完全退出，请关闭并重新打开后恢复'), {
              code: 'RECOVERY_RESTART_REQUIRED',
            });
          }
          runtime = null;
        }
        key = undefined;
        keyPersisted = false;
        try {
          const res = recovery.activate(payload.restoreId, {chargeHold});
          lastRestore = {id: payload.restoreId, result: res};
          startupError = res.durabilityUncertain ? 'RECOVERY_READY_UNCERTAIN' : 'RECOVERY_READY_RESTART';
          win.webContents.send('iris:changed');
          return res;
        } catch (e) {
          try {
            createCoreServices(recovery.storePath());
            startupError = null;
          } catch {
            startupError = 'RECOVERY_REVIEW_REQUIRED';
          }
          throw e;
        }
      });
    },

    'app.quit': () => {
      setImmediate(() => void shutdown());
      return {quitting: true};
    },
    'source.read': payload => {
      const source = runtime.store.get(
        'SELECT m.body,m.created_at,c.name AS conversation_name FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?',
        payload.sourceId,
      );
      if (!source) {
        throw Object.assign(new Error('来源消息不可用'), {code: 'SOURCE_MISSING'});
      }
      return source;
    },

    'ledger.save': handleLedgerSave,
    'ledger.saveMonth': handleLedgerSave,

    'artifact.list': async payload => {
      const {listConversationArtifacts} = await loadCore('core/artifact-list.mjs');
      return listConversationArtifacts(runtime.store, payload);
    },
    'poster.preview': handlePoster,
    'poster.save': handlePoster,
    'artifact.read': async payload => {
      const a = runtime.artifact(payload.artifactId, payload.conversationId);
      const {reviewLocalArtifact} = await loadCore('core/file-delivery.mjs');
      return {
        ...reviewLocalArtifact(runtime.store, a),
        copyVerificationAvailable: copyReader.readerAvailable(copyHelper),
      };
    },
    'artifact.exportHistory': async payload => {
      const [{exportHistory}, {object, text}] = await Promise.all([
        loadCore('core/export-receipts.mjs'),
        loadCore('core/util.mjs'),
      ]);
      object(payload, ['artifactId', 'conversationId', 'before']);
      const a = runtime.artifact(payload.artifactId, text(payload.conversationId, 100));
      return exportHistory(runtime.store, a, payload.before);
    },
    'artifact.save': handleArtifactCopyRoute,
    'artifact.verifyCopy': handleArtifactCopyRoute,

    'attachment.choose': async () => {
      const chosen = await dialog.showOpenDialog(win, {
        title: '选择本次消息附带的文本',
        properties: ['openFile'],
        filters: [{name: '文本资料', extensions: ['txt', 'md', 'csv', 'json']}],
      });
      if (chosen.canceled) return {cancelled: true};
      return readSelectedText(chosen.filePaths[0]);
    },
  };
}

function bootstrap() {
  if (!data) {
    console.error('[Iris startup] ' + storage.code);
    try {
      dialog.showErrorBox('Iris 无法打开本机资料', storage.detail + '\n\n诊断代码 ' + storage.code);
    } finally {
      app.exit(1);
    }
    return;
  }

  if (!app.requestSingleInstanceLock()) {
    console.info('[Iris lifecycle] INSTANCE_LOCK_NOT_ACQUIRED');
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    win?.show();
    win?.focus();
  });

  app.whenReady().then(async () => {
    const [
      {Runtime},
      {Recovery, chargeHoldForRestore},
      {CredentialVault},
      {Rooms},
      {Dictation},
      {probeEndpoint, profileInput},
      {readSelectedText},
    ] = await Promise.all([
      loadCore('core/runtime.mjs'),
      loadCore('core/recovery.mjs'),
      loadCore('core/vault.mjs'),
      loadCore('core/rooms.mjs'),
      loadCore('core/dictation.mjs'),
      loadCore('core/provider.mjs'),
      loadCore('core/local-text.mjs'),
    ]);

    const runtimeOptions = {
      fixture,
      key: () => key,
      onChange: () => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('iris:changed');
        }
      },
    };

    function createCoreServices(storePath) {
      runtime = new Runtime(storePath, runtimeOptions);
      rooms = new Rooms(runtime);
      dictation = new Dictation(runtime);
    }

    try {
      recovery = new Recovery(data);
      const activeStore = recovery.storePath();
      vault = new CredentialVault(join(data, 'vault'), process.platform === 'darwin' ? safeStorage : null);
      restoreRootKnown = true;
      createCoreServices(activeStore);
    } catch (e) {
      startupError = typeof e.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(e.code) ? e.code : 'STARTUP_FAILED';
      console.error('[Iris startup] ' + startupError);
    }

    const copyHelper = app.isPackaged
      ? join(process.resourcesPath, '..', 'Helpers', 'iris-copy-check')
      : join(root, 'dist', 'native', 'iris-copy-check');
    const pageURL = pathToFileURL(join(root, 'dist/index.html')).href;
    const ownFrame = e =>
      win &&
      !win.isDestroyed() &&
      e.sender === win.webContents &&
      e.senderFrame === win.webContents.mainFrame &&
      e.senderFrame.url === pageURL;

    ipcMain.on('iris:ipc-methods', e => {
      e.returnValue =
        win && !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame
          ? IPC_METHODS
          : [];
    });

    ipcMain.on('iris:drafts-ready', e => {
      if (ownFrame(e) && !rendererReady) {
        rendererReady = true;
        console.info('[Iris lifecycle] WINDOW_READY');
      }
    });

    ipcMain.on('iris:flush-result', (e, ticket, ok) => {
      if (ownFrame(e) && waitingForFlush?.ticket === ticket) {
        waitingForFlush.finish(ok === true);
      }
    });

    const capture = capturePolicy({
      getWindow: () => win,
      getDictation: () => dictation,
      pageURL,
    });
    session.defaultSession.setPermissionRequestHandler(capture.request);
    session.defaultSession.setPermissionCheckHandler(capture.check);
    session.defaultSession.on('will-download', e => e.preventDefault());

    const ipcHandlers = createIpcHandlers({
      ownFrame,
      copyHelper,
      createCoreServices,
      chargeHoldForRestore,
      probeEndpoint,
      profileInput,
      readSelectedText,
    });

    ipcMain.handle('iris:invoke', async (event, kind, payload = {}) => {
      const envelopeError = validateIpcEnvelope(ownFrame, event, kind, payload);
      if (envelopeError) {
        return {ok: false, error: envelopeError};
      }

      const ticket = {};
      inFlight.add(ticket);
      try {
        if (maintenance) {
          throw Object.assign(new Error('本地备份或恢复正在处理，请稍后再试'), {code: 'MAINTENANCE_BUSY'});
        }

        const gatedResponse = resolveStartupErrorGate(kind, payload);
        if (gatedResponse) return gatedResponse;

        const handler = ipcHandlers[kind];
        if (!handler) {
          throw Object.assign(new Error('此能力未开放'), {code: 'METHOD_DENIED'});
        }
        const result = await handler(payload, event, kind);
        return {ok: true, result};
      } catch (e) {
        const code = e.code && /^[A-Z_0-9]+$/.test(e.code) ? e.code : 'LOCAL_FAILED';
        return {
          ok: false,
          error: {
            code,
            message: code === 'LOCAL_FAILED' ? '本地操作未完成，请保留当前输入' : e.message,
          },
        };
      } finally {
        inFlight.delete(ticket);
      }
    });

    win = new BrowserWindow({
      width: 1440,
      height: 960,
      minWidth: 320,
      minHeight: 600,
      title: 'Iris',
      titleBarStyle: 'hiddenInset',
      backgroundColor: '#f8f7f5',
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    });

    win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    win.webContents.on('will-navigate', (e, url) => {
      if (url !== pageURL) e.preventDefault();
    });
    win.webContents.on('will-attach-webview', e => e.preventDefault());

    await win.loadURL(pageURL);

    win.on('close', e => {
      e.preventDefault();
      void shutdown();
    });
  });

  app.on('before-quit', e => {
    e.preventDefault();
    void shutdown();
  });
  app.on('window-all-closed', () => void shutdown());
}

bootstrap();
