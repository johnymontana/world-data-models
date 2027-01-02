<!-- The same disclosure after the contents of every page that uses pack data. -->
<script lang="ts">
	import PackTrail from '../lineage/PackTrail.svelte';
	import { pages } from './usage';

	let { path }: { path: string } = $props();
	const packs = $derived($pages.get(path));
	let open = $state(false);
</script>

{#if packs?.size}
	<details bind:open data-testid="data-licences">
		<summary>Data and licences</summary>
		{#if open}
			<p>Data opened on this page in this tab. Check the terms for each source before reusing the data.</p>
			{#each packs as [key, pack] (key)}
				<section data-pack={pack.name}>
					<h2 data-pack-title>{pack.title}</h2>
					<p>
						<a href={pack.url}>Manifest</a>
						{#if pack.version} · {pack.version}{/if}
					</p>
					<PackTrail facts={pack} />
					{#if pack.files.length}
						<details>
							<summary>Files read ({pack.files.length})</summary>
							<ul>
								{#each pack.files as file (file.path)}
									<li><code>{file.path}</code></li>
								{/each}
							</ul>
						</details>
					{/if}
				</section>
			{/each}
		{/if}
	</details>
{/if}

<style>
	details {
		margin: var(--space-4);
		max-width: 75ch;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
</style>
