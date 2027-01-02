import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, test } from 'vitest';
import { checkManifest } from '../runtime/pack';
import { describeLicence, licenceString, type LicenceClass, type LicenceEntry } from './licence';
import LicenceLabel from './LicenceLabel.svelte';

const ROOT = join(process.cwd(), '..');
const DOC = join(ROOT, 'docs/features/data-licences.md');
// Written by the build: model-packs is its copy of ../packs, and knowledge-entries
// holds the entries behind static/packs/knowledge, under the same licences.
const SKIP = new Set(['node_modules', 'model-packs', 'knowledge-entries']);

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null;

function manifests(dir: string): string[] {
	return readdirSync(join(ROOT, dir), { withFileTypes: true })
		.flatMap((entry) => {
			const path = `${dir}/${entry.name}`;
			if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : manifests(path);
			return entry.name === 'manifest.json' ? [path] : [];
		})
		.sort();
}
const PACKS = [...manifests('app/static'), ...manifests('packs')].map((path) => ({
	path,
	manifest: JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Json
}));

interface Found {
	part: 'contents' | 'sources';
	/** The object the licence is in, with the fields beside it. */
	entry: LicenceEntry;
}

/** Every `licence` in a manifest: of what the pack holds, or of the sources and inputs it names. */
function licences(node: unknown, part: Found['part'] = 'contents'): Found[] {
	if (Array.isArray(node)) return node.flatMap((item) => licences(item, part));
	if (!isObject(node)) return [];
	return Object.entries(node).flatMap(([key, value]) => {
		if (key !== 'licence') return licences(value, ['sources', 'source', 'upstreams', 'upstream'].includes(key) ? 'sources' : part);
		return [{ part, entry: node as unknown as LicenceEntry }];
	});
}

const entries = (value: unknown) => (isObject(value) ? Object.entries(value) : []);

/**
 * What a manifest holds or names without a licence. One licence on the manifest
 * covers all its contents; without it every file needs its own. Every entry under
 * `sources` or `upstreams` needs one. A file's `source` (singular) is the address
 * the file was made from, and is under the file's licence.
 */
function unlicensed(manifest: Json): string[] {
	const files = entries(manifest.files);
	const contents = manifest.licence !== undefined ? [] : files.length ? files.map(([key, file]) => [`files.${key}`, file] as const) : [['contents', {}] as const];
	const named = (at: string, node: Json) =>
		['sources', 'upstreams'].flatMap((list) => entries(node[list]).map(([key, source]) => [`${at}${list}.${key}`, source] as const));
	const sources = [...named('', manifest), ...files.flatMap(([key, file]) => (isObject(file) ? named(`files.${key}.`, file) : []))];
	return [...contents, ...sources].filter(([, node]) => !isObject(node) || node.licence === undefined).map(([at]) => at);
}

/** Every key anywhere in a manifest. */
const keys = (node: unknown): string[] => (isObject(node) ? [...(Array.isArray(node) ? [] : Object.keys(node)), ...Object.values(node).flatMap(keys)] : []);

const row = (cells: string[]) => `| ${cells.join(' | ')} |`;

/** The table of packs in docs/features/data-licences.md. */
function packTable(): string {
	const rows = PACKS.flatMap(({ path, manifest }) =>
		(['contents', 'sources'] as const).flatMap((part) => {
			const cells = licences(manifest)
				.filter((found) => found.part === part)
				.map((found) => {
					const info = describeLicence(found.entry);
					return row([`\`${path.replace('/manifest.json', '')}\``, part, `\`${licenceString(found.entry)}\``, info.classes.join(', '), info.label]);
				});
			return [...new Set(cells)].sort();
		})
	);
	return [row(['Pack', 'Of its', 'In the manifest', 'Class', 'Label']), '| --- | --- | --- | --- | --- |', ...rows].join('\n');
}

const between = (text: string, name: string) => {
	const [start, end] = [`<!-- ${name}:start -->\n`, `\n<!-- ${name}:end -->`];
	const from = text.indexOf(start) + start.length;
	const to = text.indexOf(end);
	if (from < start.length || to < from) throw new Error(`data-licences.md has no ${name} block`);
	return { from, to, body: text.slice(from, to) };
};

