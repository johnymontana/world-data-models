<!--
	Where the values of the chart above or below come from, in the project's four
	words. Put one beside every chart, and name what is which if a chart mixes them.
-->
<script module lang="ts">
	export const KINDS = {
		observed: 'measured, or compiled from records',
		assessed: 'judged by experts from many lines of evidence',
		emulated: 'computed here by a simple model',
		illustrative: 'made up to show a point'
	} as const;
	export type KindName = keyof typeof KINDS;
</script>

<script lang="ts">
	interface Props {
		/** Each kind with what in the chart is of that kind. */
		of: Partial<Record<KindName, string>>;
	}
	let { of }: Props = $props();
</script>

<ul data-testid="kind" aria-label="Where the values come from">
	{#each Object.entries(of) as [kind, what] (kind)}
		<li><span class="badge" title={KINDS[kind as KindName]}>{kind}</span> {what}</li>
	{/each}
</ul>

<style>
	ul {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		margin: 0 0 var(--space-4);
		padding: 0;
		list-style: none;
		color: var(--text-muted);
		font-size: var(--text-sm);
	}
</style>
