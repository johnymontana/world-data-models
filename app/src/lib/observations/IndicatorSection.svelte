<!--
@component
One indicator: the headline number with its spread, a chart of every dataset,
a table saying how each was put on the common baseline, and where it came from.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { SeriesChart, fixed, seriesColour } from '../charts';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import type { Indicator } from './indicators';
	import type { Dataset } from './pack';
	import { changeSince, lastComplete, latestYear, onSharedYears, running, span, spread, toCsv, valueIn, type Aligned } from './series';
	import { download } from './download';

	interface Props {
		indicator: Indicator;
		datasets: Aligned[];
		headline: Aligned[];
		unaligned: Dataset[];
		/** Shown between the headline and the chart. */
		children?: Snippet;
	}
	let { indicator, datasets, headline, unaligned, children }: Props = $props();

	const show = $derived(fixed(indicator.digits));
	const signed = (value: number) => (value > 0 ? '+' : '') + show(value);
	const unit = $derived(datasets[0]?.info.unit);

	const year = $derived(latestYear(headline));
	const latest = $derived(year === null ? null : spread(headline, (d) => valueIn(d, year)));
	const direct = $derived(latest?.datasets.filter((d) => d.method === 'direct') ?? []);
	const change = $derived(year === null ? null : spread(headline, (d) => changeSince(d, indicator.reference, year)));
	const missing = $derived(indicator.headline?.filter((id) => ![...headline, ...unaligned].some((d) => d.info.id === id)));
	/** Drawn for comparison, but not in the headline mean and range. */
	const beside = $derived(headline.length > 1 ? datasets.filter((d) => !headline.includes(d)) : []);
	const names = (list: readonly Dataset[]) => list.map((d) => d.info.title).join(', ');

	const chart = $derived(onSharedYears(datasets));
	const through = $derived(chart.years.at(-1));
	// Colour 1 is the model's, in the comparison further down the page.
	const series = $derived(datasets.map((d, i) => ({ label: d.info.title, values: chart.values[i]!, colour: seriesColour(i + 2) })));
	// The chart and its table start in indicator.start, which for the gases is later than the file does.
	const firstDrawn = (d: Aligned) => d.rows.find((r) => r.complete && r.year >= indicator.start)!.year;
	const description = $derived(
		`${datasets.length === 1 ? 'One dataset' : `${datasets.length} datasets`}. ` +
			datasets.map((d) => `${d.info.title}: ${firstDrawn(d)} to ${lastComplete(d).year}, ending at ${show(lastComplete(d).value)}`).join('; ') +
			`. Unit: ${indicator.axis}. Every value drawn is in the data table.`
	);
	const overlapped = $derived(datasets.filter((d) => d.method === 'overlap'));
	const anchor = $derived(datasets.find((d) => d.info.id === indicator.alignment?.anchor));
	const unfinished = $derived(datasets.some((d) => running(d)));
	const stale = $derived(datasets.filter((d) => d.info.check.state === 'stale'));
</script>

