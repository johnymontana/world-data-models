// What every browser check needs: a build, a preview server on a free port,
// Chromium, and pass/fail reporting. Used by scripts/e2e.mjs and the spikes.
//
// Playwright and Chromium are expected to be installed globally; they are not
// dependencies of the app.

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** As set for the build: `/world-data-models` for a Pages build, empty for the root. */
export const base = process.env.BASE_PATH ?? '';

/** The globally installed Playwright: on NODE_PATH, or else in npm's global directory. */
export function loadPlaywright() {
	const require = createRequire(import.meta.url);
	try {
		return require('playwright');
	} catch {
		const root = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout?.trim();
		try {
			return createRequire(pathToFileURL(join(root, 'noop.js')))('./playwright');
		} catch {
			throw new Error('Playwright is not installed globally: `npm install -g playwright && playwright install chromium`');
		}
	}
}

/** Build the app, unless `--no-build` was given. Exits if the build fails. */
export function buildApp() {
	if (process.argv.includes('--no-build')) return;
	const build = spawnSync('npm', ['run', 'build'], { cwd: appDir, env: process.env, stdio: 'inherit' });
	if (build.status !== 0) process.exit(build.status ?? 1);
}

function freePort() {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, 'localhost', () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});
}

/**
 * Serve build/ with `vite preview`. Uses $PORT if set, else a free port.
 * Returns the origin, the app's root URL (ending in `/`) and `stop`.
 */
export async function serveApp() {
	const port = Number(process.env.PORT) || (await freePort());
	const origin = `http://localhost:${port}`;
	const url = `${origin}${base}/`;
	const child = spawn(process.execPath, [join(appDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(port), '--strictPort'], {
		cwd: appDir,
		env: process.env,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	// Also when the script crashes: a preview left behind would block the next run.
	process.once('exit', () => child.kill());
	const exited = new Promise((resolve) => child.once('exit', resolve));
	// Vite allows one preview per project, so wait until this one is gone: the next run may start at once.
	const stop = async () => {
		child.kill();
		await exited;
	};
	let output = '';
	child.stdout.on('data', (chunk) => (output += chunk));
	child.stderr.on('data', (chunk) => (output += chunk));
	for (let i = 0; i < 100; i += 1) {
		if (child.exitCode !== null) throw new Error(`vite preview exited:\n${output}`);
		if (await fetch(url).then((r) => r.ok, () => false)) return { origin, url, stop };
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	await stop();
	throw new Error(`vite preview did not answer at ${url}:\n${output}`);
}

export function expect(condition, message) {
	if (!condition) throw new Error(message);
}

/**
 * A `check(id, description, fn)` that runs `fn`, prints PASS or FAIL with what
 * it returned or threw, and appends the outcome to `entries`. A failed check
 * does not stop the next one. `only` limits which ids run.
 */
export function createCheck(entries, only) {
	return async function check(id, description, fn) {
		if (only && !only.includes(id)) return;
		const entry = { id, description, pass: false, detail: '' };
		entries.push(entry);
		try {
			entry.detail = (await fn()) ?? '';
			entry.pass = true;
		} catch (err) {
			entry.detail = err instanceof Error ? err.message : String(err);
		}
		console.log(`${entry.pass ? 'PASS' : 'FAIL'}  ${id}  ${description}${entry.detail ? `\n      ${entry.detail}` : ''}`);
	};
}
