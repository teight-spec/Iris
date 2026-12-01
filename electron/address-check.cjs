'use strict';

function invalid() {
  throw Object.assign(new Error('地址检查参数无效'), {code: 'INVALID_INPUT'});
}

const isId = id => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);

exports.createProbeController = function createProbeController() {
  let active = null;
  const stop = () => active?.controller.abort();

  return {
    stop,
    async start(payload, check, options) {
      if (!payload || !isId(payload.probeId) || typeof payload.endpoint !== 'string' ||
          typeof payload.allowLoopback !== 'boolean' ||
          Object.keys(payload).some(k => !['endpoint', 'allowLoopback', 'probeId'].includes(k))) invalid();
      if (active) throw Object.assign(new Error('已有地址检查正在进行'), {code: 'PROBE_BUSY'});
      const ticket = {id: payload.probeId, controller: new AbortController()};
      active = ticket;
      try {
        return await check(payload.endpoint, {...options, allowLoopback: payload.allowLoopback, signal: ticket.controller.signal});
      } finally {
        if (active === ticket) active = null;
      }
    },
    cancel(payload) {
      if (!payload || !isId(payload.probeId) || Object.keys(payload).length !== 1) invalid();
      if (active?.id !== payload.probeId) return {cancelled: false};
      stop();
      return {cancelled: true};
    },
  };
};
