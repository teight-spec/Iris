import {randomUUID, createHash} from 'node:crypto';

export const id = () => randomUUID();

export const time = () => new Date().toISOString();

export const hash = x =>
  createHash('sha256')
    .update(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x))
    .digest('hex');

export function fail(code, message) {
  throw Object.assign(new Error(message), {code});
}

export function object(p, keys) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !keys.includes(k))) {
    fail('INVALID_INPUT', '请求格式不符');
  }
  return p;
}

export function text(x, max = 20000, empty = false) {
  if (typeof x !== 'string' || x.length > max || (!empty && !x.trim())) {
    fail('INVALID_INPUT', '文字为空或过长');
  }
  return x.trim();
}

export function integer(x, min, max) {
  if (!Number.isSafeInteger(x) || x < min || x > max) {
    fail('INVALID_INPUT', '数字超出范围');
  }
  return x;
}

export const isUuid = v => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v);

export const isSha256 = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

export const parse = s => JSON.parse(s);

export const json = x => JSON.stringify(x);
