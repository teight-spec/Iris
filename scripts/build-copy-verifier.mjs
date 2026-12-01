import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function buildCopyVerifier(source, output) {
  mkdirSync(dirname(output), {recursive:true});
  execFileSync('/usr/bin/clang', ['-std=c11','-O2','-Wall','-Wextra','-Werror',source,'-o',output], {stdio:'inherit'});
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === here && process.platform === 'darwin') {
  const root = resolve(dirname(here), '..');
  buildCopyVerifier(resolve(root,'native/verify-copy.c'), resolve(root,'dist/native/iris-copy-check'));
}
