import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Task-level evaluation, not unit tests. Each case drives a whole turn through the
// real runtime and judges the state it leaves behind, so a change to prompts,
// tools or the loop can be compared before and after instead of argued about.
//
//   npm run eval            all cases
//   npm run eval -- price   only cases whose file name matches

const here = new URL('.', import.meta.url);
const caseDir = join(here.pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'cases');

async function load() {
  const files = (await readdir(caseDir)).filter((file) => file.endsWith('.mjs')).sort();
  const filter = process.argv[2];
  const selected = filter ? files.filter((file) => file.includes(filter)) : files;
  const cases = [];
  for (const file of selected) {
    const module = await import(pathToFileURL(join(caseDir, file)).href);
    cases.push({file, ...module.default});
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
