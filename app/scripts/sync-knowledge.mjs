// Write the entries of the shared knowledge graph (knowledge/entries/ in the
// repository) to static/knowledge-entries/ (generated, not committed): one file
// with every entry and every retired id, and its manifest. An import into the
// local library is checked against them (src/lib/library). The pack of the
// `knowledge` store holds flattened rows, from which an entry cannot be rebuilt.
//
//   npm run knowledge-entries    also runs before `npm run dev`, `check`, `test` and `build`
//
// Quotations stay out: they belong to their owners and are not shipped
// (knowledge/README.md).

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPack, sha256Hex } from '../../knowledge/core/index.mjs';
import { entriesOf, readTree, repoRoot } from '../../pipeline/knowledge/tree.mjs';
import { check } from '../../pipeline/knowledge/validate.mjs';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'static', 'knowledge-entries');

const { problems } = check(repoRoot);
if (problems.length > 0) {
	console.error(`\nsync-knowledge: ${problems.length} problems in knowledge/; run \`node pipeline/knowledge/validate.mjs\`\n`);
	process.exit(1);
}

const tree = readTree(repoRoot);
const withoutQuotes = (entry) => (entry.supported_by ? { ...entry, supported_by: entry.supported_by.map(({ quote: _, ...support }) => support) } : entry);
const entries = entriesOf(tree, repoRoot).map(withoutQuotes);
const text = JSON.stringify({ format: 1, entries, retired: tree.retired.map((item) => item.entry) }) + '\n';
const bytes = Buffer.byteLength(text);

// Licence and sources are those of the pack made from the same entries.
const { manifest: pack } = await buildPack(entries);
const manifest = {
	format: 1,
	name: 'knowledge-entries',
	title: 'Entries of the knowledge graph',
	description: 'Every entry of knowledge/entries/ without its quotations, and the ids that were retired. A local import is checked against them.',
	built: pack.built,
	licence: pack.licence,
	attribution: 'World Data Models contributors. Each source is named, with its own licence, under `sources`.',
	pack_sha256: pack.sha256,
	entries: entries.length,
	retired: tree.retired.length,
	files: [{ path: 'entries.json', bytes, sha256: await sha256Hex(text) }],
	sources: pack.sources
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'entries.json'), text);
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, '\t') + '\n');
console.log(`sync-knowledge: ${entries.length} entries, ${manifest.retired} retired ids, ${bytes} bytes`);
