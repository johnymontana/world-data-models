<!--
	One entry in a list: a link with its title, and under it what a reader needs to
	weigh it. The mark of a library entry is inside the link, so that it is part of
	the link's name for someone who hears the page.
-->
<script lang="ts">
	import type { Address } from './address';
	import ExperimentLink from './ExperimentLink.svelte';
	import { LIBRARY_LABEL, cautions, evidenceText, sourceKind, summary } from './present';
	import type { Item, Link } from './queries';

	interface Props {
		item: Item;
		href: (address: Address) => string;
		/** The relationship it is listed for: gives the place in a source. */
		link?: Link;
	}
	let { item, href, link }: Props = $props();

	const local = $derived(item.origin === 'library');
	const address = $derived(local ? { id: item.id, store: item.origin } : { id: item.id });
	const details = $derived([...summary(item), ...(link?.locator ? [link.locator] : []), ...(link?.evidence ? [evidenceText(link.evidence)] : [])]);
</script>

<li data-entry={item.id} data-type={item.type} data-origin={item.origin}>
	<a href={href(address)}>{item.title}{#if local}{' '}<span class="badge local">{LIBRARY_LABEL}</span>{/if}</a>
	{#if details.length > 0}<span class="line">{details.join(' · ')}</span>{/if}
	<ExperimentLink {item} />
	{#each cautions(item) as caution (caution)}<span class="badge caution">{caution}</span>{' '}{/each}
	{#each item.sources as source (source.origin + source.id)}
		<span class="line hint">{source.title} ({source.p.year}), {sourceKind(source)}</span>
	{/each}
</li>

<style>
	li {
		margin: 0 0 var(--space-3);
	}
	.line {
		display: block;
		font-size: var(--text-sm);
	}
	.badge {
		white-space: normal;
	}
	.local,
	.caution {
		color: var(--warning);
	}
</style>
