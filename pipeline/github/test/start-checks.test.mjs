import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALWAYS, PATHS, checkBranch, chooseWorkflows, pathPattern, pullRequestHead, startChecks } from '../start-checks.mjs';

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

/** The steps of a job, each as its text from the dash on. */
const steps = (job) => block(job, 'steps', 4).split(/^ {6}- /m).slice(1);

/** `gh` stand-in: answers the PR lookup and comparison and records the workflows started. */
function fakeGh(changed, { refuse, pull } = {}) {
  const calls = [];
  const exec = async (args) => {
    calls.push(args);
    if (refuse && args.includes(refuse)) throw new Error('refused');
    if (args[0] === 'api' && args[3].includes('/pulls/')) return JSON.stringify(pull);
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
  for (const args of [['main'], [''], ['--help'], [], ['intake/a', 'intake/b'], ['--pr'], ['--pr', '54'], ['--pr', '54', 'bad', 'branch']]) {
    // No PATH, so gh could not be reached even if the name were let through.
    const { status, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: '', GITHUB_REPOSITORY: 'owner/repo' } });
    assert.equal(status, 1);
    assert.match(stderr, /Not a branch that automation uses|Usage:/);
  }
});

const repo = { full_name: 'owner/repo' };
const pull = {
  number: 54, state: 'open',
  base: { repo, ref: 'main', sha: 'a'.repeat(40) },
  head: { repo, ref: 'Fixes/pack#54+%/$(id)&', sha: 'b'.repeat(40) }
};
const startPull = (exec, extra) => startChecks({ repository: repo.full_name, pr: '54', expectedSha: pull.head.sha, exec, log() {}, ...extra });
const lookup = ['api', '--method', 'GET', 'repos/owner/repo/pulls/54'];

test('a rebuild gets both exact commits and the branch from the pull request', async () => {
  const { exec, calls } = fakeGh([], { pull });
  const head = await pullRequestHead({ repository: repo.full_name, number: 54, exec });
  assert.deepEqual(head, { branch: pull.head.ref, sha: pull.head.sha, base: pull.base.sha });
  assert.deepEqual(calls, [lookup]);
});

test('an open PR at the pushed commit uses an encoded comparison and one literal --ref argument', async () => {
  const { exec, calls } = fakeGh([['.github/workflows/rebuild-knowledge.yml']], { pull });
  assert.deepEqual(await startPull(exec), ['ci.yml', 'knowledge.yml']);
  assert.deepEqual(calls, [
    lookup,
    ['api', '--method', 'GET', 'repos/owner/repo/compare/main...Fixes%2Fpack%2354%2B%25%2F%24(id)%26?per_page=1',
      '--jq', '[.files[] | [.filename, .previous_filename // empty]]'],
    ...['ci.yml', 'knowledge.yml'].map((name) => ['workflow', 'run', name, '--repo', 'owner/repo', '--ref', pull.head.ref])
  ]);
});

test('bad PR arguments and an extra branch never reach gh', async () => {
  const { calls, exec } = fakeGh([], { pull });
  for (const pr of ['', undefined, '0', '-1', '54/../1', '54\n', '9'.repeat(30), ['54']]) {
    await assert.rejects(startPull(exec, { pr }), /pull request number/);
  }
  for (const expectedSha of [undefined, '1234', 'x'.repeat(40), [pull.head.sha]]) {
    await assert.rejects(startPull(exec, { expectedSha }), /pushed commit SHA/);
  }
  await assert.rejects(startPull(exec, { branch: 'intake/a' }), /pull request number/);
  await assert.rejects(startPull(exec, { repository: 'owner/name/other' }), /GITHUB_REPOSITORY/);
  assert.deepEqual(calls, []);
});

