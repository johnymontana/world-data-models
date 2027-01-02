// Each model has its own graph. The key of its SystemModel also identifies
// the corresponding Model in knowledge.
import type { Constellation } from '../../runtime';
import { storeOpener } from '../../runtime/opener';
import type { SystemEdge, SystemGraph, SystemModel, SystemVariable } from './types';

export const WORLD3_STORE = 'systems-world3';

/** Open the read-only graph once per tab, even when two views ask together. */
export function world3Reader(runtime: Constellation, manifestUrl: string): () => Promise<SystemGraph> {
	const open = storeOpener(runtime);
	return async () => {
		const info = await open({
			name: WORLD3_STORE,
			kind: 'bundle-readonly',
			worker: 'reference',
			source: { type: 'pack', url: manifestUrl }
		});
		if (info.status !== 'ready') throw new Error(`World3 store ${info.status}: ${info.detail}`);

		const query = async (cypher: string) => (await runtime.query(WORLD3_STORE, cypher)).rows;
		const [models, variables, edges] = await Promise.all([
			query('MATCH (m:SystemModel) RETURN properties(m) AS model'),
			query('MATCH (v:SystemVariable) RETURN properties(v) AS variable ORDER BY v.key'),
			query('MATCH (a)-[r]->(b) RETURN a.key AS a, type(r) AS rel, b.key AS b ORDER BY a, rel, b')
		]);
		const model = models[0]?.model as SystemModel | undefined;
		if (models.length !== 1 || model?.key !== 'world3') throw new Error('Expected one World3 model in the store');
		return {
			model,
			variables: variables.map((row) => row.variable as SystemVariable),
			edges: edges.map(({ a, rel, b }) => ({ from: a, type: rel, to: b }) as SystemEdge)
		};
	};
}
