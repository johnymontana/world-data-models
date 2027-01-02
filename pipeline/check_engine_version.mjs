#!/usr/bin/env node
// node pipeline/check_engine_version.mjs
// Read the checkout only. This runs before installing either npm packages or the wheel.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function checkEngineVersion(root = join(import.meta.dirname, '..')) {
	const problems = [];
	const read = (file) => readFileSync(join(root, file), 'utf8');
	function json(file) {
		try {
			return JSON.parse(read(file));
		} catch (error) {
			throw new Error(`${file}: ${error.message}`);
		}
	}

	const wasm = '@relate/relate-wasm';
	const dependencies = json('app/package.json').dependencies;
	const version = dependencies?.[wasm];
	if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
		return { problems: [`app/package.json: pin ${wasm} to an exact version (major.minor.patch)`] };
	}

	function check(where, actual, expected = version) {
		if (actual === expected) return;
		problems.push(`${where}: expected ${expected} from app/package.json, found ${JSON.stringify(actual) ?? 'no pin'}`);
	}

	// npm can install a different copy under a dependency when the versions diverge.
	const lock = 'app/package-lock.json';
	const packages = json(lock).packages ?? {};
	const spatial = Object.keys(dependencies).find((name) => name.endsWith('/spatially-relate'));
	const consumers = new Set(['']);
	if (spatial) consumers.add(`node_modules/${spatial}`);
	else problems.push('app/package.json: missing spatially-relate dependency');
	const enginePath = `node_modules/${wasm}`;
	const installs = new Set([enginePath]);
	for (const [path, entry] of Object.entries(packages)) {
		if (entry?.dependencies?.[wasm] !== undefined) consumers.add(path);
		if (path.endsWith(`/${enginePath}`)) installs.add(path);
	}
	for (const path of consumers) {
		check(`${lock} (${path || 'root'}) dependencies.${wasm}`, packages[path]?.dependencies?.[wasm]);
	}
	for (const path of installs) {
		check(`${lock} (${path}) version`, packages[path]?.version);
		const tarball = packages[path]?.resolved?.split('/').at(-1);
		check(`${lock} (${path}) resolved`, tarball, `relate-wasm-${version}.tgz`);
	}

	// Check every install, including unpinned or ranged requirements. A mention of
	// the wheel in prose or a commented-out workflow command does not count.
	const wheel = `relate-db==${version}`;
	const required = [
		'.github/workflows/knowledge.yml', 'app/README.md', 'knowledge/README.md',
		'pipeline/build_bundle.py', 'pipeline/knowledge/build.mjs'
	];
	// Other workflows need a matching pin only when they install the wheel.
	const workflows = readdirSync(join(root, '.github/workflows'))
		.filter((name) => /\.ya?ml$/.test(name))
		.map((name) => `.github/workflows/${name}`);
	for (const file of new Set([...required, ...workflows])) {
		const text = read(file).replace(/#.*/g, '').replace(/\\\r?\n/g, ' ');
		const installs = text.split('\n').filter((line) => /\bpip(?:3(?:\.\d+)?)?["']?\s+install\b/.test(line));
		const pins = [...installs.join('\n').matchAll(/(?:^|[\s"'`])(relate[-_.]+db\b[^\s"'`;&|]*)/gi)];
		if (!pins.length && required.includes(file)) check(file, undefined, wheel);
		for (const [, pin] of pins) check(file, pin.replace(/^relate[-_.]+db/i, 'relate-db'), wheel);
	}

	// Test the executable pins independently of the setup instructions in the headers.
	const builders = [
		['pipeline/build_atlas.sh', 'engine_wanted'],
		['pipeline/build_coast_bundle.py', 'ENGINE']
	];
	for (const [file, variable] of builders) {
		const assignments = new RegExp(`^[ \\t]*${variable}[ \\t]*=[ \\t]*([^#\\n]*)`, 'gm');
		const values = Array.from(read(file).matchAll(assignments), ([, value]) => value.trim().replace(/^(["'])(.*)\1$/, '$2'));
		if (!values.length) check(`${file} ${variable}`, undefined);
		for (const value of values) check(`${file} ${variable}`, value);
	}
	for (const file of ['pipeline/build_atlas.sh', 'pipeline/build_coast_bundle.py', 'pipeline/build_pattern_pack.py']) {
		for (const [, pin] of read(file).matchAll(/\bRelate CLI.*?\b(\d+\.\d+\.\d+\w*)/g)) check(`${file} Relate CLI`, pin);
	}

	const bundles = 'app/static/bundles';
	const files = readdirSync(join(root, bundles));
	const reports = files.filter((file) => file.endsWith('.json'));
	if (!reports.length) check(`${bundles}/*.json engine`, undefined);
	for (const bundle of files.filter((file) => file.endsWith('.rl'))) {
		const report = bundle.replace(/\.rl$/, '.json');
		if (!reports.includes(report)) problems.push(`${bundles}/${bundle}: missing ${report}`);
	}
	for (const report of reports) {
		const file = `${bundles}/${report}`;
		const { engine, build } = json(file);
		check(`${file} engine`, engine);
		if (build?.tools?.relate !== undefined) check(`${file} build.tools.relate`, build.tools.relate);
	}
	return { version, reports: reports.length, problems };
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
	const { version, reports, problems } = checkEngineVersion();
	if (problems.length) {
		console.error(problems.join('\n'));
		process.exitCode = 1;
	} else {
		console.log(`Relate ${version} matches the lock file, builders, install commands and ${reports} bundle reports.`);
	}
}
