<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	let { children } = $props();

	const links = [
		{ route: '/', label: 'Stores' },
		{ route: '/globe', label: 'Globe' }
	] as const;
</script>

<nav aria-label="Pages">
	{#each links as link (link.route)}
		<a href={resolve(link.route)} aria-current={page.route.id === link.route ? 'page' : undefined}>{link.label}</a>
	{/each}
</nav>

{@render children()}

<style>
	:global(html) {
		color-scheme: light dark;
		font-family: system-ui, sans-serif;
		line-height: 1.5;
	}
	:global(body) {
		margin: 0;
	}
	nav {
		display: flex;
		gap: 1rem;
		padding: 0.5rem 1rem;
		border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent);
	}
	a[aria-current='page'] {
		font-weight: 600;
		text-decoration: none;
		color: inherit;
	}
</style>
