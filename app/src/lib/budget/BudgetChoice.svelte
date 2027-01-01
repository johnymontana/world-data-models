<!-- The limit and the likelihood, shared by the budget and Kaya pages. -->
<script lang="ts">
	import { choice } from './choice.svelte';
	import { LIMITS } from './packs';

	let { likelihoods }: { likelihoods: number[] } = $props();
</script>

<label class="field">
	Warming limit
	<select bind:value={choice.limit} data-testid="limit">
		{#each LIMITS as limit (limit)}<option value={limit}>{limit} °C</option>{/each}
	</select>
</label>
<label class="field">
	Likelihood of staying below it
	<select bind:value={choice.likelihood} data-testid="likelihood">
		{#each likelihoods as likelihood (likelihood)}<option value={likelihood}>{likelihood} %</option>{/each}
	</select>
</label>
