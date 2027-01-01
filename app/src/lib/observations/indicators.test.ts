// The shipped pack and the page's choices must fit each other.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INDICATORS } from './indicators';
import { parseObservations, type Dataset, type ObservationsManifest } from './pack';
import { align, changeSince, latestYear, onSharedYears } from './series';

const pack = new URL('../../../../packs/observations/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', pack), 'utf8')) as ObservationsManifest;
const datasets = (id: string): Dataset[] =>
	manifest.files.filter((f) => f.indicator === id).map((info) => ({ info, rows: parseObservations(readFileSync(new URL(info.path, pack), 'utf8')) }));

describe.each(INDICATORS)('$id', (indicator) => {
	const aligned = align(datasets(indicator.id), indicator.alignment);
	const headline = aligned.filter((d) => !indicator.headline || indicator.headline.includes(d.info.id));

	it('has its datasets, one unit, and at most seven lines', () => {
		expect(aligned.length).toBeGreaterThan(0);
		expect(aligned.length).toBeLessThanOrEqual(7);
		expect(new Set(aligned.map((d) => d.info.unit)).size).toBe(1);
		if (indicator.headline) expect(headline.map((d) => d.info.id).sort()).toEqual([...indicator.headline].sort());
	});
	it('can state a change since its reference period', () => {
		expect(headline.some((d) => changeSince(d, indicator.reference, latestYear(headline)) !== null)).toBe(true);
	});
	it('starts its chart inside the data', () => {
		const { years } = onSharedYears(aligned);
		expect(years).toContain(indicator.start);
	});
});

it('every dataset in the pack is on the page', () => {
	const known = new Set([...INDICATORS.map((i) => i.id), 'human-induced-warming']);
	expect(manifest.files.filter((f) => !known.has(f.indicator))).toEqual([]);
});
