// What has been opened on each page of this tab, including data read earlier
// and still in a worker. Never persist the list or send it outside the tab.

import { writable } from 'svelte/store';
import { narrow, packFacts, type PackFacts } from '../lineage/pack-facts';
import type { FairRun } from '../models/fair/types';
import type { VerifiedPack } from './verified';

export interface OpenedPack {
	manifest: unknown;
	url: string;
	sha256: string;
}

type Page = Map<string, PackFacts>;
export const pages = writable(new Map<string, Page>());

/** Capture the requester before starting a read. The tab may navigate while it waits. */
export function pageReader(path = globalThis.location?.pathname) {
	return (facts: PackFacts) => {
		if (!path || !facts.name) return;
		pages.update((all) => {
			// A mounted disclosure derives this Map by identity.
			const packs = new Map(all.get(path));
			const key = facts.name + ':' + facts.sha256;
			const previous = packs.get(key);
			if (previous) {
				const files = new Map(previous.files.map((file) => [file.path, file]));
				for (const file of facts.files) files.set(file.path, file);
				packs.set(key, { ...facts, files: [...files.values()] });
			} else packs.set(key, facts);
			all.set(path, packs);
			return all;
		});
	};
}

/** A manifest may also be opened just to look up a source, without reading its files. */
export function watchPack() {
	const add = pageReader();
	return (pack: VerifiedPack) => {
		const facts = packFacts(pack.manifest, pack);
		add(narrow(facts, { files: [] }));
		return (path: string) => add(narrow(facts, { files: [path] }));
	};
}

// The FaIR worker sends the exact manifest once. Never substitute the latest
// version of a pack for the one whose checksums matched this run.
const scenarios = new Map<string, PackFacts>();
export function rememberScenarios(opened: OpenedPack) {
	scenarios.set(opened.sha256, packFacts(opened.manifest, opened));
}

export function scenarioFiles(sha256: string, scenario?: string): PackFacts | undefined {
	const facts = scenarios.get(sha256);
	if (!facts) return;
	return { ...facts, files: facts.files.filter((file) => !file.scenario || file.scenario === scenario) };
}

export function usedBy(run: Pick<FairRun, 'inputs' | 'packs'>): PackFacts | undefined {
	const pack = run.packs.find((p) => p.name === 'scenarios');
	return pack && scenarioFiles(pack.sha256, run.inputs.scenario);
}

export async function scenarioFacts(run: FairRun): Promise<PackFacts> {
	const facts = usedBy(run);
	if (!facts) throw new Error('The scenario manifest for this run is unavailable.');
	return facts;
}
