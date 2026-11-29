import {json} from './util.mjs';

export const HANDOFF_BUDGET = 6000;
export const HANDOFF_NOTE = '本机截断，未调用模型总结';

export function utf8Prefix(value, maxBytes) {
  const text = String(value ?? '');
  const buf = Buffer.from(text);
  if (maxBytes >= buf.length) return text;
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

function bareHandoff(handoff, body, attachmentText) {
  if (!handoff) return null;
  const next = {sourceId: handoff.sourceId, sourceHash: handoff.sourceHash, body};
  if (handoff.attachment) next.attachment = {filename: handoff.attachment.filename, text: attachmentText};
  return next;
}

function measure(task, handoff, memories, truncation) {
  const handoffOut = handoff ? {...handoff, ...(truncation ? {truncation} : {})} : null;
  const value = {task, handoff: handoffOut, memories};
  if (!handoffOut && truncation) value.truncation = truncation;
  const bytes = Buffer.byteLength(json(value));
  const packetBytes = handoffOut ? Buffer.byteLength(json(handoffOut)) : 0;
  return {bytes, packetBytes, value};
}

function longest(text, accept) {
  let lo = 0, hi = Buffer.byteLength(String(text ?? '')), best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const prefix = utf8Prefix(text, mid);
    if (accept(prefix)) { best = Buffer.byteLength(prefix); lo = mid + 1; }
    else hi = mid - 1;
  }
  return utf8Prefix(text, best);
}

/** Keep task, then whole memories, then handoff text. Never calls a model. */
export function fitHandoff(task, handoff, memories) {
  const mems = (memories ?? []).slice(0, 3);
  const fullBody = handoff?.body ?? '';
  const fullAtt = handoff?.attachment?.text ?? '';
  const originalHandoff = bareHandoff(handoff, fullBody, fullAtt);
  const original = measure(task, originalHandoff, mems, null);
  const rawPacket = handoff ? Buffer.byteLength(json(handoff)) : 0;
  if (original.bytes <= HANDOFF_BUDGET && rawPacket <= HANDOFF_BUDGET) {
    return {task, handoff: handoff ?? null, memories: mems, truncation: null};
  }
  const originals = {
    bytes: Math.max(original.bytes, rawPacket),
    task: Buffer.byteLength(String(task ?? '')),
    body: Buffer.byteLength(fullBody),
    attachment: Buffer.byteLength(fullAtt),
    memories: mems.length
  };
  function attempt(taskStr, body, att, memList) {
    const truncation = {
      note: HANDOFF_NOTE,
      originalBytes: originals.bytes,
      taskBytes: {original: originals.task, kept: Buffer.byteLength(taskStr)},
      bodyBytes: {original: originals.body, kept: Buffer.byteLength(body)},
      attachmentBytes: {original: originals.attachment, kept: Buffer.byteLength(att)},
      memories: {original: originals.memories, kept: memList.length}
    };
    let packed = measure(taskStr, bareHandoff(handoff, body, att), memList, truncation);
    truncation.keptBytes = packed.bytes;
    packed = measure(taskStr, bareHandoff(handoff, body, att), memList, truncation);
    return {ok: packed.bytes <= HANDOFF_BUDGET && packed.packetBytes <= HANDOFF_BUDGET, ...packed, truncation};
  }
  function bestForTask(taskStr) {
    let count = -1;
    for (let n = mems.length; n >= 0; n--) {
      if (attempt(taskStr, '', '', mems.slice(0, n)).ok) { count = n; break; }
    }
    if (count < 0) return null;
    const chosen = mems.slice(0, count);
    const body = longest(fullBody, candidate => attempt(taskStr, candidate, '', chosen).ok);
    const att = longest(fullAtt, candidate => attempt(taskStr, body, candidate, chosen).ok);
    return attempt(taskStr, body, att, chosen);
  }
  let result = bestForTask(String(task ?? ''));
  if (!result) result = bestForTask(longest(String(task ?? ''), candidate => attempt(candidate, '', '', []).ok));
  if (!result?.ok) result = attempt('', '', '', []);
  return {task: result.value.task, handoff: result.value.handoff, memories: result.value.memories, truncation: result.truncation};
}
