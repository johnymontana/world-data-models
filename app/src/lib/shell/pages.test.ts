import { expect, test } from 'vitest';
import { collectPages } from './pages';

const meta = (title: string, order: number) => ({ meta: { title, order, description: '' } });

test('pages are ordered, and routes come from their directories', () => {
	const pages = collectPages({
		'./page.meta.ts': meta('Stores', 90),
		'./globe/page.meta.ts': meta('Globe', 20),
		'./a/b/page.meta.ts': meta('Alpha', 20)
	});
	expect(pages.map((p) => [p.title, p.route])).toEqual([['Alpha', '/a/b'], ['Globe', '/globe'], ['Stores', '/']]);
});
