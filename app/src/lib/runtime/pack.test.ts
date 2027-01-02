import { expect, test } from 'vitest';
import { describeLicence, licenceString } from '../packs/licence';
import { bundleCredits, checkManifest } from './pack';

const pack = { format: 1, name: 'test', nodes: 0, relationships: 0, parts: [] };
const source = { name: 'sample', url: 'https://x.test', licence: 'CC-BY-4.0' };

test.each(['CC-BY-SA-4.0', { spdx: 'CC-BY-SA-4.0', url: 'https://x.test/terms' }])(
	'graph packs preserve the licence and the restrictions beside it for %j',
	(licence) => {
		const manifest = checkManifest({
			...pack,
			licence,
			licence_status: 'unresolved',
			sources: [{ ...source, licence, service_terms: 'non-commercial' }]
		});
		expect(manifest.licence).toEqual(licence);
		expect(describeLicence(manifest).classes).toEqual(['unresolved', 'share-alike']);
		expect(describeLicence(manifest.sources[0]!).classes).toEqual(['non-commercial', 'share-alike']);
	}
);

test('a graph pack with an unfamiliar licence still opens so the page can flag it', () => {
	const manifest = checkManifest({ ...pack, licence: { spdx: 'Unrecognised' }, sources: [source] });
	expect(licenceString(manifest)).toBe('Unrecognised');
	expect(() => describeLicence(manifest)).toThrow('not recognised');
});

test.each([null, '', ' ', {}, { spdx: 42 }, { spdx: '' }])('a graph pack rejects %j as a licence on the pack or a source', (licence) => {
	const reason = 'does not state its licence and sources';
	expect(() => checkManifest({ ...pack, licence, sources: [source] })).toThrow(reason);
	expect(() => checkManifest({ ...pack, licence: 'CC0-1.0', sources: [source, { ...source, licence }] })).toThrow(reason);
});

test('a bundle needs the terms of that pack before it can replace the pack', () => {
	const credits = { name: 'knowledge', licence: 'CC-BY-4.0', sources: [source] };
	for (const missing of [undefined, null, {}, { ...credits, licence: '' }, { ...credits, sources: [] }, { ...credits, sources: [{}] }]) {
		expect(() => bundleCredits(missing, 'knowledge')).toThrow('licence');
	}
	expect(() => bundleCredits(credits, 'atlas-native')).toThrow('atlas-native');
	expect(bundleCredits(credits, 'knowledge')).toEqual(credits);
});