describe('describeLicence', () => {
	test.each([
		['CC-BY-4.0', ['open'], 'CC BY 4.0'],
		['BSD-3-Clause', ['open'], 'BSD 3-Clause'],
		['CC BY 4.0', ['open'], 'CC BY 4.0'],
		['CC-BY-3.0-IGO', ['open'], 'CC BY 3.0 IGO'],
		['CC0 1.0', ['open'], 'CC0 1.0'],
		['Public domain (https://www.naturalearthdata.com/about/terms-of-use/)', ['open'], 'Public domain'],
		['CC-BY-SA-4.0', ['share-alike'], 'CC BY-SA 4.0 · share-alike'],
		['CECILL-2.1', ['share-alike'], 'CeCILL 2.1 · share-alike'],
		['ODbL-1.0', ['share-alike'], 'ODbL 1.0 · share-alike'],
		['Apache-2.0 AND CC-BY-SA-4.0', ['share-alike'], 'Apache-2.0 and CC BY-SA 4.0 · share-alike'],
		['CC-BY-NC-4.0', ['non-commercial'], 'CC BY-NC 4.0 · non-commercial use only'],
		['CC-BY-NC-SA-4.0', ['non-commercial', 'share-alike'], 'CC BY-NC-SA 4.0 · non-commercial use only, share-alike'],
		['CC-BY-NC-ND-4.0', ['non-commercial', 'restricted'], 'CC BY-NC-ND 4.0 · non-commercial use only, no adapted versions'],
		['LicenseRef-US-Government-no-statement', ['no-statement'], 'US Government work, no licence statement'],
		['LicenseRef-NOAA-STAR', ['open'], 'NOAA STAR terms, free use with credit'],
		['LicenseRef-Japan-PDL-1.0', ['open'], 'Public Data License 1.0 (Japan)'],
		['NOASSERTION', ['unresolved'], 'No named licence · unresolved'],
		['publisher terms', ['restricted'], 'Publisher’s terms · no open licence'],
		['CC-BY-NC-4.0 AND NOASSERTION', ['non-commercial', 'unresolved'], 'CC BY-NC 4.0 and No named licence · non-commercial use only, unresolved']
	])('%s', (licence, classes, label) => {
		expect(describeLicence(licence)).toEqual({ class: classes[0], classes, label });
	});

	test('adds what the manifest says beside the licence', () => {
		expect(describeLicence({ licence: { spdx: 'CC-BY-SA-4.0' }, licence_status: 'unresolved' })).toEqual({
			class: 'unresolved',
			classes: ['unresolved', 'share-alike'],
			label: 'CC BY-SA 4.0 · share-alike, some inputs have no named licence'
		});
		expect(describeLicence({ licence: 'CC-BY-4.0', service_terms: 'non-commercial' })).toEqual({
			class: 'non-commercial',
			classes: ['non-commercial'],
			label: 'CC BY 4.0 · read from a service for non-commercial use only'
		});
	});

	test.each([
		{ licence: 'CC-BY-4.0', service_terms: 'noncommercial' },
		{ licence: 'CC-BY-4.0', service_terms: '' },
		{ licence: 'CC-BY-4.0', licence_status: 'unknown' },
		{ licence: { id: 'CC-BY-4.0' } },
		{}
	])('refuses the entry %j', (entry) => {
		expect(() => describeLicence(entry as LicenceEntry)).toThrow('not recognised');
	});

	test.each(['', 'CC-BY', 'CC-BY-NC', 'CC-BY-SA-ND-4.0', 'cc-by-4.0', 'GPL-3.0-only', 'MIT OR CC-BY-NC-4.0', 'CC-BY-4.0 AND', 'CC-BY-4.0 AND Mystery-1.0', 'PDL-1.0', 'constructor'])(
		'refuses "%s"',
		(licence) => {
			expect(() => describeLicence(licence)).toThrow('not recognised');
		}
	);
});

describe('LicenceLabel', () => {
	const text = (props: Parameters<typeof render<typeof LicenceLabel>>[1]['props']) =>
		render(LicenceLabel, { props }).body.replace(/<[^>]*>/g, '').trim();

	test('says the terms in words, and whose they are', () => {
		expect(text({ licence: 'CC-BY-NC-4.0', source: 'Berkeley Earth' })).toBe('Licence of Berkeley Earth: CC BY-NC 4.0 · non-commercial use only');
		expect(text({ licence: { licence: 'CC-BY-4.0', service_terms: 'non-commercial' } })).toBe('Licence: CC BY 4.0 · read from a service for non-commercial use only');
	});

	test('does not call an unknown licence open, and does not throw', () => {
		expect(text({ licence: 'Mystery-1.0' })).toBe('Licence: Mystery-1.0 · not recognised, check its terms');
		expect(text({ licence: { licence: 'CC-BY-4.0', service_terms: 'noncommercial' } })).toBe('Licence: CC-BY-4.0 · not recognised, check its terms');
	});
});

