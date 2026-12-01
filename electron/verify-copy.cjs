'use strict';
const {execFile} = require('node:child_process');

exports.readerAvailable = function readerAvailable(helper) {
  if (process.platform !== 'darwin') return false;
  const fs = require('node:fs');
  try {
    if (!fs.lstatSync(helper).isFile()) return false;
    fs.accessSync(helper,fs.constants.X_OK);
    return true;
  } catch { return false; }
};

exports.verifyCopy = function verifyCopy(helper, path, bytes, digest) {
  if (process.platform !== 'darwin' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1024 * 1024) {
    return Promise.resolve('unavailable');
  }
  return new Promise(resolve => {
    const child = execFile(helper, [String(bytes)], {
      encoding:'utf8', timeout:2500, killSignal:'SIGKILL', maxBuffer:128, env:{}
    }, (error, output) => {
      if (error) return resolve('unavailable');
      const value = output.trim();
      if (/^[a-f0-9]{64}$/.test(value)) return resolve(value === digest ? 'matched' : 'different');
      resolve(value === 'missing' || value === 'different' ? value : 'unavailable');
    });
    child.stdin.on('error', () => resolve('unavailable'));
    child.stdin.end(path, 'utf8');
  });
};
