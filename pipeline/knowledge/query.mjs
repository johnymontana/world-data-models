#!/usr/bin/env node
// What the knowledge graph already knows, for the watch and the intake.
//
//   node pipeline/knowledge/query.mjs ids
//   node pipeline/knowledge/query.mjs dois              doi and the id of its source, tab-separated
//   node pipeline/knowledge/query.mjs doi <doi>         exit 0 and its source's id if known, 3 if not
//   node pipeline/knowledge/query.mjs terms             id, type and search terms, tab-separated
//   node pipeline/knowledge/query.mjs all               everything, as JSON
//
// Options: --json for the first four; --root <dir> for another checkout. A DOI
// may be written any usual way. Exit codes: 0 done, 2 called wrongly, 3 not known.

import { resolve } from 'node:path';
import { knownItems, normaliseDoi } from '../../knowledge/core/index.mjs';
import { UsageError, entriesOf, parseOptions, readTree, repoRoot, runMain } from './tree.mjs';

async function main(argv) {
	const options = parseOptions(argv, { json: 'flag', root: 'value' });
	const [what, value, ...rest] = options._;
	if (rest.length > 0 || (value !== undefined && what !== 'doi')) throw new UsageError('too many arguments');
	const root = options.root ? resolve(options.root) : repoRoot;
	const known = knownItems(entriesOf(readTree(root), root));
	const print = (data, lines) => console.log(options.json ? JSON.stringify(data, null, '\t') : lines.join('\n'));
	switch (what) {
		case 'ids': print(known.ids, known.ids); return 0;
		case 'dois': print(known.dois, Object.entries(known.dois).map((pair) => pair.join('\t'))); return 0;
		case 'terms': print(known.terms, known.terms.map(({ id, type, terms }) => [id, type, ...terms].join('\t'))); return 0;
		case 'all': console.log(JSON.stringify(known, null, '\t')); return 0;
		case 'doi': {
			const doi = normaliseDoi(value);
			if (!doi) throw new UsageError('not a DOI');
			const id = Object.hasOwn(known.dois, doi) ? known.dois[doi] : null;
			print({ doi, id }, [id ?? `${doi} is not known`]);
			return id ? 0 : 3;
		}
		default: throw new UsageError('say what to list: ids, dois, doi <doi>, terms or all');
	}
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await runMain(main);
