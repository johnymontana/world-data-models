// Only the scripts checked out from main may run with permission to push.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { gh, pullRequestHead } from '../github/start-checks.mjs';

export async function rebuildPr(command, env, exec = gh, git = (args) =>
	execFileSync('git', ['-C', 'source', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim()
) {
	const { GITHUB_REPOSITORY: repository, PR: number, GITHUB_SHA: main } = env;
	const { branch, sha, base } = await pullRequestHead({ repository, number, exec });
	if (command !== 'comment' && base !== main) throw new Error('Main changed. Run the workflow again on the new main.');
	const output = (line) => appendFileSync(env.GITHUB_OUTPUT, line + '\n');
	if (command === 'plan') {
		output('head=' + sha);
	} else if (command === 'push') {
		if (sha !== env.HEAD_SHA) throw new Error('The branch changed. Rebuild its new head.');
		const commit = git(['rev-parse', 'HEAD']);
		if (commit === sha) {
			console.log('Branch up to date. Nothing to push.');
			return;
		}
		if (!/^[a-f0-9]{40}$/.test(commit) || git(['rev-parse', 'HEAD^1']) !== sha) throw new Error('Unexpected parent of the generated commit.');
		try {
			git(['push', 'origin', commit + ':refs/heads/' + branch]);
		} catch {
			throw new Error('Push refused. If main changed a workflow file, GitHub may require a local merge. See the commands in knowledge/README.md under “If the pack conflicts with main”.');
		}
		output('pushed=' + commit);
	} else if (command === 'comment') {
		const link = env.GITHUB_SERVER_URL + '/' + repository;
		const run = '[Rebuild log](' + link + '/actions/runs/' + env.GITHUB_RUN_ID + ')';
		const instructions = '[local commands](' + link + '/blob/main/knowledge/README.md#if-the-pack-conflicts-with-main)';
		let result = env.PUSHED
			? 'Rebuilt the knowledge files in ' + env.PUSHED + '. Check the runs on that commit before merging.'
			: env.PUBLISH_RESULT === 'success'
				? 'The branch and its knowledge files were up to date. Nothing was pushed.'
				: 'The rebuild failed. Check the log for the conflicting paths, validation or push error. If the push was refused after a workflow change on main, use the ' + instructions + '.';
		if (base !== main) {
			result = (env.PUSHED ? result + ' ' : 'Nothing was pushed. ') +
				'Main changed during this run. Rebuild against the new main.';
		}
		await exec(['api', '--method', 'POST', 'repos/' + repository + '/issues/' + number + '/comments', '-f', 'body=' + result + '\n\n' + run]);
	} else throw new Error('Expected plan, push or comment.');
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
	try {
		await rebuildPr(process.argv[2], process.env);
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
