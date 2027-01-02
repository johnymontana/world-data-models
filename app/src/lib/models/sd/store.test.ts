// Exercise the real store host, Relate and the compiled program. Only the
// browser around the engine is provided by the runtime's test rig.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { instantiate } from '../../../../../crates/wdm-sd/js/wdm-sd.mjs';
import { files, ORIGIN, requests, reset, tab } from '../../runtime/testing/rig';
import { compile } from './compiler';
import { WORLD3_STORE, world3Reader } from './store';
import { packDirectory, readGraph } from './testing';
import type { SystemGraph } from './types';

// Compare every property and relationship independently of row order.
function sorted(graph: SystemGraph) {
	return {
		model: graph.model,
		variables: graph.variables.toSorted((a, b) => a.key.localeCompare(b.key)),
		edges: graph.edges.map(({ from, type, to }) => [from, type, to]).sort()
	};
}

// Relate and the graph read took 2.146 s idle and 34.509 s under load.
// One-minute loads at suite start were 1.12 and 25.02 with 32 busy loops in the same session for the latter.
test('the World3 store and the pack files give identical results at every step', async ({ onTestFinished }) => {
	reset();
	const runtime = tab();
	onTestFinished(() => runtime.dispose());
	const base = `${ORIGIN}/packs/${WORLD3_STORE}/`;
	for (const file of readdirSync(packDirectory)) files.set(base + file, readFileSync(join(packDirectory, file)));
	const read = world3Reader(runtime, base + 'manifest.json');
	const [graph, again] = await Promise.all([read(), read()]);
	expect(requests.filter((url) => url === base + 'manifest.json')).toHaveLength(1);
	expect(graph).toEqual(again);
	await expect(runtime.execute(WORLD3_STORE, 'CREATE (:Unwanted)')).rejects.toMatchObject({ kind: 'read-only' });

	const direct = readGraph();
	expect(sorted(graph)).toEqual(sorted(direct));
	const stored = compile(graph);
	const raw = compile(direct);
	expect(stored.names).toEqual(raw.names);
	const sd = await instantiate(readFileSync('src/lib/models/wasm/wdm-sd.wasm'));
	const results = sd.run(stored.program);
	expect(results).toHaveLength(401 * stored.names.length);
	expect(Buffer.from(results.buffer).equals(Buffer.from(sd.run(raw.program).buffer))).toBe(true);
}, 120_000);
