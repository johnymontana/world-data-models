// Copy the model input packs (packs/*/ in the repository) to
// static/model-packs/ (generated, not committed), so the app serves them from
// its own origin and git holds them once.
//
//   npm run model-packs          also runs before `npm run dev` and `npm run build`
//
// Any directory under packs/ with a manifest.json is a pack. Only files the
// manifest lists are copied, and only if their checksums match.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(appDir, '..', 'packs');
const outDir = join(appDir, 'static', 'model-packs');

const packs = readdirSync(sourceDir).filter((name) => existsSync(join(sourceDir, name, 'manifest.json')));

rmSync(outDir, { recursive: true, force: true });
for (const pack of packs) {
	const manifestBytes = readFileSync(join(sourceDir, pack, 'manifest.json'));
	const files = JSON.parse(manifestBytes.toString('utf8')).files ?? [];
	let bytes = 0;
	const copy = (path, data) => {
		const to = join(outDir, pack, path);
		mkdirSync(dirname(to), { recursive: true });
		writeFileSync(to, data);
	};
	for (const entry of files) {
		const path = entry.path ?? entry.file;
		const data = readFileSync(join(sourceDir, pack, path));
		if (createHash('sha256').update(data).digest('hex') !== entry.sha256) {
			console.error(`\nsync-packs: packs/${pack}/${path} does not match the checksum in its manifest\n`);
			process.exit(1);
		}
		copy(path, data);
		bytes += data.length;
	}
	copy('manifest.json', manifestBytes);
	console.log(`sync-packs: ${pack}, ${files.length} files, ${bytes} bytes, checksums match`);
}