<section id={indicator.id} aria-labelledby="{indicator.id}-title" data-testid="indicator-{indicator.id}">
	<h2 id="{indicator.id}-title">{indicator.title}</h2>
	{#if latest}
		<p class="headline" data-testid="headline" data-year={year}>
			<strong><span data-testid="latest">{show(latest.mean)}</span> {unit}</strong>
			in {year}{indicator.baseline ? `, relative to ${indicator.alignment ? `the ${indicator.baseline}` : indicator.baseline}` : ''}{#if latest.datasets.length > 1}: the mean of
				{latest.datasets.length} datasets that range from <span data-testid="low">{show(latest.low)}</span> to <span data-testid="high">{show(latest.high)}</span>{/if}.
		</p>
		{#if indicator.id === 'temperature' && indicator.alignment}
			<p data-testid="early-baseline">
				{#if direct.length}
					Of the records in this mean, {direct.length} {direct.length === 1 ? 'covers' : 'cover'} all of
					{span(indicator.alignment.baseline)}. {names(direct)} {direct.length === 1 ? 'uses its' : 'use their'} own early mean.
				{:else}
					None of the records in this mean covers all of {span(indicator.alignment.baseline)}.
				{/if}
			</p>
		{/if}
		<p>
			{#if change}
				Change since the {span(indicator.reference)} mean: <strong><span data-testid="change">{signed(change.mean)}</span> {unit}</strong>{#if change.datasets.length > 1}{' '}(<span data-testid="change-low">{signed(change.low)}</span> to <span data-testid="change-high">{signed(change.high)}</span>){/if}, from {names(change.datasets)}.
			{/if}
			{#if beside.length > 0}Not in the mean and range: {names(beside)}.{/if}
			{indicator.about}
		</p>
	{:else}
		<p data-testid="missing-headline">
			No headline is available.
			{#if missing?.length}The pack is missing {missing.join(', ')}.{/if}
		</p>
	{/if}
	{#if unaligned.length}
		<p data-testid="unaligned">
			{#if indicator.alignment?.anchor && !anchor}The baseline anchor {indicator.alignment.anchor} is unavailable.{/if}
			The chart and means omit {names(unaligned)} because the data cannot be put on the common baseline ({indicator.baseline}).
		</p>
	{/if}
	{@render children?.()}

	{#if indicator.id === 'temperature'}
		<ul class="terms" data-testid="temperature-terms">
			{#each [...datasets, ...unaligned] as { info } (info.id)}
				{#if info.licence.spdx === 'CC-BY-NC-4.0' || info.licence.spdx === 'LicenseRef-US-Government-no-statement'}
					<li><a href={info.homepage}>{info.title}</a> <LicenceLabel licence={info} source={info.title} /></li>
				{/if}
			{/each}
		</ul>
	{/if}
	{#if through !== undefined}
		<SeriesChart
			title={indicator.title}
			unit={indicator.axis}
			x={chart.years}
			{series}
			domain={[indicator.start, through]}
			format={show}
			zero={indicator.zero}
			{description}
		/>

		<p class="hint">{indicator.leavesOut}</p>
		{#each stale as d (d.info.id)}
			<p class="hint"><span class="badge">Not refreshed</span> {d.info.title} was not updated on {d.info.check.date}: the publisher’s file could not be read, or failed a check, such as being out of date. This is the file of {d.info.retrieved}.</p>
		{/each}

		<details>
			<summary>Datasets and baselines</summary>
			{#if indicator.alignment}
				<p data-testid="method">
					Each publisher uses its own baseline. A dataset with every year of {span(indicator.alignment.baseline)} has its own mean over those years
					subtracted.
					{#if overlapped.length > 0}
						{names(overlapped)} {overlapped.length === 1 ? 'does' : 'do'} not cover {span(indicator.alignment.baseline)}:
						{overlapped.length === 1 ? 'it is' : 'each is'} shifted so that its mean over {span(indicator.alignment.overlap)} equals {anchor ? `that of ${anchor.info.title}` : 'the average of the other datasets there'}. The level of {overlapped.length === 1 ? 'that line' : 'those lines'} therefore is not that publisher’s own estimate. The changes within {overlapped.length === 1 ? 'it' : 'each'} do not.
					{/if}
				</p>
			{:else}
				<p>The values are shown as published.</p>
			{/if}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="scroll" role="region" aria-label="{indicator.title}: datasets" tabindex="0">
				<table data-testid="datasets">
					<thead>
						<tr>
							<th scope="col">Dataset</th>
							<th scope="col">Years</th>
							<th scope="col" class="num">Newest full year</th>
							{#if unfinished}<th scope="col" class="num">Unfinished year</th>{/if}
							<th scope="col">Published relative to</th>
							{#if indicator.alignment}<th scope="col" class="num">Added to it</th>{/if}
						</tr>
					</thead>
					<tbody>
						{#each datasets as d (d.info.id)}
							{const last = $derived(lastComplete(d))}
							{const now = $derived(running(d))}
							<tr data-dataset={d.info.id}>
								<th scope="row">
									{d.info.title}
									<LicenceLabel licence={d.info} source={d.info.title} />
								</th>
								<td>{d.rows[0]!.year}–{last.year}</td>
								<td class="num">{show(last.value)}</td>
								{#if unfinished}
									<td class="num">{now ? `${show(now.value)} (${now.year}, ${now.months === null ? 'preliminary' : `${now.months} months`})` : '–'}</td>
								{/if}
								<td>{d.info.baseline}</td>
								{#if indicator.alignment}<td class="num">{fixed(indicator.digits + 1)(d.offset)}{d.method === 'overlap' ? ' (by overlap)' : ''}</td>{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if unfinished}<p class="hint">An unfinished year is in no mean, range or chart on this page.</p>{/if}
		</details>

		<details>
			<summary>About this data</summary>
			{#each datasets as { info } (info.id)}
				<h3>{info.title}</h3>
				<dl data-about={info.id}>
					<dt>Publisher</dt>
					<dd><a href={info.homepage}>{info.publisher}</a></dd>
					<dt>Version</dt>
					<dd>{info.version}; retrieved {info.retrieved}</dd>
					<dt>Licence</dt>
					<dd><LicenceLabel licence={info} source={info.title} /> <a href={info.licence.url}>{info.licence.name}</a>. {info.licence.found} (<a href={info.licence.foundAt}>terms</a>, read {info.licence.checked})</dd>
					<dt>Citation</dt>
					<dd>{info.citation}</dd>
					<dt>Published range</dt>
					<dd>{info.uncertainty}</dd>
					<dt>Changes made</dt>
					<dd>{info.transformation}</dd>
					{#if info.note}
						<dt>Note</dt>
						<dd>{info.note}</dd>
					{/if}
					<dt>Source file</dt>
					<dd>{#each info.source as { url } (url)}<a href={url}>{url}</a> {/each}</dd>
				</dl>
			{/each}
		</details>

		<button type="button" onclick={() => download(`${indicator.id}.csv`, toCsv(datasets, indicator.baseline))}>
			Download CSV<span class="visually-hidden">: {indicator.title}</span>
		</button>
	{/if}
</section>

<style>
	section {
		margin-top: var(--space-6);
		padding-top: var(--space-2);
		border-top: 1px solid var(--border);
	}
	h2 {
		margin-top: var(--space-4);
	}
	.terms {
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}
	.terms li + li {
		margin-top: var(--space-1);
	}
	.headline {
		margin-bottom: 0;
		font-size: var(--text-lg);
	}
	h3 {
		margin: var(--space-4) 0 var(--space-1);
		font-size: var(--text-md);
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
	details {
		margin: var(--space-2) 0;
	}
	dl {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: var(--space-1) var(--space-4);
		margin: 0;
		font-size: var(--text-sm);
	}
	dt {
		color: var(--text-muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
</style>
