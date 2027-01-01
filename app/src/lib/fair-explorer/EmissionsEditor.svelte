<!-- The pathway's controls. They write to the explorer; the run follows. -->
<script lang="ts">
	import { explorer } from './explorer.svelte';
	import PathwayDrag from './PathwayDrag.svelte';
	import { carbonFacts, DECADES, isEdited, LAST_KEPT_YEAR, PHASED_IN_BY, preset, setDecade, valueIn, type CarbonSector, type ScaledSector } from './pathway';

	const lab = explorer();
	const p = $derived(lab.pathway);
	const base = $derived(lab.base);
	const edited = $derived(lab.edited);
	const facts = $derived(edited && carbonFacts(edited));
	const baseFacts = $derived(base && carbonFacts(base));
	let sector = $state.raw<CarbonSector>('fossil');
	let refused = $state('');

	const number = (v: number, digits = 1) => v.toFixed(digits).replace(/^-(?=0(\.0*)?$)/, '').replace('-', '−');
	const SCALES: { key: ScaledSector; name: string; what: string; unit: string }[] = [
		{ key: 'ch4', name: 'Methane (CH₄)', what: 'methane', unit: 'Mt CH₄' },
		{ key: 'n2o', name: 'Nitrous oxide (N₂O)', what: 'nitrous oxide', unit: 'Mt N₂O' },
		{ key: 'sulfur', name: 'Aerosol precursor (SO₂)', what: 'sulfur', unit: 'Mt SO₂' }
	];

	function move(which: CarbonSector, decade: number, value: number) {
		if (base && Number.isFinite(value)) lab.set(setDecade(base, lab.pathway, which, decade, value));
	}

	/** Years from the two fields; a shape replaces the decade edits of fossil CO2. */
	function shape(peak: number, netZero: number) {
		if (!Number.isInteger(peak) || !Number.isInteger(netZero) || peak < LAST_KEPT_YEAR || netZero <= peak || netZero > 2100) {
			refused = `Give a peak year from ${LAST_KEPT_YEAR} and a later net-zero year, at most 2100.`;
			return;
		}
		refused = '';
		lab.set({ ...lab.pathway, shape: { peak, netZero }, fossil: {} });
	}
	function noShape() {
		refused = '';
		lab.set({ ...lab.pathway, shape: null, fossil: {} });
	}
</script>

