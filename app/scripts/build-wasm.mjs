// Build every model crate to WebAssembly and put the modules where the app
// bundles them from: src/lib/models/wasm/ (generated, not committed).
//
//   npm run wasm                 also runs before `npm run dev` and `npm run build`
//
// A model crate is any workspace member under crates/ with a `cdylib` target;
// a new one is picked up without touching this script. Vite gives each module
// a content-hashed name in the build, so it can be cached for ever.
//
// Without Rust, modules from an earlier run are used if they are all there.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(appDir, '..');
const outDir = join(appDir, 'src', 'lib', 'models', 'wasm');
const indexFile = join(outDir, 'index.json');
const TARGET = 'wasm32-unknown-unknown';

function fail(message) {
	console.error(`\nbuild-wasm: ${message}\n`);
	process.exit(1);
}

function cargo(args, stdio) {
	return spawnSync('cargo', args, { cwd: repo, stdio, encoding: 'utf8', maxBuffer: 1 << 28 });
}

const metadata = cargo(['metadata', '--format-version', '1', '--no-deps', '--locked'], ['ignore', 'pipe', 'pipe']);

if (metadata.error?.code === 'ENOENT') {
	const index = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : null;
	if (index?.length > 0 && index.every((m) => existsSync(join(outDir, `${m.crate}.wasm`)))) {
		console.warn(`build-wasm: cargo was not found; using the ${index.length} module(s) built earlier, which may be out of date.`);
		process.exit(0);
	}
	fail(
		'the WebAssembly models have not been built, and cargo was not found.\n' +
			`Install Rust (https://rustup.rs), run \`rustup target add ${TARGET}\`, then \`npm run wasm\`.`
	);
}
if (metadata.status !== 0) fail(`cargo metadata failed:\n${metadata.stderr}`);

const { packages, target_directory: targetDir } = JSON.parse(metadata.stdout);
const models = packages.flatMap((pkg) => {
	if (!pkg.manifest_path.startsWith(join(repo, 'crates') + sep)) return [];
	const library = pkg.targets.find((t) => t.crate_types.includes('cdylib'));
	return library ? [{ crate: pkg.name, version: pkg.version, file: `${library.name.replaceAll('-', '_')}.wasm` }] : [];
});
if (models.length === 0) fail('no crate under crates/ has a cdylib target.');

const build = cargo(['build', '--locked', '--release', '--target', TARGET, ...models.flatMap((m) => ['-p', m.crate])], 'inherit');
if (build.status !== 0) fail(`cargo build failed. If the target is missing: \`rustup target add ${TARGET}\`.`);

/** Write only what changed, so a dev server does not reload for nothing. */
function writeIfChanged(file, bytes) {
	if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes);
}

mkdirSync(outDir, { recursive: true });
const index = models.map(({ crate, version, file }) => {
	const bytes = readFileSync(join(targetDir, TARGET, 'release', file));
	writeIfChanged(join(outDir, `${crate}.wasm`), bytes);
	return { crate, version, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
});
writeIfChanged(indexFile, Buffer.from(JSON.stringify(index, null, '\t') + '\n'));

const keep = new Set(['index.json', ...index.map((m) => `${m.crate}.wasm`)]);
for (const file of readdirSync(outDir)) if (!keep.has(file)) rmSync(join(outDir, file));

for (const m of index) console.log(`build-wasm: ${m.crate} ${m.version}, ${m.bytes} bytes, sha256 ${m.sha256.slice(0, 12)}`);
