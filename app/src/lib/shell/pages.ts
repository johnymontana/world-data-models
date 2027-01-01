// Pages find their own way into the navigation. A route directory exports a
// `meta` object from `page.meta.ts`, beside its `+page.svelte`; the layout
// collects them, so adding a page touches no shared file.

export interface PageMeta {
	/** The navigation label and the start of the document title. */
	title: string;
	/** Position in the navigation, low first; ties go by title. Leave gaps: 10, 20, 30. */
	order: number;
	/** One sentence: the link's tooltip and the page's meta description. */
	description: string;
}

export interface Page extends PageMeta {
	/** Route id, such as `/globe`. */
	route: string;
}

/** Turn `import.meta.glob('./**\/page.meta.ts')` of the routes directory into the navigation. */
export function collectPages(modules: Record<string, { meta: PageMeta }>): Page[] {
	return Object.entries(modules)
		.map(([path, { meta }]) => ({ ...meta, route: routeOf(path) }))
		.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'en'));
}

/** `./globe/page.meta.ts` is `/globe`. Route groups, `(name)`, are not part of a URL but are part of the id. */
const routeOf = (path: string): string => path.replace(/^\.\//, '/').replace(/\/?page\.meta\.ts$/, '') || '/';

/** The listed page a route belongs to: itself, or the nearest one above it (`/experiments` for `/experiments/[id]`). */
export const pageAt = (pages: readonly Page[], route: string | null): Page | undefined =>
	pages.filter((p) => p.route === route || (p.route !== '/' && route?.startsWith(`${p.route}/`))).sort((a, b) => b.route.length - a.route.length)[0];
