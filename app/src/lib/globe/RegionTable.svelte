<!-- Every reference region, largest increase first: the map's numbers as a table and as a file. -->
<script lang="ts">
	import type { Quantity } from './quantity';
	import { signed, size } from './warming';

	export interface RegionRow {
		key: string;
		name: string;
		/** NaN if the region is too dry for a percentage, as are the three after it. */
		value: number;
		sd: number;
		min: number;
		max: number;
	}

	let {
		rows,
		quantity,
		caption,
		of,
		selected,
		waiting,
		onselect,
		ondownload
	}: {
		/** Largest increase first, then the regions without a value. */
		rows: RegionRow[];
		quantity: Quantity;
		caption: string;
		/** What the first number is: a model's name or the mean. */
		of: string;
		selected: string | null;
		/** What the file still needs before it can be downloaded, or nothing. */
		waiting: string;
		onselect: (key: string) => void;
		ondownload: () => void;
	} = $props();

	const change = (value: number) => signed(value, quantity.digits);
</script>

<div class="scroll box" role="region" aria-labelledby="region-table-caption" tabindex="-1">
	<table data-testid="region-table">
		<caption id="region-table-caption">{caption}</caption>
		<thead>
			<tr>
				<th scope="col" class="num">Rank</th>
				<th scope="col">Region</th>
				<th scope="col">Code</th>
				<th scope="col" class="num">{of}, {quantity.unit}</th>
				<th scope="col" class="num">Standard deviation</th>
				<th scope="col" class="num">Lowest model</th>
				<th scope="col" class="num">Highest model</th>
			</tr>
		</thead>
		<tbody>
			{#each rows as row, k (row.key)}
				<tr data-key={row.key} class={{ selected: row.key === selected }}>
					<td class="num">{Number.isNaN(row.value) ? '–' : k + 1}</td>
					<th scope="row"><button type="button" onclick={() => onselect(row.key)} aria-pressed={row.key === selected}>{row.name}</button></th>
					<td>{row.key}</td>
					<td class="num">{Number.isNaN(row.value) ? 'too dry' : change(row.value)}</td>
					<td class="num">{size(row.sd, quantity.digits)}</td>
					<td class="num">{change(row.min)}</td>
					<td class="num">{change(row.max)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>
<p>
	<button type="button" onclick={ondownload} disabled={waiting !== ''} data-testid="csv">Download the table as CSV, with every model</button>
	{#if waiting}<span class="hint">The file needs {waiting}.</span>{/if}
</p>

<style>
	.box {
		max-height: 28rem;
		overflow-y: auto;
		border: 1px solid var(--border);
	}
	caption {
		padding: var(--space-2);
		text-align: left;
	}
	thead th {
		position: sticky;
		top: 0;
		background: var(--surface-raised);
	}
	tbody th {
		font-weight: normal;
	}
	tbody button {
		padding: 0 var(--space-2);
	}
	.selected {
		background: var(--surface-raised);
		font-weight: 600;
	}
</style>
