// A place is a stable reference or a position in degrees. The name is for
// display, never for matching a region in another store.
export type Place = Readonly<
	| { kind: 'country' | 'region' | 'city'; key: string; name: string }
	| { kind: 'point'; lon: number; lat: number; name: string }
>;

/** The session stores years exactly. Each page supplies its own time span. */
export function yearProblem(value: unknown): string | null {
	return Number.isSafeInteger(value) ? null : 'Choose a whole year.';
}

/** A display year for one view. Never write this back just for opening the view. */
export function clampYear(year: number, first: number, last: number): number {
	return Math.min(last, Math.max(first, year));
}

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;

/** A null place means no selection. Other values must identify a single place. */
export function placeProblem(value: unknown): string | null {
	if (value === null) return null;
	if (typeof value !== 'object' || Array.isArray(value) || !('kind' in value)) return 'Choose a country, region, city or point.';
	if (!('name' in value) || !text(value.name)) return 'Give the place a name.';
	if (value.kind === 'point') {
		if (!('lat' in value) || typeof value.lat !== 'number' || !(value.lat >= -90 && value.lat <= 90)) {
			return 'Latitude must be between −90° and 90°.';
		}
		if (!('lon' in value) || typeof value.lon !== 'number' || !(value.lon >= -180 && value.lon <= 180)) {
			return 'Longitude must be between −180° and 180°.';
		}
		if ('key' in value) return 'Identify a point by coordinates only.';
	} else if (value.kind === 'country' || value.kind === 'region' || value.kind === 'city') {
		if (!('key' in value) || !text(value.key)) return 'Choose a place with a key.';
		if ('lon' in value || 'lat' in value) return 'Identify a country, region or city by its key only.';
	} else return 'Choose a country, region, city or point.';
	return null;
}
