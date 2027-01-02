<!-- What a pack's manifest says of some of its files: checksums, sources, licences. -->
<script lang="ts">
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import { upstreamsOf, type PackFacts } from './pack-facts';
	import SourceLine from './SourceLine.svelte';

	let { facts }: { facts: PackFacts } = $props();
	/** An array pack's hundred chunks say nothing a reader needs: the manifest pins them. */
	const files = $derived(facts.files.filter((f) => f.title || f.sources.length > 0 || f.licence));
	const upstreams = $derived(upstreamsOf(facts));
</script>

<p>{facts.description}</p>
{#if facts.licence}<p data-pack-licence>Licence of the pack: <LicenceLabel licence={facts.licence} source={facts.name} /></p>{/if}
{#if facts.attribution}<p>{facts.attribution}</p>{/if}
{#if files.length > 0}
	<ul>
		{#each files as file (file.path)}
			<li data-file={file.path}>
				{file.title || file.path}{file.version ? `, ${file.version}` : ''}
				{#if file.licence}<span data-file-licence><LicenceLabel licence={file.licence} source={file.title || file.path} /></span>{/if}
				<br />File <code>{file.path}</code>, SHA-256 <code>{file.sha256}</code>
				{#each file.sources as source (source.url || source.doi)}<br />Source: <SourceLine {source} />{/each}
				{#if file.attribution}<br />{file.attribution}{/if}
			</li>
		{/each}
	</ul>
{/if}
{#if facts.sources.length > 0}
	<p>Made from:</p>
	<ul>
		{#each facts.sources as source, i (i)}<li><SourceLine {source} /></li>{/each}
	</ul>
{/if}
{#if upstreams.length > 0}
	<p>The publishers of these files made them from:</p>
	<ul data-testid="upstreams">
		{#each upstreams as source, i (i)}<li><SourceLine {source} /></li>{/each}
	</ul>
{/if}

<style>
	p {
		margin: var(--space-1) 0;
	}
	ul {
		margin: var(--space-1) 0;
		padding-left: var(--space-5);
	}
	li {
		margin-bottom: var(--space-2);
	}
</style>
