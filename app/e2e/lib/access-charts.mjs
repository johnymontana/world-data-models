// ChartFrame builds its table only when opened. Inspect the rendered cells
// against a raw input to the chart, independently of the table conversion.
function checkCell(figure) {
	const text = (element) => element?.textContent.trim();
	const exposed = (el) => el?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !el.closest('[aria-hidden=true], [inert]');
	const title = text(figure.querySelector('figcaption'));
	const description = text(figure.querySelector('p.visually-hidden'));
	const image = figure.querySelector('[role=img]');
	const label = image?.getAttribute('aria-label');
	if (!title || !description || !label?.includes(title) || !label.includes(description))
		throw new Error(`Missing chart title or description: ${title || '(untitled)'}`);

	const table = figure.querySelector('table');
	if (!exposed(table)) throw new Error(`${title}: missing accessible data table`);
	const sample = JSON.parse(figure.querySelector('details').dataset.sourceCell ?? 'null');
	if (!Number.isFinite(sample?.value)) throw new Error(`${title}: no finite model or pack sample`);
	const { row, column, value } = sample;
	const cols = [...table.querySelectorAll('thead th[scope=col]')].filter((th) => text(th) === column);
	const rows = [...table.querySelectorAll('tbody th[scope=row]')].filter((th) => text(th) === String(row));
	if (cols.length !== 1 || rows.length !== 1 || !exposed(cols[0]) || !exposed(rows[0])) throw new Error(`${title}: missing or ambiguous headers for ${row}, ${column}`);
	const cell = rows[0].parentElement.cells[cols[0].cellIndex];
	const shown = text(cell)?.replace('−', '-');
	// Fitted pairs can be marked "close". A bounded nonzero trace amount
	// must be strictly below the printed half-step.
	const match = /^(<)?(-?\d+)(?:\.(\d+))?(?: close)?$/.exec(shown);
	const digits = match?.[3]?.length ?? 0;
	const bound = 5 / 10 ** digits;
	const agrees = match?.[1]
		? shown === '<' + bound.toFixed(digits) && value > 0 && value < bound
		: match && Number.parseFloat(shown) === Number(value.toFixed(digits));
	if (!agrees || !cell.matches('td') || !exposed(cell))
		throw new Error(`${title}, ${row}, ${column}: table ${shown}, input ${value}`);
}

// The CO₂ editor draws an interactive SVG rather than a Plot. Its table
// uses number inputs, and both representations must agree with the pack.
async function checkPathway(svg) {
	await svg.evaluate(async (chart) => {
		const name = chart.getAttribute('aria-label');
		const field = chart.closest('fieldset');
		const table = field.querySelector('table[data-testid=decades]');
		if (!name || !table?.checkVisibility() || !table.caption?.textContent.trim() || !field.querySelector('p.hint')?.textContent.trim())
			throw new Error('Missing pathway name, instructions or decade table');
		const sliders = chart.querySelectorAll('[role=slider]');
		if (!sliders.length) throw new Error('Missing decade sliders');
		const { fair, session } = globalThis.__wdm;
		const { scenario, edits } = session.current.get().run.inputs;
		const land = field.querySelector('input[name=sector]:checked').value === 'landUse';
		const species = land ? 'CO2 AFOLU' : 'CO2 FFI';
		const { years, series } = await fair.emissions({ scenario, edits, species: [species] });
		for (const slider of sliders) {
			const year = Number(slider.dataset.decade);
			const value = series[species][years.indexOf(year)];
			const input = table.querySelector(`[data-testid="${land ? 'landUse' : 'fossil'}-${year}"]`);
			if (!Number.isFinite(value) || input?.valueAsNumber !== Number(value.toFixed(2)) || slider.getAttribute('aria-valuenow') !== String(input.valueAsNumber))
				throw new Error(`${name}, ${year}: the slider or its table differs from the emissions`);
		}
	});
}

async function withTable(details, name, inspect) {
	const summary = details.locator('summary');
	if (await summary.count() !== 1) throw new Error(`${name}: missing data table disclosure`);
	const open = await details.evaluate((d) => d.open);
	if (!open) await summary.click();
	try {
		await inspect();
	} finally {
		if (!open) await summary.click();
	}
}

/** Check every chart on the page, and that there are at least `minimum` of them. */
export async function checkCharts(page, minimum = 0, timeout = 60_000) {
	// A figure around a canvas is a map. The audit checks those one by one.
	const figures = page.locator('figure:not([data-testid=legend], :has(canvas))');
	// A chart that never comes must fail, rather than leave nothing to check.
	if (minimum > 0) await figures.nth(minimum - 1).waitFor({ timeout }).catch(async () => {
		throw new Error(`${await figures.count()} charts, expected at least ${minimum}. What a page should have is in e2e/lib/access-views.mjs`);
	});
	const count = await figures.count();
	for (let i = 0; i < count; i++) {
		const figure = figures.nth(i);
		await figure.getByRole('img').waitFor();
		await withTable(figure.locator('details'), `Chart ${i + 1}`, async () => {
			await figure.locator('details[open][data-source-cell]').waitFor({ state: 'attached' });
			await figure.evaluate(checkCell);
		});
	}

	// Whatever its role: a drawing outside a figure is the pathway editor, decoration marked as such, or a fault.
	if (await page.locator('main svg:visible').evaluateAll((all) => all.some((svg) => !svg.closest('figure, [aria-hidden=true], [data-testid=drag]'))))
		throw new Error('A chart is missing its figure and data table');
	const drag = page.locator('svg[data-testid=drag]');
	if (!(await drag.count())) return count;
	const details = page.locator('fieldset').filter({ has: drag }).locator('details');
	await withTable(details, 'CO₂ pathway', () => checkPathway(drag));
	return count + 1;
}
