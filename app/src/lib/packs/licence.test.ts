import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, test } from 'vitest';
import { describeLicence } from './licence';
import LicenceLabel from './LicenceLabel.svelte';

const ROOT = join(process.cwd(), '..');
const DOC = join(ROOT, 'docs/features/data-licences.md');
// model-packs is the build's copy of ../packs.
const SKIP = new Set(['node_modules', 'model-packs']);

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
	licence: unknown;
	unresolvedInputs: boolean;
	nonCommercialService: boolean;
}

/** Every `licence` in a manifest: of what the pack holds, or of the sources and inputs it names. */
function licences(node: unknown, part: Found['part'] = 'contents'): Found[] {
	if (Array.isArray(node)) return node.flatMap((item) => licences(item, part));
	if (!isObject(node)) return [];
	return Object.entries(node).flatMap(([key, value]) => {
		if (key !== 'licence') return licences(value, ['sources', 'source', 'upstreams', 'upstream'].includes(key) ? 'sources' : part);
		return [
			{
				part,
				licence: isObject(value) ? value.spdx : value,
				unresolvedInputs: node.licence_status === 'unresolved',
				nonCommercialService: node.service_terms === 'non-commercial'
			}
		];
	});
}

const row = (cells: string[]) => `| ${cells.join(' | ')} |`;

/** The table of packs in docs/features/data-licences.md. */
function packTable(): string {
	const rows = PACKS.flatMap(({ path, manifest }) =>
		(['contents', 'sources'] as const).flatMap((part) => {
			const cells = licences(manifest)
				.filter((found) => found.part === part)
				.map((found) => {
					const info = describeLicence(String(found.licence), found);
					return row([`\`${path.replace('/manifest.json', '')}\``, part, `\`${found.licence}\``, info.classes.join(', '), info.label]);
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
		['CC BY 4.0', ['open'], 'CC BY 4.0'],
		['CC-BY-3.0-IGO', ['open'], 'CC BY 3.0 IGO'],
		['CC0 1.0', ['open'], 'CC0 1.0'],
		['Public domain (https://www.naturalearthdata.com/about/terms-of-use/)', ['open'], 'Public domain'],
		['CC-BY-SA-4.0', ['share-alike'], 'CC BY-SA 4.0 · share-alike'],
		['ODbL-1.0', ['share-alike'], 'ODbL 1.0 · share-alike'],
		['Apache-2.0 AND CC-BY-SA-4.0', ['share-alike'], 'Apache-2.0 and CC BY-SA 4.0 · share-alike'],
		['CC-BY-NC-4.0', ['non-commercial'], 'CC BY-NC 4.0 · non-commercial use only'],
		['CC-BY-NC-SA-4.0', ['non-commercial', 'share-alike'], 'CC BY-NC-SA 4.0 · non-commercial use only, share-alike'],
		['CC-BY-NC-ND-4.0', ['non-commercial', 'restricted'], 'CC BY-NC-ND 4.0 · non-commercial use only, no adapted versions'],
		['LicenseRef-US-Government-no-statement', ['no-statement'], 'US Government work, no licence statement'],
		['NOASSERTION', ['unresolved'], 'No named licence · unresolved'],
		['publisher terms', ['restricted'], 'Publisher’s terms · no open licence'],
		['CC-BY-NC-4.0 AND NOASSERTION', ['non-commercial', 'unresolved'], 'CC BY-NC 4.0 and No named licence · non-commercial use only, unresolved']
	])('%s', (licence, classes, label) => {
		expect(describeLicence(licence)).toEqual({ class: classes[0], classes, label });
	});

	test('adds what the manifest says beside the licence', () => {
		expect(describeLicence('CC-BY-SA-4.0', { unresolvedInputs: true })).toEqual({
			class: 'unresolved',
			classes: ['unresolved', 'share-alike'],
			label: 'CC BY-SA 4.0 · share-alike, some inputs have no named licence'
		});
		expect(describeLicence('CC-BY-4.0', { nonCommercialService: true })).toEqual({
			class: 'non-commercial',
			classes: ['non-commercial'],
			label: 'CC BY 4.0 · read from a service for non-commercial use only'
		});
	});

	test.each(['', 'CC-BY', 'CC-BY-NC', 'CC-BY-SA-ND-4.0', 'cc-by-4.0', 'GPL-3.0-only', 'MIT OR CC-BY-NC-4.0', 'CC-BY-4.0 AND', 'CC-BY-4.0 AND Mystery-1.0', 'constructor'])(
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
		expect(text({ licence: 'CC-BY-4.0', nonCommercialService: true })).toBe('Licence: CC BY 4.0 · read from a service for non-commercial use only');
	});

	test('does not call an unknown licence open, and does not throw', () => {
		expect(text({ licence: 'Mystery-1.0' })).toBe('Licence: Mystery-1.0 · not recognised, check its terms');
	});
});

describe('licences in the repository', () => {
	test('every pack is found, and every manifest says what its contents are under', () => {
		expect(PACKS.map((pack) => pack.path)).toEqual(
			expect.arrayContaining(['app/static/basemap/manifest.json', 'app/static/packs/knowledge/manifest.json', 'packs/scenarios/manifest.json'])
		);
		for (const { path, manifest } of PACKS) {
			const own = licences(manifest).filter((found) => found.part === 'contents');
			expect(own.length, path).toBeGreaterThan(0);
		}
	});

	test('every licence string in a manifest is recognised', () => {
		const refused = PACKS.flatMap(({ path, manifest }) =>
			licences(manifest).flatMap((found) => {
				try {
					describeLicence(found.licence as string);
					return [];
				} catch {
					return [`${path}: ${JSON.stringify(found.licence)}`];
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
			expect(['–', '`non-commercial`'], line).toContain(terms);
			const info = describeLicence(licence!.replaceAll('`', ''), { nonCommercialService: terms !== '–' });
			expect(classes, line).toBe(info.classes.join(', '));
			expect(note, line).toBeTruthy();
			return { name, nonCommercial: info.class === 'non-commercial' };
		});
		expect(listed).toEqual(sources);
	});
});
