<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { collectPages, type PageMeta } from '../lib/shell/pages';
	import '../lib/styles/app.css';

	let { children } = $props();

	// Each route's own `page.meta.ts`. Do not list pages here.
	const pages = collectPages(import.meta.glob<{ meta: PageMeta }>('./**/page.meta.ts', { eager: true }));
	const current = $derived(pages.find((p) => p.route === page.route.id));
	// Routes found at build time are real, but not literals the type checker knows.
	const href = (route: string) => resolve(route as '/');
</script>

<svelte:head>
	<title>{current ? `${current.title} · ` : ''}World data models</title>
	{#if current}<meta name="description" content={current.description} />{/if}
</svelte:head>

<nav aria-label="Pages">
	{#each pages as { route, title, description } (route)}
		<a href={href(route)} title={description} aria-current={current?.route === route ? 'page' : undefined}>{title}</a>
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
	a[aria-current='page'] {
		font-weight: 600;
		text-decoration: none;
		color: inherit;
	}
</style>
