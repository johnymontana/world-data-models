<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { fixed, REFERENCE, SeriesChart } from '../../charts';
	import Slider from '../../energy-balance/Slider.svelte';
	import { LineagePanel } from '../../lineage';
	import { parseObservations, type ObservationsManifest } from '../../observations/pack';
	import { VerifiedPack } from '../../packs/verified';
	import type { ExperimentProps } from '../catalogue';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { fitTrends } from './trend';

	let { claims }: ExperimentProps = $props();
	const study = $derived(claims?.get('foster-rahmstorf-2026-warming-accelerated'));
	const url = asset('model-packs/observations/manifest.json');
	const datasets = ['temperature-igcc', 'temperature-hadcrut5'];
	const rate = fixed(4);
	const first = 1970;
	let breakpoint = $state(2000);
	let dataset = $state(datasets[0]!);
	let loaded = $state.raw<Awaited<ReturnType<typeof load>> | null>(null);
	let failed = $state('');

	async function load() {
		const pack = await VerifiedPack.open<ObservationsManifest>(url);
		const records = await Promise.all(datasets.map(async (id) => {
			const info = pack.manifest.files.find((file) => file.id === id);
			if (!info) throw new Error(`Missing dataset ${id}`);
			const rows = parseObservations(await pack.text(info.path)).filter((r) => r.complete && r.year >= first);
			const last = rows.at(-1)?.year;
			if (!last || last < 2010 || rows[0]?.year !== first) throw new Error(`Incomplete record for ${info.title}`);
			// Refuse gaps before controls become available.
			fitTrends(rows, 2000);
			return { info, rows, last };
		}));
		return { pack, records, max: Math.min(...records.map((r) => r.last)) - 10 };
	}

	const record = $derived(loaded?.records.find((r) => r.info.id === dataset));
	const fit = $derived(record && fitTrends(record.rows, breakpoint));
	const rates = $derived(fit ? [
		{ name: 'One line', estimate: fit.single.slope },
		{ name: `Up to ${breakpoint}`, estimate: fit.before },
		{ name: `From ${breakpoint}`, estimate: fit.after },
		{ name: 'Change in slope', estimate: fit.change }
	] : []);

	onMount(() => {
		const hide = expose('trends', { shown: () => fit });
		load().then((result) => (loaded = result), (error) => (failed = String(error)));
		return hide;
	});
</script>

<section>
	<h2>Try it</h2>
	<p>
		Has the world warmed faster in recent years? Start with one straight line through the annual temperatures.
		Choose a year when the rate might have changed. The second fit lets the line bend in that year, without a jump in temperature.
	</p>
	{#if failed}
		<p class="error" role="alert">Could not fit the temperatures. {failed}</p>
	{:else if loaded && record && fit}
		<div class="controls">
			<label>Temperature record
				<select bind:value={dataset} data-testid="dataset">
					{#each loaded.records as { info } (info.id)}
						<option value={info.id}>{info.title}</option>
					{/each}
				</select>
			</label>
			<div class="wide">
				<Slider label="Year the slope can change" bind:value={breakpoint} min={first + 10} max={loaded.max} step={1} show={String} testid="break" />
			</div>
		</div>
		<p role="status" data-testid="verdict">
			The change in warming rate is <strong>{rate(fit.change.value)} °C per decade</strong>.
			{#if fit.change.low <= 0 && fit.change.high >= 0}
				The 95% interval includes zero. At this break the change is hard to distinguish from year-to-year noise.
			{:else}
				The 95% interval excludes zero. The {fit.change.low > 0 ? 'increase' : 'decrease'} stands out at this break if you chose the year in advance.
			{/if}
		</p>
		<p class="hint">
			Try moving the break. Searching for the year with the biggest change also picks up chance fluctuations.
			The interval covers just one preselected year. It cannot account for that search.
		</p>
		<SeriesChart
			title="Global temperature and the two fits, {first}–{record.last}"
			unit="°C relative to the {record.info.baseline}"
			x={record.rows.map((r) => r.year)}
			series={[
				{ label: record.info.title, values: record.rows.map((r) => r.value), colour: REFERENCE },
				{ label: 'One slope', values: fit.single.fitted },
				{ label: `Break in ${breakpoint}`, values: fit.split.fitted }
			]}
			format={rate}
			description="The single trend is {rate(fit.single.slope.value)} °C per decade. The second line changes from {rate(fit.before.value)} to {rate(fit.after.value)} °C per decade in {breakpoint}. The table lists both fits and the annual observations."
		/>
		<Kind of={{ observed: 'annual temperatures', emulated: 'the two fitted lines and the rates below' }} />
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="scroll" role="region" aria-label="Warming rates and uncertainty" tabindex="0">
			<table data-testid="rates">
				<caption>Warming rates and their difference in °C per decade</caption>
				<thead><tr>
					<th scope="col">Trend</th><th scope="col">Slope or change</th><th scope="col">Standard error</th>
					<th scope="col">95% lower limit</th><th scope="col">95% upper limit</th>
				</tr></thead>
				<tbody>
					{#each rates as { name, estimate } (name)}
						<tr><th scope="row">{name}</th>
							{#each [estimate.value, estimate.se, estimate.low, estimate.high] as value}
								<td class="num">{rate(value)}</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<p>
			We fit all complete years from {first} through {record.last} by ordinary least squares.
			The two records use different temperature baselines. A constant offset changes the height of a line but leaves its slope unchanged.
			HadCRUT5 contributes to IGCC, so these records overlap.
		</p>
		<p>
			A warm year can follow a warm year. The standard errors use the
			<a href="https://doi.org/10.2307/1913610">Newey–West method</a> with one lag, Bartlett weights and a small-sample correction.
			The approximate 95% intervals use the normal distribution. Longer-lived fluctuations could make them too narrow.
			We checked these calculations against <a href="https://pypi.org/project/statsmodels/0.14.6/">statsmodels 0.14.6</a>.
		</p>
		<LineagePanel of="the trends" packs={[{ url, opened: loaded.pack, files: [record.info.path] }]} />
		<h3>What if we remove natural fluctuations?</h3>
		<p>
			We use the published record without removing the effects of El Niño, volcanoes or changes in the Sun.
			The study below made those adjustments. A change in the raw series alone cannot tell us what caused it.
		</p>
		{#if study}<p><span class="badge">One study</span> {study.statement} (As of <time datetime={study.as_of}>{study.as_of}</time>.)</p>{/if}
		<PackSources files={{ observations: loaded.records.map((r) => r.info.path) }} />
	{:else}
		<p class="status" role="status">Reading the annual temperatures…</p>
	{/if}
</section>
