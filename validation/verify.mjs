// Rerun the whole validation in a scratch copy and check that every output
// matches the one in this folder. Nothing in the repository is written: the scripts
// run inside a temporary copy of src/, validation/ and the word bank, and only
// their outputs are compared.
//
//   node validation/verify.mjs        (from the repository root; npm run verify)
//
// The steps run in pipeline order, each reading what the previous one wrote:
//   sample_words.mjs     -> words-sample.json
//   make_lists.mjs       -> panel-lists.json
//   compute.mjs          -> results.json, llm-norms-eng.csv,
//                           senselex-llm-validation-dataset.json
//   human_benchmark.mjs  -> human-benchmark-results.json
//   human_sensitivity.mjs -> human-sensitivity-results.json
//   criterion.mjs        -> criterion-results.json, panel-vs-human.json
// The panel itself (raters.json) is model output and is an input here, not a step.
//
// All but make_lists.mjs and compute.mjs need the Lancaster files in
// SENSELEX_DATA_DIR (see lancaster.mjs). Without the 1.4 GB trial file,
// human_benchmark.mjs and human_sensitivity.mjs are skipped and criterion.mjs reads
// the committed human-benchmark-results.json; the report says so. Pass
// --require-trial to make that a failure instead.
//
// Files are compared after normalising line endings, since Git on Windows may
// check text files out with CRLF while the scripts write LF.

import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DATA_DIR, LANCASTER_FILES } from './lancaster.mjs';

const validation = dirname(fileURLToPath(import.meta.url));
const software = resolve(validation, '..');
const requireTrial = process.argv.includes('--require-trial');
const haveTrial = existsSync(resolve(DATA_DIR, LANCASTER_FILES.trial.local));

const STEPS = [
  { script: 'sample_words.mjs', outputs: ['words-sample.json'] },
  { script: 'make_lists.mjs', outputs: ['panel-lists.json'] },
  { script: 'compute.mjs', outputs: ['results.json', 'llm-norms-eng.csv', 'senselex-llm-validation-dataset.json'] },
  { script: 'human_benchmark.mjs', outputs: ['human-benchmark-results.json'], needsTrial: true },
  { script: 'human_sensitivity.mjs', outputs: ['human-sensitivity-results.json'], needsTrial: true },
  { script: 'criterion.mjs', outputs: ['criterion-results.json', 'panel-vs-human.json'] },
];

if (!haveTrial && requireTrial) {
  process.stderr.write(`--require-trial given but ${LANCASTER_FILES.trial.local} is not in ${DATA_DIR}\n`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'senselex-verify-'));
cpSync(resolve(software, 'src'), join(scratch, 'src'), { recursive: true });
cpSync(validation, join(scratch, 'validation'), { recursive: true });
cpSync(resolve(software, 'web-static/words.js'), join(scratch, 'web-static/words.js'));
cpSync(resolve(software, 'package.json'), join(scratch, 'package.json'));

const normalised = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const report = [];
let failed = false;

for (const step of STEPS) {
  if (step.needsTrial && !haveTrial) {
    report.push([step.script, 'skipped', 'trial file absent; the committed output is used']);
    continue;
  }
  process.stdout.write(`running ${step.script}...\n`);
  // The scratch copy holds the committed outputs. Each step's own go first, so that
  // a file it no longer writes is reported and not compared with itself.
  for (const output of step.outputs) rmSync(join(scratch, 'validation', output), { force: true });
  const run = spawnSync(process.execPath, [join('validation', step.script)], {
    cwd: scratch,
    env: { ...process.env, SENSELEX_DATA_DIR: DATA_DIR },
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    failed = true;
    report.push([step.script, 'FAILED', (run.stderr || run.stdout).trim().split('\n').slice(-3).join(' | ')]);
    break;
  }
  for (const output of step.outputs) {
    const written = existsSync(join(scratch, 'validation', output));
    const same = written && normalised(join(scratch, 'validation', output)) === normalised(join(validation, output));
    if (!same) failed = true;
    report.push([`  ${output}`, same ? 'identical' : written ? 'DIFFERS' : 'NOT WRITTEN', '']);
  }
}

rmSync(scratch, { recursive: true, force: true });
process.stdout.write(`\nNode ${process.version}\n`);
for (const [what, status, note] of report) process.stdout.write(`${what.padEnd(40)} ${status.padEnd(10)} ${note}\n`);
const skipped = report.filter(([, status]) => status === 'skipped').map(([script]) => script);
if (failed) process.stdout.write('\nVerification FAILED\n');
else if (skipped.length > 0) process.stdout.write(`\nEvery output that was rerun reproduces the file in this folder. Skipped: ${skipped.join(', ')}.\n`);
else process.stdout.write('\nEvery output reproduces the file in this folder.\n');
process.exit(failed ? 1 : 0);
