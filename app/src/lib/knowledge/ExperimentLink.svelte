<!-- For an experiment: the page of the app where it can be tried. Nothing for any other entry. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { experimentSlug } from './present';
	import type { Item } from './queries';

	let { item }: { item: Item } = $props();
	const slug = $derived(experimentSlug(item));
</script>

{#if slug}<span><a href={resolve('/experiments/[id]', { id: slug })} aria-label="Try it: {item.title}">Try it</a></span>{/if}

<style>
	span {
		display: block;
		font-size: var(--text-sm);
	}
</style>
