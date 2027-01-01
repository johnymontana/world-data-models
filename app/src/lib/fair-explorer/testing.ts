// The real FaIR engine under Node, for this directory's tests.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FairEngine, type ScenarioManifest } from '../models/fair/engine';
import { sha256Hex, VerifiedPack } from '../packs/verified';

/** Serves the app's static directory. Pass it to `vi.stubGlobal('fetch', …)`. */
export const staticFetch = async (url: string | URL) => new Response(readFileSync(join(process.cwd(), 'static', new URL(url).pathname)));

/** `fetch` must be stubbed. */
export async function loadEngine(): Promise<FairEngine> {
	const pack = await VerifiedPack.open<ScenarioManifest>('http://app.test/model-packs/scenarios/manifest.json');
	const module = readFileSync(join(process.cwd(), 'src/lib/models/wasm/wdm-fair.wasm'));
	return FairEngine.load(module, { crate: 'wdm-fair', version: '0.1.0', sha256: await sha256Hex(module) }, pack);
}
