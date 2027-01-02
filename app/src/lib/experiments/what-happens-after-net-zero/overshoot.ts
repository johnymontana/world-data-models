// Warming is sampled at year starts. Emissions are totals for calendar years.
import type { EmissionsTable, Period } from '../../models/fair';
import { percentileBands, percentilesOf } from '../../models/percentiles';
import type { RunSummary } from '../../session';

export const LEVELS = ['1.5', '2.0'] as const;
export const WINDOW = { from: 2022, to: 2100 };
const PERCENTILES = [5, 50, 95] as const;

/**
 * Take peaks, counts and changes within each member before summarising.
 * The year of net zero belongs to the scenario and is common to all members.
 * The FaIR service returns CO2 as CO2 FFI + CO2 AFOLU.
 */
export function overshoot(bounds: Float64Array, members: Float64Array, table: EmissionsTable, { from, to }: Period = WINDOW) {
	const steps = to - from + 1;
	const first = bounds.indexOf(from);
	const start = table.years.indexOf(from);
	const count = members.length / bounds.length;
	if (first < 0 || bounds[first + steps] !== to + 1 || !Number.isInteger(count) || count < 1) {
		throw new Error(`warming must cover both ends of every year in ${from}–${to} for every member`);
	}
	const years = bounds.slice(first, first + steps);
	const emissions = table.series.CO2?.slice(start, start + steps);
	if (start < 0 || table.years[start + steps - 1] !== to || emissions?.length !== steps || !emissions.every(Number.isFinite)) {
		throw new Error(`missing CO₂ emissions in ${from}–${to}`);
	}
	for (let i = 0; i < steps; i += 1) {
		if (years[i] !== from + i || table.years[start + i] !== from + i) throw new Error('warming and emissions need consecutive years');
	}
	// Ignore a spell at or below zero followed by renewed positive emissions.
	let since = 0;
	for (let i = 0; i < steps; i += 1) if (emissions[i]! > 0) since = i + 1;
	if (since === steps) throw new Error(`CO₂ emissions do not reach sustained net zero by ${to}`);
	const zero = years[since]!;

	const annual = new Float64Array(count * steps);
	const peaks = new Float64Array(count);
	const changes = new Float64Array(count);
	const counts = LEVELS.map((level) => ({ level, limit: Number(level), values: new Float64Array(count) }));
	for (let m = 0; m < count; m += 1) {
		const at = m * bounds.length + first;
		let highest = -Infinity;
		for (let i = 0; i < steps; i += 1) {
			const value = (members[at + i]! + members[at + i + 1]!) / 2;
			if (!Number.isFinite(value)) throw new Error(`missing warming in ${years[i]}`);
			annual[m * steps + i] = value;
			highest = Math.max(highest, value);
			for (const { limit, values } of counts) if (value > limit) values[m] = values[m]! + 1;
		}
		peaks[m] = highest;
		changes[m] = annual[m * steps + steps - 1]! - annual[m * steps + since]!;
	}
	const [low, warming, high] = percentileBands(annual, count, steps, PERCENTILES);
	const peak = percentilesOf(peaks, PERCENTILES);
	const change = percentilesOf(changes, PERCENTILES);
	const above = new Map(counts.map(({ level, values }) => [level, percentilesOf(values, PERCENTILES)]));

	// Both levels are computed by the same run. Switching between them only changes the view.
	const metric = (name: string, unit: string, values: number[]) => values.map((value, i) => ({ name: `${name} p${PERCENTILES[i]}`, value, unit }));
	const summary: RunSummary[] = [
		{ name: `sustained net-zero CO₂ through ${to}`, unit: 'year', value: zero },
		...metric(`peak annual warming ${from}-${to}`, '°C', peak),
		...LEVELS.flatMap((level) => metric(`annual warming above ${level} °C ${from}-${to}`, 'years', above.get(level)!)),
		...metric(`warming change ${zero}-${to}`, '°C', change)
	];
	return { years, emissions, count, zero, peak, above, change, low: low!, warming: warming!, high: high!, summary };
}
