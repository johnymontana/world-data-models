// Which experiments there are. Each is an entry in knowledge/entries/experiments/
// and a directory here named after the entry's id without its prefix, with an
// `Experiment.svelte` in it. Nothing else lists them.

import type { Component } from 'svelte';
import type { Experiment } from '../../../../knowledge/core/index.mjs';
import type { ClaimRow } from './evidence';

/** What an experiment's component is given. */
export interface ExperimentProps {
	/** The claims the page shows, by id; null until the knowledge store has answered, or if it cannot. */
	claims: ReadonlyMap<string, ClaimRow> | null;
}

const PREFIX = 'experiment-';
const entries = import.meta.glob<Experiment>('../../../../knowledge/entries/experiments/*.json', { eager: true, import: 'default' });
const components = import.meta.glob<Component<ExperimentProps>>('./*/Experiment.svelte', { import: 'default' });

/** The last part of an experiment's address. An entry's id is its own, so the prefix tells it from its question's. */
export const slugOf = (entry: Experiment): string => entry.id.replace(PREFIX, '');

export const experiments: { slug: string; entry: Experiment }[] = Object.values(entries)
	.map((entry) => ({ slug: slugOf(entry), entry }))
	.sort((a, b) => a.entry.name.localeCompare(b.entry.name, 'en'));

export const experimentAt = (slug: string): Experiment | undefined => experiments.find((e) => e.slug === slug)?.entry;

/** Directories that hold a component. A test compares them with the entries. */
export const componentSlugs = (): string[] => Object.keys(components).map((path) => path.split('/')[1]!);

export function loadComponent(slug: string): Promise<Component<ExperimentProps>> {
	const load = components[`./${slug}/Experiment.svelte`];
	if (!load) throw new Error(`there is no component for the experiment "${slug}"`);
	return load();
}
