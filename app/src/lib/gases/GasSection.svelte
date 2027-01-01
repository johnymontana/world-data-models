<!--
@component
A country's emissions by gas, in CO2 equivalents. It fetches its pack (3 MB) when
it is mounted, so mount it only once it is asked for.
-->
<script lang="ts" module>
	import { loadGases, type GasData } from './gases';

	/** Kept for the tab, so that closing and opening the section fetches once. A failed load is tried again. */
	let loading: Promise<GasData> | undefined;
	function load(url: string): Promise<GasData> {
		loading ??= loadGases(url).catch((err: unknown) => {
			loading = undefined;
			throw err;
		});
		return loading;
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { fixed, SeriesChart, seriesColour } from '../charts';
	import { LineagePanel } from '../lineage';
	import { download } from '../observations/download';
	import { describeLicence } from '../packs/licence';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import { GASES, gasFormat, otherShare, placeOf, sumOf, type Gas } from './gases';

	interface Props {
		code: string;
		/** As a heading has it, "World", and inside a sentence, "the world". */
		name: string;
		named: string;
		/** The CO2 the rest of the page shows, Mt by year, from the Global Carbon Budget. */
		budgetCo2: { year: number; co2: number }[];
	}
	let { code, name, named, budgetCo2 }: Props = $props();

	let data = $state.raw<GasData | null>(null);
	let error = $state('');
	onMount(() => {
		load(asset('model-packs/emissions-by-gas/manifest.json')).then(
			(d) => (data = d),
			(err: unknown) => (error = err instanceof Error ? err.message : String(err))
		);
	});

	const LABELS: Record<Gas, string> = { co2: 'CO₂', ch4: 'Methane (CH₄)', n2o: 'Nitrous oxide (N₂O)', fgases: 'Fluorinated gases' };
	const STARTS = [1750, 1850, 1950, 1980];
	/** The rest of the page starts in 1980. */
	let start = $state(1980);

	const rows = $derived(data?.table.rows(code) ?? []);
	const last = $derived(rows.at(-1));
	const shown = $derived(rows.filter((r) => r.year >= start));
	const present = $derived(last ? GASES.filter((g) => Number.isFinite(last.co2e[g])) : []);
	const series = $derived(present.map((g) => ({ label: LABELS[g], values: shown.map((r) => r.co2e[g]), colour: seriesColour(GASES.indexOf(g) + 1) })));
	/** As many decimals as give `size` the source's three significant digits. */
	const digitsFor = (size: number) => (size > 0 ? Math.min(8, Math.max(0, 2 - Math.floor(Math.log10(size)))) : 0);
	const mt = $derived(gasFormat(digitsFor(last?.total ?? 0)));
	const mass = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('en-GB') : String(v));
	const range = ([low, high]: [number, number]) => (low === high ? `±${low} %` : `±${low}–${high} %`);
	const percent = gasFormat(0);
	const gasPercent = gasFormat(1);
	const places = $derived(data && data.latest.has(code) ? { total: placeOf(code, data.latest, (r) => r.total)!, share: placeOf(code, data.latest, otherShare)!, of: data.latest.size } : null);

	/** The latest year that both sources have. */
	const both = $derived.by(() => {
		const other = budgetCo2.findLast((b) => rows.some((r) => r.year === b.year));
		const own = other && rows.find((r) => r.year === other.year)!.co2e.co2;
		return other && own !== undefined ? { year: other.year, here: own, budget: other.co2, difference: own - other.co2 } : null;
	});
	const co2 = $derived(fixed(digitsFor(both?.budget ?? 0)));
	const signed = (text: string) => (/^−/.test(text) || /^[0.]+$/.test(text) ? text : `+${text}`);
	const description = $derived(
		last ? `Stacked areas, ${start} to ${last.year}. In ${last.year}: ${present.map((g) => `${LABELS[g]} ${mt(last.co2e[g])}`).join(', ')}, in million tonnes of CO₂ equivalent. Every value is in the data table.` : ''
	);
</script>

