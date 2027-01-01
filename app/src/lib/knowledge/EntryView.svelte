<!-- One entry: its fields, where it comes from, and its links in both directions. -->
<script lang="ts">
	import { doiUrl } from '../../../../knowledge/core/index.mjs';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import type { Address } from './address';
	import EntryLink from './EntryLink.svelte';
	import ExperimentLink from './ExperimentLink.svelte';
	import Facts from './Facts.svelte';
	import { LIBRARY_LABEL, TYPE_NAMES, cautions, facts, groups, provenance } from './present';
	import type { EntryDetail } from './queries';

	interface Props {
		entry: EntryDetail;
		href: (address: Address) => string;
	}
	let { entry, href }: Props = $props();

	const item = $derived(entry.item);
	const local = $derived(item.origin === 'library');
	const imported = $derived(provenance(item));
</script>

<article data-testid="entry" data-entry={item.id} data-type={item.type} data-origin={item.origin}>
	<p class="hint kind">{TYPE_NAMES[item.type].one}</p>
	<h2 tabindex="-1" data-focus>{item.title}{#if local}{' '}<span class="badge local">{LIBRARY_LABEL}</span>{/if}</h2>
	{#each cautions(item) as caution (caution)}<p class="caution">{caution}.</p>{/each}
	<ExperimentLink {item} />
	<Facts facts={facts(item)} />
	{#if item.type === 'Source'}
		<p><LicenceLabel licence={String(item.p.licence)} source={item.title} /></p>
	{/if}

	{#each groups(entry) as { heading, links } (heading)}
		<section>
			<h3>{heading}</h3>
			<ul data-group={heading}>
				{#each links as link (link.rel + link.direction + link.item?.origin + link.id)}
					{#if link.item}
						<EntryLink item={link.item} {href} {link} />
						{#if link.rel === 'SUPPORTED_BY' && link.direction === 'out' && link.item.p.doi}
							{const doi = $derived(String(link.item.p.doi))}
							<li class="doi">DOI <a href={doiUrl(doi)} data-doi>{doi}</a></li>
						{/if}
					{:else}
						<li data-missing={link.id}><code>{link.id}</code>: missing. The shared graph on this site has no entry with this id.</li>
					{/if}
				{/each}
			</ul>
		</section>
	{/each}

	{#if imported.length > 0}
		<section data-testid="provenance">
			<h3>How it was imported</h3>
			<Facts facts={imported} />
		</section>
	{/if}
	<p class="hint">Id: <code>{item.id}</code></p>
</article>

<style>
	.kind {
		margin: var(--space-5) 0 0;
	}
	h2 {
		margin-top: 0;
	}
	h3 {
		margin: var(--space-5) 0 var(--space-2);
		font-size: var(--text-md);
	}
	ul {
		margin: 0;
		padding-left: var(--space-4);
	}
	.badge {
		white-space: normal;
	}
	.local,
	.caution {
		color: var(--warning);
	}
	.doi {
		list-style: none;
		margin: 0 0 var(--space-3);
		font-size: var(--text-sm);
	}
</style>
