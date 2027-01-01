// The cities a place can be chosen from, out of the pack in static/packs/cities.

import { VerifiedPack } from '../packs/verified';

export interface City {
	id: number;
	name: string;
	region: string | null;
	country: string;
	latitude: number;
	longitude: number;
}

export async function loadCities(manifestUrl: string): Promise<City[]> {
	const pack = await VerifiedPack.open(manifestUrl);
	return JSON.parse(await pack.text('cities.json')) as City[];
}