<section aria-labelledby="emissions-heading" data-testid="editor">
	<h2 id="emissions-heading">Emissions</h2>
	<p class="hint">
		The model is emissions-driven: you set what is emitted, and it works out the concentrations, including how much CO₂ land and ocean take
		up. Years up to {LAST_KEPT_YEAR} stay as they are.
	</p>

	{#if base && edited && facts && baseFacts}
		<fieldset>
			<legend>Net-zero CO₂</legend>
			<label class="check">
				<input type="checkbox" checked={p.shape !== null} onchange={(e) => (e.currentTarget.checked ? shape(2030, 2070) : noShape())} data-testid="shape" />
				Peak, then fall in a straight line to net zero
			</label>
			<div class="controls">
				<label class="field">
					Peak year
					<input type="number" min={LAST_KEPT_YEAR} max="2095" step="1" value={p.shape?.peak ?? 2030} disabled={!p.shape} onchange={(e) => shape(e.currentTarget.valueAsNumber, p.shape!.netZero)} data-testid="peak" />
				</label>
				<label class="field">
					Net-zero year
					<input type="number" min={LAST_KEPT_YEAR + 1} max="2100" step="1" value={p.shape?.netZero ?? 2070} disabled={!p.shape} onchange={(e) => shape(p.shape!.peak, e.currentTarget.valueAsNumber)} data-testid="net-zero" />
				</label>
			</div>
			{#if refused}<p class="error" role="alert">{refused}</p>{/if}
			<p class="hint">
				Fossil and land-use CO₂ together follow the scenario to the peak year, then fall to zero and stay there. Land use keeps its own path.
				Changing these years clears decade edits of fossil CO₂.
			</p>
		</fieldset>

		<fieldset>
			<legend>CO₂ by decade</legend>
			<div class="controls">
				<label class="check"><input type="radio" name="sector" value="fossil" bind:group={sector} /> Fossil and industry</label>
				<label class="check"><input type="radio" name="sector" value="landUse" bind:group={sector} /> Land use</label>
			</div>
			<PathwayDrag {base} {edited} {sector} onmove={(decade, value) => move(sector, decade, value)} />
			<p class="hint">Drag a point, or focus it and use the arrow keys (Page Up and Page Down for larger steps, Delete for the scenario's value).</p>
			<details>
				<summary>Edit as a table</summary>
				<div class="scroll">
					<table data-testid="decades">
						<caption class="visually-hidden">CO₂ emissions by decade, Gt CO₂ per year</caption>
						<thead>
							<tr><th scope="col">Year</th><th scope="col">Fossil</th><th scope="col">Land use</th><th scope="col" class="num">Net, Gt CO₂/yr</th></tr>
						</thead>
						<tbody>
							{#each DECADES as decade (decade)}
								<tr>
									<th scope="row">{decade}</th>
									{#each ['fossil', 'landUse'] as const as which (which)}
										<td>
											<input
												type="number"
												step="1"
												aria-label="{which === 'fossil' ? 'Fossil' : 'Land-use'} CO₂ in {decade}, Gt per year"
												value={Number(valueIn(edited, which, decade).toFixed(2))}
												onchange={(e) => move(which, decade, e.currentTarget.valueAsNumber)}
												data-testid="{which}-{decade}"
											/>
										</td>
									{/each}
									<td class="num">{number(valueIn(edited, 'fossil', decade) + valueIn(edited, 'landUse', decade))}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
			<p class="facts" data-testid="carbon-facts">
				Total CO₂ peaks in <strong>{facts.peakYear}</strong> and
				{#if facts.netZeroYear}reaches net zero in <strong data-testid="net-zero-year">{facts.netZeroYear}</strong>{:else}does not reach net zero by 2100{/if}.
				From 2027 to 2100 it adds up to <strong><span data-testid="cumulative">{number(facts.cumulative, 0)}</span> Gt</strong>{#if isEdited(p)}, against {number(baseFacts.cumulative, 0)} Gt in {lab.scenarioLabel(p.scenario)}{/if}.
			</p>
		</fieldset>

		<fieldset>
			<legend>Other emissions, relative to the scenario</legend>
			{#each SCALES as { key, name, what, unit } (key)}
				<label class="field scale">
					<span>{name}: <output>× {p[key].toFixed(2)}</output> <span class="hint">{number(valueIn(edited, key, PHASED_IN_BY), 0)} {unit} in {PHASED_IN_BY}</span></span>
					<input
						type="range"
						min="0"
						max="2"
						step="0.05"
						value={p[key]}
						aria-label="Factor on {what} emissions"
						oninput={(e) => lab.set({ ...lab.pathway, [key]: e.currentTarget.valueAsNumber })}
						data-testid="scale-{key}"
					/>
				</label>
			{/each}
			<p class="hint">
				Phased in from {LAST_KEPT_YEAR} and in full from {PHASED_IN_BY}. Sulfur becomes sulfate aerosol, which cools: cutting it warms. In reality
				fossil CO₂, methane and sulfur come from many of the same sources; here they move separately.
			</p>
		</fieldset>

		<button type="button" onclick={() => lab.set(preset(p.scenario, p.internalVariability))} disabled={!isEdited(p)} data-testid="reset">Undo all edits</button>
	{:else}
		<p class="hint">Reading the scenario's emissions…</p>
	{/if}
</section>

<style>
	h2 {
		margin-top: 0;
	}
	fieldset {
		min-width: 0;
		margin: 0 0 var(--space-4);
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	legend {
		padding: 0 var(--space-1);
		font-weight: 600;
	}
	.check {
		display: inline-flex;
		gap: var(--space-2);
		align-items: baseline;
		font-size: var(--text-sm);
	}
	input[type='number'] {
		width: 5.5rem;
	}
	.scale {
		margin-bottom: var(--space-2);
	}
	.facts {
		margin-bottom: 0;
		font-size: var(--text-sm);
	}
	summary {
		width: fit-content;
		cursor: pointer;
		font-size: var(--text-sm);
	}
</style>
