import { error } from '@sveltejs/kit';
import { experimentAt, experiments, loadComponent } from '../../../lib/experiments/catalogue';
import type { EntryGenerator, PageLoad } from './$types';

/** Every experiment gets a page of the static site. */
export const entries: EntryGenerator = () => experiments.map(({ slug }) => ({ id: slug }));

export const load: PageLoad = async ({ params }) => {
	const entry = experimentAt(params.id);
	if (!entry) error(404, 'There is no such experiment.');
	return { entry, Component: await loadComponent(params.id), title: entry.name, description: entry.summary };
};
