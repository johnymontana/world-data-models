// A new check must have a home, even when it needs a person or particular hardware.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../../', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');
const workflows = new Set(readdirSync(new URL('.github/workflows/', root)).filter((f) => /\.ya?ml$/.test(f)));
const guide = read('AGENTS.md');
const inventory = read('app/README.md');

function section(text, heading) {
  const part = text.split(`\n## ${heading}\n`);
  assert.equal(part.length, 2, `expected one "${heading}" section`);
  return part[1].split('\n## ')[0];
}

function checkCoverage(instructions, readme) {
  const blocks = [...section(instructions, 'Checks').matchAll(/^```[^\n]*\n([\s\S]*?)^```$/gm)];
  assert.ok(blocks.length, 'no checks block in AGENTS.md');
  const fences = section(instructions, 'Checks').match(/^\s*(?:```|~~~).*$/gm) ?? [];
  assert.equal(fences.length, 2 * blocks.length, 'unexpected checks block in AGENTS.md');
  const commands = blocks.flatMap(([, code]) => code.replace(/\\\n\s*/g, ' ').split('\n'))
    .map((line) => line.replace(/(^|\s)#.*/, '').trim()).filter(Boolean);
  assert.ok(commands.length, 'empty checks block in AGENTS.md');
  const table = section(readme, 'Where checks run').split('\n').filter((line) => line.startsWith('| `'));
  for (const command of commands) {
    const entries = table.filter((line) => line.startsWith('| `' + command + '` |'));
    assert.equal(entries.length, 1, `list "${command}" once under Where checks run`);
    const [, , where, why] = entries[0].split('|').map((column) => column.trim());
    if (where === 'Manual') assert.ok(why, `give a reason to run "${command}" manually`);
    else {
      const filename = /^`([\w.-]+\.ya?ml)`$/.exec(where)?.[1];
      assert.ok(workflows.has(filename), `name the workflow that runs "${command}"`);
    }
  }
}

test('every command in AGENTS has a workflow or a reason to run it manually', () => checkCoverage(guide, inventory));

test('a new command or option needs its own entry', () => {
  for (const extra of ['npm run new-check', 'npm test -- --new-option']) {
    const changed = guide.replace('npm test\n', `npm test\n${extra}\n`);
    assert.notEqual(changed, guide);
    assert.throws(() => checkCoverage(changed, inventory), /list "npm/);
  }
});

test('a check in a second shell block is covered too', () => {
  const added = guide.replace('## Checks\n', '## Checks\n\n```shell\nnpm run extra\n```\n');
  assert.throws(() => checkCoverage(added, inventory), /list "npm run extra"/);
});

test('an absent workflow or an unexplained manual check fails', () => {
  const edit = (row) => inventory.replace(/^\| `npm test` .*$/m, row);
  assert.throws(() => checkCoverage(guide, edit('| `npm test` | `missing.yml` | Suite |')), /name the workflow/);
  assert.throws(() => checkCoverage(guide, edit('| `npm test` | Manual |  |')), /give a reason/);
});
