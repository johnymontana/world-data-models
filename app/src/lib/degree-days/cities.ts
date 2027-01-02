// The cities a place can be chosen from, out of the pack in static/packs/cities.

import type { LicenceEntry } from '../packs/licence';
import { VerifiedPack } from '../packs/verified';

export interface City {
	id: number;
	name: string;
	region: string | null;
	country: string;
	latitude: number;
	longitude: number;
}

export async function loadCities(manifestUrl: string) {
	const pack = await VerifiedPack.open<LicenceEntry & { title: string }>(manifestUrl);
	return { cities: JSON.parse(await pack.text('cities.json')) as City[], manifest: pack.manifest };
}
