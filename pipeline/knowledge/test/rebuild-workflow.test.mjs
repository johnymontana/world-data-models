import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rebuildPr } from '../rebuild-pr.mjs';

// Check the block form used by this workflow. Keep every line of a multiline
// run step so an extra command in the write job cannot go unnoticed.
const workflow = readFileSync(new URL('../../../.github/workflows/rebuild-knowledge.yml', import.meta.url), 'utf8')
	.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#')).join('\n');
function block(text, key) {
	const lines = text.split('\n');
	const start = lines.indexOf(key + ':');
	assert.notEqual(start, -1, key);
	const children = [];
	for (let i = start + 1; lines[i]?.startsWith('  '); i++) children.push(lines[i].slice(2));
	return children.join('\n');
}
const fields = (text) => text.split('\n').filter((line) => !line.startsWith(' '));
const steps = (job) => block(job, 'steps').split(/^- /m).slice(1);
function actionOrCommand(step) {
	const action = /^(?:  )?uses: (actions\/[\w-]+)@[a-f0-9]{40}(?: #.*)?$/m.exec(step);
	const command = /^(?:  )?run: (.*(?:\n    .*)*)/m.exec(step);
	assert.notEqual(Boolean(action), Boolean(command), step);
	return action ? action[1] : command[1].replace(/^\|\n +/, '').replace(/ \\\n +/g, ' ');
}
const jobs = block(workflow, 'jobs');
const build = block(jobs, 'build');
const publish = block(jobs, 'publish');
const checks = block(jobs, 'start-checks');

test('the manual PR rebuild separates building, publishing and starting checks', () => {
	const trigger = block(workflow, 'on');
	assert.deepEqual(fields(trigger), ['workflow_dispatch:']);
	const inputs = block(block(trigger, 'workflow_dispatch'), 'inputs');
	assert.deepEqual(fields(inputs), ['pr:']);
	assert.match(block(inputs, 'pr'), /^type: number\nrequired: true$/m);
	assert.equal(block(workflow, 'env'), 'PR: ${{ inputs.pr }}');
	assert.match(workflow, /^permissions: \{\}$/m);
	assert.deepEqual(fields(jobs), ['build:', 'publish:', 'start-checks:']);
	assert.equal(block(build, 'permissions'), 'contents: read\npull-requests: read');
	assert.equal(block(publish, 'permissions'), 'contents: write\npull-requests: write');
	assert.equal(block(checks, 'permissions'), 'contents: read\npull-requests: read\nactions: write');
	assert.match(build, /^if: github\.ref == 'refs\/heads\/main'$/m);
	assert.match(build, /relate-db==1\.7\.0\b/);
	assert.match(build, /node trusted\/pipeline\/knowledge\/rebuild-branch\.mjs build --root source/);
	assert.match(build, /uses: actions\/upload-artifact@/);
	const checkouts = steps(build).filter((step) => step.startsWith('uses: actions/checkout@'));
	assert.equal(checkouts.length, 2);
	for (const checkout of checkouts) assert.match(checkout, /persist-credentials: false/);
	assert.ok(build.includes('path: ${{ runner.temp }}/pack/generated.json'));
});

test('the writer checks out the PR as data and runs only the trusted scripts pinned to main', () => {
	assert.match(publish, /^needs: build$/m);
	assert.match(publish, /^if: "!cancelled\(\) && github\.ref == 'refs\/heads\/main'"$/m);
	assert.doesNotMatch(workflow, /\b(?:working-directory|shell|NODE_OPTIONS|BASH_ENV):/);
	const writer = steps(publish);
	assert.deepEqual(writer.map(actionOrCommand), [
		'actions/checkout', 'actions/setup-node', 'node trusted/pipeline/knowledge/rebuild-pr.mjs plan',
		'actions/checkout', 'actions/download-artifact',
		'node trusted/pipeline/knowledge/rebuild-branch.mjs apply --root source --head "$HEAD_SHA" --main "$GITHUB_SHA" --output "$RUNNER_TEMP/pack"',
		'node trusted/pipeline/knowledge/rebuild-pr.mjs push',
		'node trusted/pipeline/knowledge/rebuild-pr.mjs comment'
	]);
	assert.ok(writer[0].includes('ref: ${{ github.sha }}\n    path: trusted\n    persist-credentials: false'));
	assert.ok(writer[3].includes('ref: ${{ steps.plan.outputs.head }}\n    path: source'));
	assert.ok(writer[4].includes('path: ${{ runner.temp }}/pack'));
	for (const step of writer.slice(3, 7)) assert.match(step, /^  if: needs\.build\.result == 'success'$/m);
	for (const step of writer.slice(5, 7)) assert.ok(step.includes('HEAD_SHA: ${{ steps.plan.outputs.head }}'));
	assert.match(writer[7], /^  if: "!cancelled\(\)"$/m);
	assert.ok(writer[7].includes('PUSHED: ${{ steps.push.outputs.pushed }}'));
	assert.ok(writer[7].includes('PUBLISH_RESULT: ${{ steps.push.outcome }}'));
});

test('only a pushed commit starts checks, with the PR number and exact new SHA', () => {
	assert.equal(block(publish, 'outputs'), 'pushed: ${{ steps.push.outputs.pushed }}');
	assert.match(checks, /^needs: publish$/m);
	assert.match(checks, /^if: "!cancelled\(\) && github\.ref == 'refs\/heads\/main' && needs\.publish\.outputs\.pushed != ''"$/m);
	const dispatch = steps(checks);
	assert.deepEqual(dispatch.map(actionOrCommand), [
		'actions/checkout', 'actions/setup-node', 'node pipeline/github/start-checks.mjs --pr "$PR" "$PUSHED"'
	]);
	assert.ok(dispatch[0].includes('ref: ${{ github.sha }}'));
	assert.ok(dispatch[2].includes('PUSHED: ${{ needs.publish.outputs.pushed }}'));
});

const repo = { full_name: 'owner/repo' };
const main = 'a'.repeat(40), head = 'b'.repeat(40), rebuilt = 'c'.repeat(40);
const branch = 'Review/pack-54';
const push = ['push', 'origin', rebuilt + ':refs/heads/' + branch];
function fixture(t, { commit = rebuilt, parent = head, refuse = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'rebuild-pr-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = {
		GITHUB_REPOSITORY: repo.full_name, PR: '54', GITHUB_SHA: main, HEAD_SHA: head,
		GITHUB_OUTPUT: join(dir, 'output'), GITHUB_SERVER_URL: 'https://example.org', GITHUB_RUN_ID: '123'
	};
	writeFileSync(env.GITHUB_OUTPUT, '');
	const pull = {
		number: 54, state: 'open', base: { repo, ref: 'main', sha: main }, head: { repo, ref: branch, sha: head }
	};
	const calls = [], comments = [];
	const exec = async (args) => {
		if (args[2] === 'GET') {
			assert.deepEqual(args, ['api', '--method', 'GET', 'repos/owner/repo/pulls/54']);
			return JSON.stringify(pull);
		}
		assert.deepEqual(args.slice(0, -1), ['api', '--method', 'POST', 'repos/owner/repo/issues/54/comments', '-f']);
		comments.push(args.at(-1));
	};
	const git = (args) => {
		calls.push(args);
		if (args[0] === 'rev-parse') return args[1] === 'HEAD' ? commit : parent;
		assert.deepEqual(args, push);
		if (refuse) throw new Error('refused');
	};
	const run = (command, extra) => rebuildPr(command, { ...env, ...extra }, exec, git);
	const comment = async (extra) => {
		await run('comment', extra);
		assert.equal(comments.length, 1);
		assert.match(comments[0], /^body=/);
		assert.ok(comments[0].includes('https://example.org/owner/repo/actions/runs/123'));
		return comments[0];
	};
	return { pull, calls, run, comment, output: () => readFileSync(env.GITHUB_OUTPUT, 'utf8') };
}

test('plan pins the PR head, push uses one non-forced refspec, and the comment names the commit', async (t) => {
	const { run, output, calls, comment, pull } = fixture(t);
	await run('plan');
	assert.equal(output(), 'head=' + head + '\n');
	await run('push');
	assert.deepEqual(calls, [['rev-parse', 'HEAD'], ['rev-parse', 'HEAD^1'], push]);
	assert.equal(output(), 'head=' + head + '\npushed=' + rebuilt + '\n');
	pull.head.sha = rebuilt;
	assert.ok((await comment({ PUSHED: rebuilt, PUBLISH_RESULT: 'success' })).includes(rebuilt));
});

test('an unchanged branch has no push, dispatch output or misleading success comment', async (t) => {
	const { run, output, calls, comment } = fixture(t, { commit: head });
	await run('push');
	assert.deepEqual(calls, [['rev-parse', 'HEAD']]);
	assert.equal(output(), '');
	assert.match(await comment({ PUBLISH_RESULT: 'success' }), /up to date.*nothing was pushed/i);
});

test('a change to either tip stops the push before inspecting the generated commit', async (t) => {
	for (const [tip, message] of [['base', /main changed/i], ['head', /branch changed/i]]) {
		const { pull, run, output, calls } = fixture(t);
		pull[tip].sha = 'd'.repeat(40);
		await assert.rejects(run('push'), message);
		assert.deepEqual(calls, []);
		assert.equal(output(), '');
	}
});

test('a generated commit must directly extend the pinned PR head', async (t) => {
	const { run, output, calls } = fixture(t, { parent: main });
	await assert.rejects(run('push'), /unexpected parent/i);
	assert.deepEqual(calls, [['rev-parse', 'HEAD'], ['rev-parse', 'HEAD^1']]);
	assert.equal(output(), '');
});

test('a refused push gives local merge guidance without retrying or starting checks', async (t) => {
	const { run, output, calls, comment } = fixture(t, { refuse: true });
	await assert.rejects(run('push'), /push refused.*workflow.*knowledge\/README\.md/i);
	assert.deepEqual(calls, [['rev-parse', 'HEAD'], ['rev-parse', 'HEAD^1'], push]);
	assert.equal(output(), '');
	const body = await comment({ PUBLISH_RESULT: 'failure' });
	assert.match(body, /failed.*workflow.*local commands/i);
	assert.ok(body.includes('/blob/main/knowledge/README.md#if-the-pack-conflicts-with-main'));
});

test('main advancing stops planning and pushing but an eligible PR still gets a report', async (t) => {
	const { run, pull, calls, comment } = fixture(t);
	pull.base.sha = 'd'.repeat(40);
	for (const command of ['plan', 'push']) await assert.rejects(run(command), /main changed/i);
	assert.match(await comment({ PUBLISH_RESULT: 'skipped' }), /nothing was pushed.*main changed/i);
	assert.deepEqual(calls, []);
});

test('the report still identifies a successful push when main advances afterwards', async (t) => {
	const { run, pull, comment } = fixture(t);
	await run('push');
	pull.head.sha = rebuilt;
	pull.base.sha = 'd'.repeat(40);
	const body = await comment({ PUSHED: rebuilt, PUBLISH_RESULT: 'success' });
	assert.ok(body.includes(rebuilt));
	assert.match(body, /main changed/i);
});

test('a comment also requires an open pull request of this repository', async (t) => {
	const { run, pull } = fixture(t);
	pull.state = 'closed';
	await assert.rejects(run('comment'), /open/i);
});
