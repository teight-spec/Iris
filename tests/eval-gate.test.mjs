import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

test('eval release gate rejects a typo, an empty suite and missing mandatory journeys',t=>{
  const directory=mkdtempSync(join(tmpdir(),'Iris eval % '));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const runner=join(directory,'run.mjs'),cases=join(directory,'cases');
  copyFileSync(new URL('../evals/run.mjs',import.meta.url),runner);
  mkdirSync(cases);
  const run=(...args)=>spawnSync(process.execPath,[runner,...args],{encoding:'utf8',timeout:6000});
  const empty=run();
  assert.notEqual(empty.status,0);
  assert.match(empty.stderr,/No eval cases selected/);
  assert.doesNotMatch(empty.stdout,/0\/0 eval cases passed/);
  writeFileSync(join(cases,'plain-answer.mjs'),"export default {name:'fixture answer',run:async()=>{}}");
  const partial=run();
  assert.notEqual(partial.status,0);
  assert.match(partial.stderr,/Required release cases missing: .*reopen-reviewed-draft/);
  const typo=run('never-a-case');
  assert.notEqual(typo.status,0);
  assert.match(typo.stderr,/No eval cases selected/);
  const filtered=run('plain-answer');
  assert.equal(filtered.status,0,filtered.stderr);
  assert.match(filtered.stdout,/1\/1 eval cases passed/);
});
