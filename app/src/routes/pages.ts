import { resolve } from '$app/paths';
import { collectPages, type PageMeta } from '../lib/shell/pages';

// Start and the navigation share the same catalogue. No page components are loaded here.
export const pages = collectPages(import.meta.glob<{ meta: PageMeta }>('./**/page.meta.ts', { eager: true }));
// Routes discovered at build time are real, but not literals the type checker knows.
export const href = (route: string) => resolve(route as '/');
