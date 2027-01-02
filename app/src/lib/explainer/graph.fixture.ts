import { readFileSync } from 'node:fs';
import { INTERACTIVE_EXPRESSION_BYTES } from '../runtime/constellation';
import { files, ORIGIN, reset, tab } from '../runtime/testing/rig';

/** Only the checked public graph is present, even for the manual evaluation. */
export async function graph() {
	reset();
	const db = tab({ engineOptions: { expressionMemoryLimit: INTERACTIVE_EXPRESSION_BYTES } });
	const report = new URL('../../../static/bundles/knowledge.json', import.meta.url);
	const { sha256 } = JSON.parse(readFileSync(report, 'utf8'));
	const url = `${ORIGIN}/knowledge.rl`;
	files.set(url, new Uint8Array(readFileSync(new URL('knowledge.rl', report))));
	const store = await db.addStore({ name: 'knowledge', worker: 'reference', kind: 'bundle-readonly', source: { type: 'bundle', url, sha256 } });
	if (store.status !== 'ready') throw new Error('Could not open the knowledge bundle');
	return db;
}
