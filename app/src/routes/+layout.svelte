<script lang="ts">
	import DataLicences from '../lib/packs/DataLicences.svelte';
	import { watchOpenedPacks } from '../lib/packs/verified';
	import { watchPack } from '../lib/packs/usage';
	import { page } from '$app/state';
	import { pageAt } from '../lib/shell/pages';
	import { href, pages } from './pages';
	import '../lib/styles/app.css';

	if (typeof window !== 'undefined') watchOpenedPacks(watchPack);

	let { children } = $props();

	const current = $derived(pageAt(pages, page.route.id));
	// A page below a listed one, such as /experiments/[id], names itself through the `title` and `description` its `load` returns.
	const title = $derived(page.data.title ?? current?.title);
	const description = $derived(page.data.description ?? current?.description);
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

{#key page.url.pathname}
	<DataLicences path={page.url.pathname} />
{/key}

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
