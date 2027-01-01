import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALWAYS, PATHS, checkBranch, chooseWorkflows, pathPattern, startChecks } from '../start-checks.mjs';

const workflows = new URL('../../../.github/workflows/', import.meta.url);
const read = (name) => readFileSync(new URL(name, workflows), 'utf8');
const script = fileURLToPath(new URL('../start-checks.mjs', import.meta.url));

/** The lines under `key:` at this indentation, without comments and blank lines; null if the key is not there. */
function block(text, key, indent = 0) {
  const lines = text.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
  const start = lines.findIndex((line) => new RegExp(`^ {${indent}}${key}:`).test(line));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.search(/\S/) <= indent);
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

/** The `pull_request` paths of a workflow file; null if it has none. */
function pullRequestPaths(name) {
  const paths = block(block(block(read(name), 'on') ?? '', 'pull_request', 2) ?? '', 'paths', 4);
  return paths?.split('\n').map((line) => {
    const item = /^ +- (?:'([^']+)'|([^\s'"#]+))$/.exec(line);
    assert.ok(item, `${name}: cannot read the path ${line}`);
    return item[1] ?? item[2];
  }) ?? null;
}

/** `gh` stand-in: answers the comparison and records the workflows started. */
function fakeGh(changed, { refuse } = {}) {
  const calls = [];
  const exec = async (args) => {
    calls.push(args);
    if (refuse && args.includes(refuse)) throw new Error('refused');
    return args[0] === 'api' ? JSON.stringify(changed) : '';
  };
  return { calls, exec, started: () => calls.filter(([command]) => command === 'workflow').map((args) => args[2]) };
}

const start = (exec, extra) => startChecks({ branch: 'automation/observations-refresh', repository: 'owner/repo', exec, log() {}, ...extra });

test('the branch names automation uses are accepted', () => {
  for (const branch of ['automation/observations-refresh', 'automation/rebuild-ar6-budgets', 'intake/forster-2025']) assert.equal(checkBranch(branch), branch);
});

test('any other branch name is refused, before gh is called', async () => {
  const refused = [
    'main', 'refs/heads/main', '', undefined, 'claude/topic', 'automation', 'automation/', 'intake/', 'xintake/a', 'Automation/a',
    'automation/a b', 'automation/a\n', 'automation/a\nmain', '\nintake/a', "intake/a'b", 'intake/a"b', 'intake/`id`', 'intake/$(id)', 'intake/a;b',
    '-automation/a', '--ref', 'automation/-a', 'intake/a-', 'intake/a/b', 'intake/../main', 'intake/a..b', 'intake/a?x=1', `intake/${'a'.repeat(101)}`
  ];
  for (const branch of refused) {
    const { calls, exec } = fakeGh([]);
    await assert.rejects(start(exec, { branch }), /Not a branch that automation uses/, JSON.stringify(branch));
    assert.equal(calls.length, 0);
  }
});

test('the command refuses a wrong name and a missing one with exit code 1', () => {
  for (const args of [['main'], [''], ['--help'], [], ['intake/a', 'intake/b']]) {
    // No PATH, so gh could not be reached even if the name were let through.
    const { status, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: '', GITHUB_REPOSITORY: 'owner/repo' } });
    assert.equal(status, 1);
    assert.match(stderr, /Not a branch that automation uses|Usage:/);
  }
});

test('the workflows follow from the files', () => {
  const entry = 'knowledge/entries/sources/forster-2025.json';
  const data = 'packs/observations/data/co2.csv';
  assert.deepEqual(chooseWorkflows([entry, 'app/static/packs/knowledge/manifest.json', 'app/static/bundles/knowledge.rl']), ['ci.yml', 'knowledge.yml', 'intake-checks.yml']);
  assert.deepEqual(chooseWorkflows([data]), ['ci.yml']);
  // What the weekly refresh commits: the manifest changes with the data, and knowledge entries are checked against manifests.
  assert.deepEqual(chooseWorkflows([data, 'packs/observations/manifest.json']), ['ci.yml', 'knowledge.yml']);
  assert.deepEqual(chooseWorkflows([data, entry, 'pipeline/watch/watchlist.json']), ['ci.yml', 'knowledge.yml', 'intake-checks.yml', 'watch-tests.yml']);
  assert.deepEqual(chooseWorkflows(['docs/PLAN.md']), ['ci.yml']);
  assert.deepEqual(chooseWorkflows([]), ['ci.yml']);
});

