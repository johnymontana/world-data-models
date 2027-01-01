<!-- Every reference region, warmest first: the map's numbers as a table and as a file. -->
<script lang="ts">
	import { signed, size } from './warming';

	export interface RegionRow {
		key: string;
		name: string;
		value: number;
		sd: number;
		min: number;
		max: number;
	}

	let {
		rows,
		caption,
		of,
		selected,
		waiting,
		onselect,
		ondownload
	}: {
		/** Warmest first. */
		rows: RegionRow[];
		caption: string;
		/** What the first number is: a model's name or the mean. */
		of: string;
		selected: string | null;
		/** What the file still needs before it can be downloaded, or nothing. */
		waiting: string;
		onselect: (key: string) => void;
		ondownload: () => void;
	} = $props();
</script>

<div class="scroll box" role="region" aria-labelledby="region-table-caption" tabindex="-1">
	<table data-testid="region-table">
		<caption id="region-table-caption">{caption}</caption>
		<thead>
			<tr>
				<th scope="col" class="num">Rank</th>
				<th scope="col">Region</th>
				<th scope="col">Code</th>
				<th scope="col" class="num">{of}, °C</th>
				<th scope="col" class="num">Standard deviation</th>
				<th scope="col" class="num">Lowest model</th>
				<th scope="col" class="num">Highest model</th>
			</tr>
		</thead>
		<tbody>
			{#each rows as row, k (row.key)}
				<tr data-key={row.key} class={{ selected: row.key === selected }}>
					<td class="num">{k + 1}</td>
					<th scope="row"><button type="button" onclick={() => onselect(row.key)} aria-pressed={row.key === selected}>{row.name}</button></th>
					<td>{row.key}</td>
					<td class="num">{signed(row.value)}</td>
					<td class="num">{size(row.sd)}</td>
					<td class="num">{signed(row.min)}</td>
					<td class="num">{signed(row.max)}</td>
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
