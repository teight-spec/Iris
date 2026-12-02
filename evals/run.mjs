import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

// Task-level evaluation, not unit tests. Each case drives a whole turn through the
// real runtime and judges the state it leaves behind, so a change to prompts,
// tools or the loop can be compared before and after instead of argued about.
//
//   npm run eval            all cases
//   npm run eval -- price   only cases whose file name matches

const caseDir = fileURLToPath(new URL('./cases/',import.meta.url));
const required = ['broken-stream.mjs','plain-answer.mjs','price-record.mjs','reopen-reviewed-draft.mjs','finish-returned-file.mjs','first-document.mjs','handoff-recovery.mjs'];

async function load() {
  const files = (await readdir(caseDir)).filter(file => file.endsWith('.mjs')).sort();
  const [filter, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error('Expected at most one case-name filter.');
  const selected = filter ? files.filter(file => file.includes(filter)) : files;
  if (!selected.length) throw new Error('No eval cases selected. Check the case directory or filter.');
  if (!filter) {
    const missing = required.filter(name => !selected.includes(name));
    if (missing.length) throw new Error('Required release cases missing: ' + missing.join(', '));
  }
  const cases = [];
  for (const file of selected) {
    const {default: testCase} = await import(pathToFileURL(join(caseDir,file)).href);
    if (typeof testCase?.name !== 'string' || !testCase.name.trim() || typeof testCase.run !== 'function') {
      throw new Error('Invalid eval case: ' + file);
    }
    cases.push({...testCase,file});
  }
  return cases;
}

const results = [];
for (const testCase of await load()) {
  const startedAt = Date.now();
  try {
    await testCase.run();
    results.push({name: testCase.name, file: testCase.file, ok: true, ms: Date.now() - startedAt});
  } catch (error) {
    results.push({name: testCase.name, file: testCase.file, ok: false, ms: Date.now() - startedAt, error});
  }
}

const width = Math.max(...results.map((row) => row.name.length), 10);
for (const row of results) {
  const mark = row.ok ? 'ok  ' : 'FAIL';
  process.stdout.write(`${mark} ${row.name.padEnd(width)}  ${String(row.ms).padStart(5)} ms\n`);
  if (!row.ok) process.stdout.write(`     ${row.error?.message ?? row.error}\n`);
}

const failed = results.filter((row) => !row.ok).length;
process.stdout.write(`\n${results.length - failed}/${results.length} eval cases passed\n`);
if (failed) process.exitCode = 1;