{#if error}
	<p class="error" role="alert">The emissions by gas could not be loaded: {error}. Close and open this section to try again.</p>
{:else if !data}
	<p class="status" role="status">Loading emissions by gas…</p>
{:else if !last}
	<p data-testid="gases-none">PRIMAP-hist, the source of this section, has no figures for {named}.</p>
{:else}
	<p class="headline" aria-live="polite">
		In {last.year}, <strong><span data-testid="other-share">{percent(100 * otherShare(last))}</span> %</strong> of the emissions of {named} were not CO₂. All gases
		together came to <strong><span data-testid="gas-total">{mt(last.total)}</span> Mt</strong> of CO₂ equivalent, without land use.
	</p>
	{#if places}
		<p>
			Of the {places.of} countries and territories in the dataset, it is number <strong data-testid="place-share">{places.share}</strong> by the share that is not
			CO₂, and number <strong data-testid="place-total">{places.total}</strong> by the total, counted from the highest.
		</p>
	{/if}
	<p><LicenceLabel licence={data.info} source="PRIMAP-hist" /></p>

	<div class="controls">
		<label class="field">
			Chart from
			<select bind:value={start} data-testid="gas-start">
				{#each STARTS as year (year)}<option value={year}>{year}</option>{/each}
			</select>
		</label>
	</div>
	<SeriesChart title="Emissions by gas, {name}" unit="Mt CO₂ equivalent a year" mode="stacked-area" x={shown.map((r) => r.year)} {series} format={mt} {description} />

	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="scroll" role="region" aria-label="Emissions by gas in {last.year}" tabindex="0">
		<table data-testid="gas-table">
			<caption>{name}, {last.year}. CO₂ equivalents use {data.context.metric.label}.</caption>
			<thead>
				<tr>
					<th scope="col">Gas</th>
					<th scope="col" class="num">Emitted, kt of the gas</th>
					<th scope="col" class="num">Mt CO₂ equivalent</th>
					<th scope="col" class="num">Share</th>
					<th scope="col" class="num">Uncertainty, worldwide</th>
				</tr>
			</thead>
			<tbody>
				{#each GASES as g (g)}
					<tr data-gas={g}>
						<th scope="row">{LABELS[g]}</th>
						<td class="num">{g === 'fgases' ? '–' : mass(last.mass[g])}</td>
						<td class="num">{mt(last.co2e[g])}</td>
						<td class="num">{present.includes(g) ? `${gasPercent((100 * last.co2e[g]) / sumOf(last))} %` : '–'}</td>
						<td class="num">{range(data.context.uncertainty.dataset[g])}</td>
					</tr>
				{/each}
				<tr data-gas="total">
					<th scope="row">All, as published</th>
					<td class="num">–</td>
					<td class="num"><strong>{mt(last.total)}</strong></td>
					<td class="num"></td>
					<td class="num">{range(data.context.uncertainty.dataset.total)}</td>
				</tr>
			</tbody>
		</table>
	</div>
	<p class="hint">
		The source has three significant digits, so the gases may not add up to its total exactly. Fluorinated gases are HFCs, PFCs, SF₆ and NF₃; it gives the first two
		only as CO₂ equivalents.
		{#if !present.includes('fgases')}It has no fluorinated gases for {named}: that is a gap in the data, not a zero.{/if}
	</p>
	<p class="hint">
		<strong>Much of {last.year} is estimated.</strong> The authors extend CO₂ from energy with growth rates from the Statistical Review of World Energy, and take CO₂ from cement from another dataset.
		Everything else, methane and nitrous oxide included, continues the straight line of its last five years.
	</p>
	<button type="button" onclick={() => download(`emissions-by-gas-${code}.csv`, data!.table.toCsv(code, data!.context.metric.label, data!.info, describeLicence(data!.info).label))}>
		Download CSV<span class="visually-hidden">: emissions by gas, {name}, every year from {rows[0]!.year}</span>
	</button>
	<LicenceLabel licence={data.info} source="the CSV file" />

	<h3>Why the CO₂ here differs from the rest of the page</h3>
	{#if both}
		<p data-testid="co2-difference">
			For {both.year} this dataset has <span data-testid="co2-here">{co2(both.here)}</span> Mt of CO₂ for {named}, and the Global Carbon Budget, used above, has
			<span data-testid="co2-budget">{co2(both.budget)}</span> Mt: a difference of <strong><span data-testid="co2-gap">{signed(co2(both.difference))}</span> Mt</strong>
			({signed(fixed(1)((100 * both.difference) / both.budget))} %).
		</p>
	{/if}
	<p>
		Neither is adjusted to the other. PRIMAP-hist takes what each country reports first, and fills gaps from other datasets. The Global Carbon Budget takes the reports of
		industrialised (Annex I) countries; for the others it starts from United Nations energy statistics and adds cement. Outside energy, the two do not count the same
		industrial processes for every country. PRIMAP-hist also rounds to three digits.
		{#if code === 'WLD'}It leaves out flights and ships between countries, which are in the Global Carbon Budget’s world total.{/if}
	</p>

	<h3>What this leaves out, and how sure it is</h3>
	<ul>
		<li>
			<strong>Left out:</strong> land use and forestry, for every gas, so deforestation too; flights and ships between countries; the ozone-depleting gases that
			the Montreal Protocol controls, such as CFCs and HCFCs; and short-lived pollutants such as soot and ozone. Natural sources are not counted.
		</li>
		<li>
			<strong>CO₂ equivalent hides time.</strong> It weighs each gas by the heat a tonne traps over 100 years, compared with a tonne of CO₂: {data.context.metric.gwp100.CH4} for methane and
			{data.context.metric.gwp100.N2O} for nitrous oxide ({data.context.metric.label}). Over 20 years, methane counts {data.context.metric.gwp20.CH4}, so the choice of
			100 years makes its near-term effect look small. Methane also breaks down, while much of the CO₂ stays for centuries. Steady methane emissions hold their warming
			roughly level; steady CO₂ emissions keep adding to it. Two countries with the same total can warm the climate differently.
		</li>
		<li>
			<strong>Methane and nitrous oxide are much less certain than CO₂.</strong> Few sources are metered: most are worked out from numbers of animals, areas of rice,
			fertiliser and waste. The data files carry no ranges. The paper that describes the dataset gives indicative ones for world totals, put together from published
			values: {range(data.context.uncertainty.dataset.ch4)} for methane and {range(data.context.uncertainty.dataset.n2o)} for nitrous oxide, against
			{range(data.context.uncertainty.dataset.co2)} for CO₂ (<a href="https://doi.org/10.5194/essd-8-571-2016">Gütschow et al. 2016</a>, Table 10, for the first version). These are in the
			table above. A later review of other inventories puts worldwide uncertainty at ±{data.context.uncertainty.world.ch4} % for methane, ±{data.context.uncertainty.world.n2o} % for nitrous oxide and
			±{data.context.uncertainty.world.co2} % for fossil CO₂ (90 % confidence). For single countries, the review looks at EDGAR, one of the inventories that
			fill the gaps here. It gives ±{data.context.uncertainty.national.ch4.oecd} % for methane in 24 OECD countries and up to ±{data.context.uncertainty.national.ch4.other} %
			elsewhere. The review gives no confidence level for methane in individual countries. For nitrous oxide, the 95 % confidence intervals are
			±{data.context.uncertainty.national.n2o.oecd} % in those OECD countries and up to ±{data.context.uncertainty.national.n2o.other} % elsewhere
			(<a href="https://doi.org/10.5194/essd-13-5213-2021">Minx et al. 2021</a>). So small gaps between countries’ places mean little.
		</li>
	</ul>
	<p class="hint">
		Source: <a href="https://doi.org/{data.info.source.doi}">PRIMAP-hist {data.info.source.version}</a>, its series that puts country reports first, national totals without
		land use; described in <a href="https://doi.org/10.5194/essd-8-571-2016">Gütschow et al. (2016)</a>. CO₂ equivalents of methane and nitrous oxide are computed here
		from the weights in the IPCC’s AR6, Table 7.SM.7. <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/">CC BY-NC-SA 4.0</a>: not for commercial use, and what you
		make from it must carry the same licence.
	</p>
	<LineagePanel of="the emissions by gas" packs={[{ url: asset('model-packs/emissions-by-gas/manifest.json') }]} testid="lineage-gases">
		<p>Arithmetic on one data pack, without a model.</p>
	</LineagePanel>
{/if}

<style>
	.headline {
		font-size: var(--text-lg);
	}
	h3 {
		margin-top: var(--space-5);
		font-size: var(--text-md);
	}
	caption {
		padding-bottom: var(--space-2);
		text-align: left;
		color: var(--text-muted);
	}
</style>
