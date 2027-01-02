// What a manifest's licence string means for someone who wants to reuse the
// data, and the words to show beside it. The policy, the spelling of each case
// and the list of everything in the repository are in
// docs/features/data-licences.md. No dependencies: pages, workers and Node.

/**
 * - `open`: any use, at most with attribution.
 * - `no-statement`: a US Government work whose publisher states no licence.
 * - `share-alike`: adapted versions must carry the same licence.
 * - `unresolved`: no named licence was found, for the data or for an input.
 * - `restricted`: the publisher's own terms, or no adapted versions.
 * - `non-commercial`: not for commercial use, by the licence or by the terms of
 *   the service it is read from.
 */
export type LicenceClass = 'open' | 'no-statement' | 'share-alike' | 'unresolved' | 'restricted' | 'non-commercial';

/** The part of a manifest, or of one of its files or sources, that says what may be done with the data. */
export interface LicenceEntry {
	licence: string | { spdx: string };
	/** "unresolved", or absent: an input has no named licence. */
	licence_status?: string | undefined;
	/** "non-commercial", or absent: the data is licensed as written, the service it is read from is not for commercial use. */
	service_terms?: string | undefined;
}

export interface LicenceInfo {
	/** The strictest class that applies, for someone who wants to reuse the data. */
	class: LicenceClass;
	/** Every class that applies, strictest first. */
	classes: LicenceClass[];
	/** For a reader: "CC BY-NC 4.0 · non-commercial use only". */
	label: string;
}

const STRICTEST_FIRST: LicenceClass[] = ['non-commercial', 'restricted', 'unresolved', 'share-alike', 'no-statement', 'open'];

interface Known {
	name: string;
	classes: LicenceClass[];
	terms: string[];
}
const open = (name: string): Known => ({ name, classes: ['open'], terms: [] });
const shareAlike = (name: string): Known => ({ name, classes: ['share-alike'], terms: ['share-alike'] });
const publisher = (name: string): Known => ({ name, classes: ['restricted'], terms: ['no open licence'] });

const KNOWN = new Map<string, Known>([
	['Apache-2.0', open('Apache-2.0')],
	['BSD-3-Clause', open('BSD 3-Clause')],
	['MIT', open('MIT')],
	['CC0-1.0', open('CC0 1.0')],
	['OGL-UK-3.0', open('Open Government Licence 3.0 (UK)')],
	['CDLA-Permissive-2.0', open('CDLA Permissive 2.0')],
	['CECILL-2.1', shareAlike('CeCILL 2.1')],
	['ODbL-1.0', shareAlike('ODbL 1.0')],
	['Public domain', open('Public domain')],
	['LicenseRef-US-public-domain', open('US Government work, public domain')],
	['LicenseRef-US-Government-no-statement', { name: 'US Government work, no licence statement', classes: ['no-statement'], terms: [] }],
	// Any use "as they wish, as long as credit is given".
	['LicenseRef-NOAA-STAR', open('NOAA STAR terms, free use with credit')],
	// Any use, commercial too, with the source cited and edits stated; compatible with CC BY 4.0.
	['LicenseRef-Japan-PDL-1.0', open('Public Data License 1.0 (Japan)')],
	['LicenseRef-IPCC', publisher('IPCC terms')],
	['NOASSERTION', { name: 'No named licence', classes: ['unresolved'], terms: ['unresolved'] }],
	// The knowledge pack describes the terms of papers it cites in words.
	['unknown', { name: 'Licence unknown', classes: ['unresolved'], terms: ['unresolved'] }],
	['publisher terms', publisher('Publisher’s terms')],
	['publisher terms (accepted manuscript: CC-BY)', publisher('Publisher’s terms, accepted manuscript CC BY')],
	['arXiv non-exclusive distribution licence', publisher('arXiv distribution licence')]
]);

/** One SPDX identifier or project marker. Creative Commons may also be written "CC BY 4.0", as older manifests do. */
function lookUp(part: string): Known | undefined {
	const cc = /^CC[- ](BY(?:-NC)?(?:-SA|-ND)?)[- ](\d\.\d)([- ]IGO)?$/.exec(part);
	if (!cc) return KNOWN.get(part === 'CC0 1.0' ? 'CC0-1.0' : part);
	const [, kind = '', version, igo] = cc;
	const classes: LicenceClass[] = [];
	const terms: string[] = [];
	if (kind.includes('-NC')) {
		classes.push('non-commercial');
		terms.push('non-commercial use only');
	}
	if (kind.endsWith('-SA')) {
		classes.push('share-alike');
		terms.push('share-alike');
	}
	if (kind.endsWith('-ND')) {
		classes.push('restricted');
		terms.push('no adapted versions');
	}
	return { name: `CC ${kind} ${version}${igo ? ' IGO' : ''}`, classes: classes.length ? classes : ['open'], terms };
}

/** The licence string of a manifest entry, in either of its two spellings. Undefined if it states none. */
export function licenceString(from: string | LicenceEntry): string | undefined {
	const licence: unknown = typeof from === 'string' ? from : from.licence;
	const text = typeof licence === 'object' && licence !== null ? (licence as { spdx?: unknown }).spdx : licence;
	return typeof text === 'string' ? text : undefined;
}

/** Whether a field that only ever holds one value is set. Any other value would drop a restriction unseen. */
function flag(entry: LicenceEntry, key: 'licence_status' | 'service_terms', value: string): boolean {
	if (entry[key] === undefined) return false;
	if (entry[key] !== value) throw new Error(`${key} not recognised: ${JSON.stringify(entry[key])}. Write "${value}" or leave it out`);
	return true;
}

/**
 * Class and label of a manifest entry. Pass the whole entry: two of its fields
 * can add a restriction to the licence. A bare string is for a licence that has
 * no entry around it.
 *
 * The licence is one identifier, or several joined by " AND ", where every one
 * applies. "OR" and "WITH" are not used in this repository and are refused, as
 * is anything else not listed here: a licence nobody has read must not pass as
 * an open one.
 */
export function describeLicence(from: string | LicenceEntry): LicenceInfo {
	const licence = licenceString(from);
	if (licence === undefined) throw new Error('licence not recognised: the entry states none');
	// "Public domain (https://…)" carries its evidence in the same string.
	const parts = licence.replace(/ \(https?:\/\/[^\s)]+\)$/, '').split(' AND ');
	const known = parts.map((part) => {
		const found = lookUp(part);
		if (!found) throw new Error(`licence not recognised: "${part}". Read its terms, then add it to lib/packs/licence.ts`);
		return found;
	});
	const found = new Set(known.flatMap((k) => k.classes));
	const terms = new Set(known.flatMap((k) => k.terms));
	if (typeof from !== 'string' && flag(from, 'licence_status', 'unresolved')) {
		found.add('unresolved');
		terms.add('some inputs have no named licence');
	}
	if (typeof from !== 'string' && flag(from, 'service_terms', 'non-commercial')) {
		found.add('non-commercial');
		terms.add('read from a service for non-commercial use only');
	}
	if (found.size > 1) found.delete('open');
	const classes = STRICTEST_FIRST.filter((c) => found.has(c));
	const name = [...new Set(known.map((k) => k.name))].join(' and ');
	return { class: classes[0]!, classes, label: terms.size ? `${name} · ${[...terms].join(', ')}` : name };
}

/** Display unknown terms as a warning. Validation still calls describeLicence and fails. */
export function licenceLabel(from: string | LicenceEntry): string {
	try {
		return describeLicence(from).label;
	} catch {
		return `${licenceString(from) ?? 'No licence stated'} · not recognised, check its terms`;
	}
}
