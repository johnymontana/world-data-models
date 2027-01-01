<!-- The frame of every experiment: what it asks, the experiment itself, what it leaves out, and the evidence. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { loadEvidence, type Evidence } from '../../../lib/experiments/evidence';
	import EvidenceSection from '../../../lib/experiments/EvidenceSection.svelte';

	let { data } = $props();
	const { entry, Component } = $derived(data);

	let evidence = $state.raw<Evidence | null>(null);
	let failed = $state('');
	$effect(() => {
		let gone = false;
		evidence = null;
		failed = '';
		loadEvidence(entry.id).then(
			(found) => gone || (evidence = found),
			(err: unknown) => gone || (failed = err instanceof Error ? err.message : String(err))
		);
		return () => (gone = true);
	});
</script>

<main data-experiment={entry.id}>
	<p class="hint up"><a href={resolve('/experiments')}>All experiments</a></p>
	<h1>{entry.name}</h1>
	<p>{entry.summary}</p>
	<p class="hint">This is a teaching comparison with simple models and not an assessment. Each chart says whether it shows observed, assessed, emulated or illustrative values.</p>

	{#key entry.id}
		<Component claims={evidence?.claims ?? null} />
	{/key}

	<section>
		<h2>What the model leaves out</h2>
		<ul data-testid="leaves-out">
			{#each entry.leaves_out as item (item)}<li>{item}</li>{/each}
		</ul>
	</section>

	<EvidenceSection {evidence} {failed} experiment={entry.id} />
</main>

<style>
	.up {
		margin: 0;
	}
</style>
