// Small packs for the runtime's tests, served by the rig. Their contents are made up.

import { createHash } from 'node:crypto';
import { files, ORIGIN } from './rig';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export interface PackChanges {
	/** Rows of label A. */
	nodes?: Record<string, unknown>[];
	rel?: { a: string; b: string; p: object };
	/** The property that holds the key. */
	key?: string;
	manifest?: Record<string, unknown>;
	/** Serve this part with a row the engine refuses. */
	breakPart?: string;
	/** Another path for the relationship part. */
	rename?: string;
}

/** Two nodes `(:A)`, one `(:B)` and `(:A)-[:R]->(:B)`, unless changed. */
export function addPack(name: string, { nodes = [{ key: 'a' }, { key: 'a2' }], rel = { a: 'a', b: 'b', p: {} }, key = 'key', manifest = {}, breakPart, rename }: PackChanges = {}): void {
	const base = `${ORIGIN}/packs/${name}/`;
	const part = (file: string, rows: object[], rest: object) => {
		const text = file === breakPart ? '{"broken"\n' : rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
		files.set(new URL(file, base).href, text);
		return { id: file, file, count: rows.length, bytes: text.length, sha256: sha256(text), ...rest };
	};
	const rekey = (rows: Record<string, unknown>[]) => rows.map(({ key: value, ...row }) => ({ [key]: value, ...row }));
	const parts = [
		part('nodes.A.jsonl', rekey(nodes), { kind: 'node', label: 'A', key }),
		part('nodes.B.jsonl', rekey([{ key: 'b' }]), { kind: 'node', label: 'B', key }),
		part(rename ?? 'rels.A.R.B.jsonl', [rel], { kind: 'rel', type: 'R', from: 'A', to: 'B' })
	];
	files.set(
		`${base}manifest.json`,
		JSON.stringify({
			format: 1,
			name,
			title: name,
			description: 'made up for a test',
			placeholder: false,
			built: '2027-01-01',
			licence: 'CC BY 4.0',
			sources: [{ name: 'this test', url: 'none', licence: 'CC BY 4.0' }],
			nodes: nodes.length + 1,
			relationships: 1,
			bytes: 0,
			sha256: sha256(parts.map((p) => `${p.file}:${p.sha256}`).join('\n')),
			parts,
			...manifest
		})
	);
}
