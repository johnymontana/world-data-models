<!-- One source in a line: its name, its version, its DOI or address, and its licence. -->
<script lang="ts">
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import type { SourceFact } from './pack-facts';

	let { source }: { source: SourceFact } = $props();
	const host = (url: string) => (URL.canParse(url) ? new URL(url).host : url);
</script>

{source.name}{source.version && (source.name ? ', ' : 'version ')}{source.version}{source.name || source.version ? ': ' : ''}
{#if source.doi}<a href="https://doi.org/{source.doi}">doi:{source.doi}</a>{:else if source.url}<a href={source.url}>{source.name ? host(source.url) : source.url}</a>{/if}
{#if source.licence}<LicenceLabel licence={source.licence} source={source.name || source.doi || source.url} />{/if}
{#if source.attribution}<span class="hint"> {source.attribution}</span>{/if}