describe('licences in the repository', () => {
	test('every pack is found, and nothing in a manifest is without a licence', () => {
		expect(PACKS.map((pack) => pack.path)).toEqual(
			expect.arrayContaining(['app/static/basemap/manifest.json', 'app/static/packs/knowledge/manifest.json', 'packs/scenarios/manifest.json'])
		);
		expect(PACKS.flatMap(({ path, manifest }) => unlicensed(manifest).map((at) => `${path}: ${at}`))).toEqual([]);
	});

	test('a file or source without a licence is noticed', () => {
		const licence = 'CC-BY-4.0';
		expect(unlicensed({ files: [{ licence }, { path: 'new.csv' }] })).toEqual(['files.1']);
		expect(unlicensed({ files: [{ licence, sources: { a: { licence }, b: {} } }] })).toEqual(['files.0.sources.b']);
		expect(unlicensed({ licence, sources: [{ licence }, {}], upstreams: { c: {} }, files: [{}] })).toEqual(['sources.1', 'upstreams.c']);
		expect(unlicensed({ sources: [{ licence }] })).toEqual(['contents']);
	});

	test('the fields that restrict a licence are spelt as documented', () => {
		const known = ['licence_status', 'service_terms', 'service_terms_url'];
		const misspelt = PACKS.flatMap(({ path, manifest }) =>
			keys(manifest)
				.filter((key) => /^(service|licen[cs]e_?status)/i.test(key) && !known.includes(key))
				.map((key) => `${path}: ${key}`)
		);
		expect(misspelt).toEqual([]);
	});

	test('committed graph and array packs still write licences as plain strings', () => {
		for (const { path, manifest } of PACKS) {
			if (manifest.parts) expect(() => checkManifest(manifest), path).not.toThrow();
			if (!manifest.parts && manifest.kind !== 'array') continue;
			for (const { entry } of licences(manifest)) expect(typeof entry.licence, path).toBe('string');
		}
	});

	test('every licence in a manifest is recognised, with the fields beside it', () => {
		const refused = PACKS.flatMap(({ path, manifest }) =>
			licences(manifest).flatMap((found) => {
				try {
					describeLicence(found.entry);
					return [];
				} catch (error) {
					return [`${path}: ${(error as Error).message}`];
				}
			})
		);
		expect(refused).toEqual([]);
	});

	test('the table of packs in data-licences.md is current (UPDATE_LICENCES=1 npm test rewrites it)', () => {
		const doc = readFileSync(DOC, 'utf8');
		const block = between(doc, 'packs');
		const table = packTable();
		if (process.env.UPDATE_LICENCES) writeFileSync(DOC, doc.slice(0, block.from) + table + doc.slice(block.to));
		else expect(block.body, `${relative(ROOT, DOC)} is out of date`).toBe(table);
	});

	test('the docs explain every marker in use, and tell a commercial reuser about every class', () => {
		const doc = readFileSync(DOC, 'utf8');
		const writing = doc.split('## Writing it in a manifest')[1]!.split('\n## ')[0];
		const found = PACKS.flatMap(({ manifest }) => licences(manifest));
		const markers = found.flatMap(({ entry }) => licenceString(entry)!.split(' AND ')).filter((part) => /^(LicenseRef-|NOASSERTION|unknown|publisher terms|arXiv )/.test(part));
		expect(markers).toContain('LicenseRef-IPCC');
		for (const marker of new Set(markers)) expect(writing).toContain(`\`${marker}\``);

		const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').split('If you want to reuse the packs')[1];
		const commercial = doc.split('## If you want to use this commercially')[1];
		for (const name of ['non-commercial', 'restricted', 'unresolved', 'share-alike', 'no-statement'] satisfies LicenceClass[]) {
			expect(readme, 'README.md').toContain(`\`${name}\``);
			expect(commercial, 'data-licences.md').toContain(`\`${name}\``);
		}
	});

	test('the table of live sources covers exactly what the probe reads, with the right class', () => {
		const probe = readFileSync(join(ROOT, 'pipeline/live-data-probe.mjs'), 'utf8');
		const sources = [...probe.matchAll(/^\t* *\{ group: .*$/gm)].map(([line]) => ({
			name: /name: "([^"]+)"/.exec(line)![1],
			nonCommercial: line.includes('nonCommercial: true')
		}));
		expect(sources.length).toBeGreaterThan(10);

		const [, , ...rows] = between(readFileSync(DOC, 'utf8'), 'live').body.split('\n');
		const listed = rows.map((line) => {
			const [name, licence, terms, classes, note] = line.split('|').slice(1, -1).map((cell) => cell.trim());
			const info = describeLicence({ licence: licence!.replaceAll('`', ''), service_terms: terms === '–' ? undefined : terms!.replaceAll('`', '') });
			expect(classes, line).toBe(info.classes.join(', '));
			expect(note, line).toBeTruthy();
			return { name, nonCommercial: info.class === 'non-commercial' };
		});
		expect(listed).toEqual(sources);
	});
});
