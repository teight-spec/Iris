'use strict';

const {contextBridge, ipcRenderer} = require('electron');

function loadAllowedMethods() {
  try {
    return require('./ipc-methods.cjs').IPC_METHOD_SET;
  } catch {
    // Sandboxed preload restricts require() to built-in modules; fetch the frozen allowlist from main.
    const list = ipcRenderer.sendSync('iris:ipc-methods');
    return new Set(Array.isArray(list) ? list : []);
  }
}

const methods = loadAllowedMethods();

contextBridge.exposeInMainWorld(
  'iris',
  Object.freeze({
    invoke: (kind, payload = {}) =>
      methods.has(kind)
        ? ipcRenderer.invoke('iris:invoke', kind, payload)
        : Promise.resolve({ok: false, error: {code: 'METHOD_DENIED', message: '此能力未开放'}}),

    onPrepareClose: callback => {
      const handler = async (_event, ticket) => {
        let saved = false;
        try {
          saved = (await callback()) === true;
        } catch {
          // Treat handler errors as unsaved so the main process prompts before exit.
        }
        ipcRenderer.send('iris:flush-result', ticket, saved);
      };
      ipcRenderer.on('iris:prepare-close', handler);
      ipcRenderer.send('iris:drafts-ready');
      return () => ipcRenderer.removeListener('iris:prepare-close', handler);
    },

    onChange: callback => {
      const fn = () => callback();
      ipcRenderer.on('iris:changed', fn);
      return () => ipcRenderer.removeListener('iris:changed', fn);
    },
  }),
);
