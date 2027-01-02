import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
const workflow = read('.github/workflows/validation.yml');
const [pack, ensemble] = workflow.split(/^  ensemble:$/m);

test('full validation is weekly and manual, with bounded read-only jobs', () => {
  assert.match(workflow, /^  schedule:\n    - cron: '\d+ \d+ \* \* [0-6]'$/m);
  assert.match(workflow, /^  workflow_dispatch:$/m);
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(workflow, /: write\b|write-all|secrets\.|continue-on-error/);
  for (const job of [pack, ensemble]) {
    assert.match(job, /^    timeout-minutes: [1-9]\d*$/m);
    assert.match(job, /^          persist-credentials: false$/m);
  }
});

test('both Python versions produce both dumps for the opt-in native test and WebAssembly', () => {
  const versions = /^        fair: \[(.+)\]$/m.exec(ensemble)[1].split(', ').map((s) => s.replaceAll("'", ''));
  assert.deepEqual(versions.sort(), ['2.2.5', '2.3.0']);
  for (const version of versions) {
    const pins = read(`validation/fair/requirements-fair-${version}.txt`);
    assert.ok(pins.split('\n').includes('fair==' + version));
  }
  assert.match(ensemble, /^          FAIR: \$\{\{ matrix\.fair \}\}$/m);
  assert.match(ensemble, /^          python -m pip install -r "validation\/fair\/requirements-fair-\$FAIR.txt"$/m);
  assert.match(ensemble, /^          python validation\/fair\/make_golden.py --full "\$RUNNER_TEMP\/ssp"$/m);
  assert.match(ensemble, /^          python validation\/fair\/make_golden.py --rcmip --full "\$RUNNER_TEMP\/rcmip"$/m);
  assert.match(ensemble, /^          python validation\/fair\/test_golden_calibration.py$/m);
  assert.match(ensemble, /^          if \[ "\$FAIR" = 2\.3\.0 \]; then python validation\/fair\/test_compare_calibrations.py; fi$/m);
  const loop = /for inputs in ssp rcmip\s+do\n([\s\S]+?)\n +done/.exec(ensemble)[1];
  assert.deepEqual(loop.split('\n').map((s) => s.trim()), [
    'export WDM_FAIR_FULL_REFERENCE="$RUNNER_TEMP/$inputs"',
    'cargo test --locked -p wdm-fair --release --test ensemble -- --ignored --nocapture',
    'node crates/wdm-fair/js/bench.mjs --check --full "$WDM_FAIR_FULL_REFERENCE"'
  ]);
});

test('the pack comparison fails on changed, missing and extra files, including the manifest', (t) => {
  assert.match(pack, /requirements-fair-2\.2\.5\.txt/);
  assert.match(pack, /python validation\/fair\/fetch_sources.py/);
  assert.match(pack, /^          python validation\/fair\/build_pack.py validation\/fair\/\.sources "\$RUNNER_TEMP\/scenarios"$/m);
  const flags = /^          diff (.+) packs\/scenarios "\$RUNNER_TEMP\/scenarios"$/m.exec(pack)[1].split(' ');
  assert.deepEqual(flags, ['--recursive', '--brief']);

  const root = mkdtempSync(join(tmpdir(), 'scenario-diff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['checked-in', 'fresh']) mkdirSync(join(root, dir));
  const compare = () => spawnSync('diff', [...flags, 'checked-in', 'fresh'], { cwd: root }).status;
  const put = (dir, text) => writeFileSync(join(root, dir, 'manifest.json'), text);
  put('checked-in', 'a');
  assert.equal(compare(), 1);
  put('fresh', 'a');
  assert.equal(compare(), 0);
  put('fresh', 'b');
  assert.equal(compare(), 1);
  put('fresh', 'a');
  writeFileSync(join(root, 'fresh', 'extra.csv'), '');
  assert.equal(compare(), 1);
});
