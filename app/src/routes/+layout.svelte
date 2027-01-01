<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { collectPages, pageAt, type PageMeta } from '../lib/shell/pages';
	import '../lib/styles/app.css';

	let { children } = $props();

	// Each route's own `page.meta.ts`. Do not list pages here.
	const pages = collectPages(import.meta.glob<{ meta: PageMeta }>('./**/page.meta.ts', { eager: true }));
	const current = $derived(pageAt(pages, page.route.id));
	// A page below a listed one, such as /experiments/[id], names itself through the `title` and `description` its `load` returns.
	const title = $derived(page.data.title ?? current?.title);
	const description = $derived(page.data.description ?? current?.description);
	// Routes found at build time are real, but not literals the type checker knows.
	const href = (route: string) => resolve(route as '/');
</script>

<svelte:head>
	<title>{title ? `${title} · ` : ''}World data models</title>
	{#if description}<meta name="description" content={description} />{/if}
</svelte:head>

<nav aria-label="Pages">
	{#each pages as { route, title, description } (route)}
		<a href={href(route)} title={description} aria-current={current?.route !== route ? undefined : page.route.id === route ? 'page' : 'true'}>{title}</a>
	{/each}
</nav>

{@render children()}

<style>
	nav {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		padding: var(--space-2) var(--space-4);
		border-bottom: 1px solid var(--border);
	}
	a[aria-current] {
		font-weight: 600;
	}
	a[aria-current='page'] {
		text-decoration: none;
		color: inherit;
	}
</style>
