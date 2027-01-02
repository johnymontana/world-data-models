// The reads behind a trace: the run from `workspace`, its entries from
// `knowledge`, and the manifests of its packs.

import { asset } from '$app/paths';
import { modelModule } from '../models/wasm';
import { pageReader } from '../packs/usage';
import { VerifiedPack } from '../packs/verified';
import { openStore, sharedConstellation } from '../runtime/shared';
import { runRegistry } from '../session';
import { packFacts, type PackFacts } from './pack-facts';
import { NO_ENTRIES, readEntries, traceRun, type Trace } from './trace';

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function openPackFacts(url: string): Promise<PackFacts> {
	const pack = await VerifiedPack.open(url);
	return packFacts(pack.manifest, pack);
}

/** Null if the run is not recorded, or no longer. Opens the `knowledge` store. Rejects if the run cannot be read. */
export async function loadTrace(id: string): Promise<Trace | null> {
	const add = pageReader();
	const run = await runRegistry().get(id);
	if (!run) return null;

	let entries = NO_ENTRIES;
	let problem = '';
	try {
		await openStore('knowledge');
		entries = await readEntries(run, (cypher, params) => sharedConstellation().query('knowledge', cypher, params));
	} catch (err) {
		problem = message(err);
	}

	const packs = new Map<string, PackFacts | Error>();
	await Promise.all(
		run.packs.map(async ({ name }) => {
			// A pack is served as `model-packs/` unless its entry says that it is the app's own.
			const own = entries.datasets.some((d) => d.manifest === `app/static/packs/${name}/manifest.json`);
			// The name comes from the record, so the type checker cannot know the file.
			const manifest = `${own ? 'packs' : 'model-packs'}/${name}/manifest.json` as Parameters<typeof asset>[0];
			packs.set(name, await openPackFacts(asset(manifest)).catch((err: unknown) => new Error(message(err))));
		})
	);

	let build: { sha256: string } | null = null;
	try {
		build = modelModule(run.model.crate);
	} catch {
		// A crate this build no longer has.
	}
	const trace = traceRun(run, entries, packs, build, problem);
	// The panel warns about a newer manifest. Its paths cannot describe the old run.
	for (const { facts, changed } of trace.packs) if (facts && !changed) add(facts);
	return trace;
}