test('path filters match as in a workflow file', () => {
  const matches = (filter, file) => pathPattern(filter).test(file);
  assert.ok(matches('knowledge/**', 'knowledge/a/b.json'));
  assert.ok(!matches('knowledge/**', 'pipeline/knowledge/a.mjs'));
  assert.ok(matches('packs/*/manifest.json', 'packs/a/manifest.json'));
  assert.ok(!matches('packs/*/manifest.json', 'packs/a/b/manifest.json'));
  assert.ok(!matches('packs/*/manifest.json', 'app/static/packs/a/manifest.json'));
  assert.ok(matches('app/static/bundles/knowledge.*', 'app/static/bundles/knowledge.rl'));
  assert.ok(!matches('app/static/bundles/knowledge.*', 'app/static/bundles/knowledge-rl'));
  for (const filter of ['!docs/**', 'a?.md', '[ab].md', 'a+']) assert.throws(() => pathPattern(filter), /not supported/);
});

test('gh gets one comparison and one start per workflow, as argument lists', async () => {
  const { calls, exec } = fakeGh([['packs/observations/data/co2.csv'], ['packs/observations/manifest.json']]);
  assert.deepEqual(await start(exec), ['ci.yml', 'knowledge.yml']);
  assert.deepEqual(calls[0].slice(0, 4), ['api', '--method', 'GET', 'repos/owner/repo/compare/main...automation/observations-refresh?per_page=1']);
  assert.deepEqual(calls.slice(1), ['ci.yml', 'knowledge.yml'].map((name) => ['workflow', 'run', name, '--repo', 'owner/repo', '--ref', 'automation/observations-refresh']));
  await assert.rejects(start(exec, { repository: 'owner' }), /GITHUB_REPOSITORY/);
});

test('a renamed file counts under its old name too', async () => {
  const { exec, started } = fakeGh([['docs/old-entry.json', 'knowledge/entries/old-entry.json']]);
  await start(exec);
  assert.deepEqual(started(), ['ci.yml', 'knowledge.yml', 'intake-checks.yml']);
});

test('a comparison at the limit of GitHub starts every workflow', async () => {
  const files = (count) => Array.from({ length: count }, (_, i) => [`docs/${i}.md`]);
  const full = fakeGh(files(300));
  await start(full.exec);
  assert.deepEqual(full.started(), [ALWAYS, ...Object.keys(PATHS)]);
  const below = fakeGh(files(299));
  await start(below.exec);
  assert.deepEqual(below.started(), [ALWAYS]);
});

test('a workflow that does not start fails the call and does not stop the others', async () => {
  const { exec, started } = fakeGh([['knowledge/README.md']], { refuse: 'ci.yml' });
  await assert.rejects(start(exec), /Not started on automation\/observations-refresh: ci\.yml$/);
  assert.deepEqual(started(), ['ci.yml', 'knowledge.yml', 'intake-checks.yml']);
});

for (const [name, paths] of Object.entries(PATHS)) {
  test(`the copied paths of ${name} equal those in the workflow file`, () => assert.deepEqual(paths, pullRequestPaths(name)));
}

test('every workflow that checks pull requests is started here, or is a known exception', () => {
  // The self-test of observations.yml has run on the same code before the branch is pushed.
  const exceptions = ['observations.yml'];
  const checking = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name) && /^ {2}pull_request:/m.test(read(name)));
  assert.deepEqual(checking.sort(), [ALWAYS, ...Object.keys(PATHS), ...exceptions].sort(), 'add the new workflow to PATHS in start-checks.mjs and to docs/architecture/automation.md');
});

test('every workflow started here can be started, and ci.yml still runs on each pull request and push to main', () => {
  for (const name of [ALWAYS, ...Object.keys(PATHS)]) assert.notEqual(block(block(read(name), 'on'), 'workflow_dispatch', 2), null, name);
  const triggers = block(read(ALWAYS), 'on');
  assert.equal(block(triggers, 'pull_request', 2), '', 'no filter');
  assert.equal(block(triggers, 'push', 2), '    branches: [main]');
});

test('only the job that starts the checks may write to actions', () => {
  const text = read('observations.yml');
  const jobs = block(text, 'jobs');
  assert.equal(block(text, 'permissions'), '  contents: read');
  assert.equal(block(block(jobs, 'start-checks', 2), 'permissions', 4), '      contents: read\n      actions: write');
  assert.equal(text.match(/actions: write/g).length, 1);
});
