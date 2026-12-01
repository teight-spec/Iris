'use strict';

function reject(code, message) {
  throw Object.assign(new Error(message), {code});
}

const fields = new Set(['conversationId','selectionId','expectedEpoch','expectedDraftRevision','receiver',
  'operationId','consent','apiKey','useSavedKey']);
const operationId = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

exports.createHandoffReconnect = function createHandoffReconnect() {
  let pending = null;
  const stop = () => { if (pending) pending.cancelled = true; };

  return {
    stop,
    cancel(payload) {
      if (!payload || Object.keys(payload).length !== 1 || !operationId(payload.operationId))
        reject('INVALID_INPUT','连接确认无效');
      if (pending?.id !== payload.operationId) return {cancelled:false};
      stop();
      return {cancelled:true};
    },
    async run({payload, runtime, available, loadSavedKey, installKey}) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
          Object.keys(payload).some(key => !fields.has(key)) || payload.consent !== true ||
          !operationId(payload.operationId) || typeof payload.useSavedKey !== 'boolean' ||
          typeof payload.apiKey !== 'string' || payload.apiKey.length > 16384 ||
          /[\r\n\0]/.test(payload.apiKey) || (payload.useSavedKey && payload.apiKey))
        reject('INVALID_INPUT','请核对原接收方和本次连接授权');
      if (pending) reject('RECONNECT_BUSY','已有连接正在核对');
      if (!available()) reject('HANDOFF_STALE','当前资料已改变');
      const {operationId:id,consent,apiKey,useSavedKey,...selection} = payload;
      const {profile} = runtime.prepareHandoffReconnect(selection);
      const ticket = {id, cancelled:false};
      pending = ticket;
      try {
        // Only the validated stored profile can select a vault entry. Never save a key here.
        const key = useSavedKey ? await loadSavedKey(profile) : apiKey;
        if (ticket.cancelled || !available()) reject('RECONNECT_CANCELLED','已取消连接，草稿仍保留');
        const result = runtime.resumeHandoff(selection);
        installKey(key || undefined);
        return result;
      } finally {
        if (pending === ticket) pending = null;
      }
    },
  };
};