test('a failed lookup, ineligible PR or changed head stops before comparison or dispatch', async () => {
  const fork = { full_name: 'other/repo' };
  for (const [response, reason] of [
    [undefined, /refused/], [null, /open pull request/],
    [{ ...pull, number: 55 }, /open pull request/],
    [{ ...pull, state: 'closed' }, /open pull request/],
    [{ ...pull, base: { ...pull.base, ref: 'next' } }, /target main/],
    [{ ...pull, base: { ...pull.base, repo: fork } }, /no forks/],
    [{ ...pull, head: { ...pull.head, repo: fork } }, /no forks/],
    [{ ...pull, head: { ...pull.head, repo: null } }, /no forks/],
    [{ ...pull, base: { ...pull.base, sha: undefined } }, /commit SHA/],
    [{ ...pull, head: { ...pull.head, sha: 'abc' } }, /commit SHA/],
    [{ ...pull, head: { ...pull.head, sha: 'c'.repeat(40) } }, /no longer at the pushed commit/],
    ...['main', 'refs/heads/main', 'HEAD', '--ref', '@{-1}', 'a/../b', 'a\nb', '', null].map((ref) =>
      [{ ...pull, head: { ...pull.head, ref } }, /Invalid head branch/])
  ]) {
    const { calls, exec } = fakeGh([], { pull: response, refuse: response === undefined ? 'api' : undefined });
    await assert.rejects(startPull(exec), reason);
    assert.deepEqual(calls, [lookup]);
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
  // Examples from GitHub's filter pattern cheat sheet: a `**` directory also stands for none.
  for (const [filter, ...files] of [
    ['**/README.md', 'README.md', 'js/README.md'],
    ['**/docs/**', 'docs/hello.md', 'dir/docs/my-file.txt', 'space/docs/plan/space.doc'],
    ['docs/**/*.md', 'docs/README.md', 'docs/mona/hello-world.md', 'docs/a/markdown/file.md'],
    ['**.js', 'index.js', 'src/js/app.js']
  ]) for (const file of files) assert.ok(matches(filter, file), `${filter} matches ${file}`);
  assert.ok(!matches('**/README.md', 'OLD-README.md'));
  assert.ok(!matches('**/docs/**', 'mydocs/a.md'));
  assert.ok(!matches('docs/**/*.md', 'docs.md'));
  for (const filter of ['!docs/**', 'a?.md', '[ab].md', 'a+']) assert.throws(() => pathPattern(filter), /not supported/);
});

test('gh gets one comparison and one start per workflow, as argument lists', async () => {
  const { calls, exec } = fakeGh([['packs/observations/data/co2.csv'], ['packs/observations/manifest.json']]);
  assert.deepEqual(await start(exec), ['ci.yml', 'knowledge.yml']);
  // The filter as a whole: without `previous_filename` a renamed file would lose its old name unnoticed.
  assert.deepEqual(calls[0], [
    'api', '--method', 'GET', 'repos/owner/repo/compare/main...automation/observations-refresh?per_page=1',
    '--jq', '[.files[] | [.filename, .previous_filename // empty]]'
  ]);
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

test('invalid repository names never reach gh', async () => {
  for (const repository of ['owner', 'owner/bad name', 'owner/name\n', ['owner/name'], null]) {
    const { exec, calls } = fakeGh([]);
    await assert.rejects(start(exec, { repository }), /GITHUB_REPOSITORY/);
    assert.deepEqual(calls, []);
  }
});

test('a failed or unreadable comparison starts every check and still reports the failure', async () => {
  for (const output of [undefined, 'not JSON', '{}', '[[]]', '[["a", null]]', '["not a pair"]']) {
    const gh = fakeGh([], { refuse: 'api' });
    const messages = [];
    const exec = (args) => args[0] === 'api' && output !== undefined ? output : gh.exec(args);
    await assert.rejects(start(exec, { log: (message) => messages.push(message) }), (error) => {
      assert.match(error.message, output === undefined ? /Comparison failed: refused/ : /Comparison failed:/);
      assert.equal(messages[0], error.message);
      return true;
    });
    assert.deepEqual(gh.started(), [ALWAYS, ...Object.keys(PATHS)]);
  }
});

test('a comparison failure and a failed start are reported together after trying every check', async () => {
  const gh = fakeGh([], { refuse: 'ci.yml' });
  const exec = async (args) => {
    if (args[0] === 'api') throw new Error('comparison timed out');
    return gh.exec(args);
  };
  await assert.rejects(start(exec), /comparison timed out.*Not started on automation\/observations-refresh: ci\.yml/);
  assert.deepEqual(gh.started(), [ALWAYS, ...Object.keys(PATHS)]);
});

// Read only the forms used here. If an unfamiliar form arrives, stop rather
// than silently exclude that workflow. Nested event filters are not triggers.
const workflowFiles = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
const linesOf = (text) => text.split(/\r?\n/).map((line) => line.replace(/(?:^|\s)#.*$/, '').trimEnd()).filter(Boolean);
const indent = (line) => line.search(/\S/);
const word = (raw) => {
  const match = /^(?:(\w[\w-]*)|'([\w-]+)'|"([\w-]+)")$/.exec(raw.trim());
  assert.ok(match, `cannot read workflow name or event: ${raw}`);
  return match[1] ?? match[2] ?? match[3];
};

function checksPullRequests(text) {
  const lines = linesOf(text);
  const headers = lines.filter((line) => /^(?:on|'on'|"on")\s*:/.test(line));
  assert.equal(headers.length, 1, 'expected one readable on: trigger');
  const header = headers[0];
  const value = header.slice(header.indexOf(':') + 1).trim();
  const tail = lines.slice(lines.indexOf(header) + 1);
  const end = tail.findIndex((line) => indent(line) === 0 && !/^-(?:\s|$)/.test(line));
  const children = tail.slice(0, end < 0 ? tail.length : end);
  let events;
  if (value) {
    assert.equal(children.length, 0, 'cannot read multiline trigger');
    const list = /^\[(.*)\]$/.exec(value);
    events = (list ? list[1].replace(/,\s*$/, '').split(',') : [value]).map(word);
  } else {
    assert.ok(children.length, 'empty trigger');
    const depth = Math.min(...children.map(indent));
    const sequence = children[0].trimStart().startsWith('- ');
    events = children.filter((line) => indent(line) === depth).map((line) => {
      const event = sequence ? /^-\s+(.+)$/.exec(line.trim()) : /^([^:]+):/.exec(line.trim());
      assert.ok(event, `cannot read workflow trigger: ${line}`);
      return word(event[1]);
    });
  }
  return events.includes('pull_request');
}

test('pull request triggers are distinguished from comments, target events and nested keys', () => {
  for (const text of [
    'on: pull_request', 'on: [push, pull_request]', 'on:\n  - push\n  - pull_request',
    'on:\n  pull_request:', 'on:\n    push:\n    pull_request:\n      branches: [main]',
    '"on":\n- "pull_request" # comment', "on: [ 'pull_request', push ]"
  ]) assert.ok(checksPullRequests(text), text);
  for (const text of [
    'on: pull_request_target', 'on: push # pull_request', 'on:\n  push:\n  # pull_request:',
    'on:\n  workflow_dispatch:\n    inputs:\n      pull_request:'
  ]) assert.equal(checksPullRequests(text), false, text);
  for (const text of ['on: [push,', 'on: *events', 'on:\n  !unsupported', 'on: {pull_request: {}}', 'name: a', 'on:\n- push\n-\n  pull_request\njobs:']) {
    assert.throws(() => checksPullRequests(text));
  }
});

// Only these jobs may dispatch workflows. Each push hands off to a job
// running reviewed code. The watch can request a paper intake.
const writers = new Map([
  ['observations.yml/start-checks', 'start checks on a pushed branch'],
  ['rebuild-knowledge.yml/start-checks', 'start checks on a rebuilt pull request'],
  ['watch.yml/watch', 'start paper intake']
]);

function actionWriters(name, text) {
  const result = [];
  const stack = [];
  for (const line of linesOf(text)) {
    while (stack.length && indent(line) <= stack.at(-1).depth) stack.pop();
    // An unindented sequence belongs to the trigger list checked above.
    if (!stack.length && /^(?:-\s|---$|\.\.\.$)/.test(line)) continue;
    const parent = stack.at(-1)?.field;
    const job = stack.length === 2 && stack[0].field === 'jobs';
    const scope = !stack.length || parent === 'jobs' || parent === 'permissions' || job;
    const key = /^\s*([^:]+):(?:\s+(.*))?$/.exec(line);
    if (!scope) continue;
    assert.ok(key, `${name}: expected a block mapping, found ${line}`);
    const field = word(key[1]);
    const value = key[2] ?? '';
    if (parent === 'jobs' || (!stack.length && field === 'jobs')) {
      assert.equal(value, '', `${name}: use block jobs so permissions can be checked`);
    } else if (field === 'permissions') {
      assert.ok(['', '{}', 'read-all'].includes(value), `${name}: use explicit block permissions, never write-all`);
    } else if (parent === 'permissions') {
      const access = word(value);
      assert.ok(['read', 'write', 'none'].includes(access), `${name}: cannot read permission ${line}`);
      if (field === 'actions' && access === 'write') {
        assert.equal(stack.length, 3, `${name}: actions: write must belong to a job`);
        assert.equal(stack[0].field, 'jobs');
        const job = `${name}/${stack[1].field}`;
        assert.ok(writers.has(job), `${job}: unexpected actions: write`);
        result.push(job);
      }
    }
    stack.push({ field, depth: indent(line) });
  }
  return result;
}

test('actions write permission is refused outside the named jobs', () => {
  for (const permissions of [
    'permissions: write-all', 'permissions: {actions: write}', 'permissions:\n  actions: write', "'permissions':\n  'actions': 'write'",
    'permissions:\n  write-all', 'permissions:\n  {"actions":"write"}', '? permissions\n: write-all', '"permis\\u0073ions": write-all'
  ]) {
    assert.throws(() => actionWriters('ci.yml', permissions));
    assert.throws(() => actionWriters('watch.yml', 'jobs:\n  other:\n    ' + permissions.replaceAll('\n', '\n    ')));
  }
  assert.throws(() => actionWriters('watch.yml', 'jobs:\n  watch:\n    permissions: write-all'));
});

test('all workflow files restrict actions writes to the jobs that dispatch workflows', () => {
  const found = workflowFiles.flatMap((name) => actionWriters(name, read(name)));
  assert.deepEqual(found.sort(), [...writers.keys()].sort());
});

for (const [name, paths] of Object.entries(PATHS)) {
  test(`the copied paths of ${name} equal those in the workflow file`, () => assert.deepEqual(paths, pullRequestPaths(name)));
}

test('every workflow that checks pull requests is started here, or is a known exception', () => {
  // The refresh job of observations.yml runs that workflow's checks on the new pack before it pushes: tested below.
  const exceptions = ['observations.yml'];
  const checking = workflowFiles.filter((name) => checksPullRequests(read(name)));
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

test('observations.yml starts the checks of the branch it pushed', () => {
  const jobs = block(read('observations.yml'), 'jobs');
  const refresh = block(jobs, 'refresh', 2);
  assert.match(block(refresh, 'outputs', 4), /^ {6}pushed: \$\{\{ steps\.propose\.outputs\.pushed \}\}(?: #.*)?$/);
  const proposing = steps(refresh).filter((step) => /^ {8}id: propose$/m.test(step));
  assert.equal(proposing.length, 1);
  // Right after the push, so that the output is set even if the pull request then fails.
  assert.match(proposing[0], /^ {10}git push .*"\$BRANCH"\n {10}echo "pushed=\$BRANCH" >> "\$GITHUB_OUTPUT"$/m);

  const starting = block(jobs, 'start-checks', 2);
  assert.match(starting, /^ {4}needs: refresh$/m);
  assert.deepEqual(starting.match(/^ {4}if: .*$/gm), ["    if: ${{ !cancelled() && needs.refresh.outputs.pushed != '' }}"]);
  assert.match(starting, /^ {10}ref: main$/m);
  assert.equal(steps(starting).at(-1), [
    'run: node pipeline/github/start-checks.mjs "$BRANCH"',
    '        env:',
    '          GH_TOKEN: ${{ github.token }}',
    '          BRANCH: ${{ needs.refresh.outputs.pushed }}'
  ].join('\n'));
});

test('observations.yml runs every command of its self-test on the new pack before it proposes it', () => {
  const jobs = block(read('observations.yml'), 'jobs');
  const refresh = steps(block(jobs, 'refresh', 2));
  const mirrored = refresh.findIndex((step) => /^ {8}id: mirror$/m.test(step));
  const proposed = refresh.findIndex((step) => /^ {8}id: propose$/m.test(step));
  assert.ok(mirrored >= 0 && proposed > mirrored);
  const between = refresh.slice(mirrored + 1, proposed);
  const checks = steps(block(jobs, 'self-test', 2)).flatMap((step) => /^run: (.*)$/m.exec(step)?.[1] ?? []);
  assert.equal(checks.length, 2);
  for (const check of checks) {
    // A name and the command, and nothing that could skip it or let it fail.
    assert.ok(between.some((step) => /^name: .*\n {8}run: (.*)\n?$/.exec(step)?.[1] === check), `not run before proposing: ${check}`);
  }
});
