import { expect, test } from 'vitest';
import { collectPages, pageAt } from './pages';

const meta = (title: string, order: number) => ({ meta: { title, order, description: '' } });

test('pages are ordered, and routes come from their directories', () => {
	const pages = collectPages({
		'./page.meta.ts': meta('Start', 0),
		'./stores/page.meta.ts': meta('Stores', 90),
		'./globe/page.meta.ts': meta('Globe', 20),
		'./a/b/page.meta.ts': meta('Alpha', 20)
	});
	expect(pages.map((p) => [p.title, p.route])).toEqual([['Start', '/'], ['Alpha', '/a/b'], ['Globe', '/globe'], ['Stores', '/stores']]);
});

test('a route below a listed page belongs to it, and the start page owns only itself', () => {
	const pages = collectPages({ './page.meta.ts': meta('Start', 0), './globe/page.meta.ts': meta('Globe', 20), './globe/a/page.meta.ts': meta('A', 21) });
	const at = (route: string | null) => pageAt(pages, route)?.title;
	expect([at('/'), at('/globe'), at('/globe/[id]'), at('/globe/a/[id]'), at('/globes'), at(null)]).toEqual(['Start', 'Globe', 'Globe', 'A', undefined, undefined]);
});

test('the pages in the navigation each have their own order', () => {
	const modules = import.meta.glob<{ meta: import('./pages').PageMeta }>('../../routes/**/page.meta.ts', { eager: true });
	const pages = Object.values(modules).map(({ meta }) => meta);
	expect(pages.length).toBeGreaterThan(0);
	expect(new Set(pages.map((p) => p.order)).size).toBe(pages.length);
});
