<!--
	What every chart has around its drawing: a caption, a legend, a text
	description for people who cannot see it, and the numbers as a table.
	PlumeChart and SeriesChart bring it along; use it directly for a chart of another kind.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { LegendItem, TableData } from './data';

	interface Props {
		title: string;
		description: string;
		legend: LegendItem[];
		/** One raw model or pack value, located by its headers independently of the table conversion. */
		sample: () => { row: string | number; column: string; value: number } | undefined;
		/** Built only when the table is opened. */
		table: () => TableData;
		children: Snippet;
	}
	let { title, description, legend, sample, table, children }: Props = $props();

	let open = $state(false);
	const data = $derived(open ? table() : null);
</script>

<figure>
	<figcaption>{title}</figcaption>
	<ul class="legend" aria-label="Legend">
		{#each legend as item (item.label)}
			<li>
				<span class={['key', item.mark]} style:--colour={item.colour} style:--opacity={item.opacity ?? 1} aria-hidden="true"></span>
				{item.label}
			</li>
		{/each}
	</ul>
	{@render children()}
	<p class="visually-hidden">{description}</p>
	<details bind:open data-source-cell={open ? JSON.stringify(sample() ?? null) : undefined}>
		<summary>Data table</summary>
		{#if data}
			<!-- Focusable, so the keyboard can scroll it. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="scroll table" role="region" aria-label="{title}: data" tabindex="0">
				<table>
					<thead>
						<tr>
							{#each data.columns as column, i (i)}<th scope="col" class={{ num: i > 0 }}>{column}</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each data.rows as [heading, ...cells], i (i)}
							<tr>
								<th scope="row">{heading}</th>
								{#each cells as value, j (j)}<td class="num">{value}</td>{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</details>
</figure>

<style>
	figure {
		margin: var(--space-4) 0;
	}
	figcaption {
		font-weight: 600;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		margin: var(--space-1) 0 var(--space-2);
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}
	.key {
		display: inline-block;
		width: 1.25rem;
		height: 0.75rem;
		margin-right: var(--space-1);
		vertical-align: -0.05rem;
	}
	.key.area {
		background: var(--colour);
		opacity: var(--opacity);
	}
	.key.outline {
		box-sizing: border-box;
		border: 2px solid var(--colour);
	}
	.key.line,
	.key.dashed {
		height: 0;
		vertical-align: middle;
		border-top: 2px solid var(--colour);
	}
	.key.dashed {
		border-top-style: dashed;
	}
	summary {
		width: fit-content;
		cursor: pointer;
		font-size: var(--text-sm);
	}
	.table {
		max-height: 20rem;
		margin-top: var(--space-2);
		overflow: auto;
	}
</style>
