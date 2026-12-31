// Pack format 1: how a graph reaches a store as static files.
//
// A pack is a directory with a `manifest.json` and one JSON Lines part per node
// label and per (from label, relationship type, to label). Nodes carry a stable
// `key`; relationships name their endpoints by key. It is the same shape the
// spatially-relate web app uses, so the two loaders can converge.
//
// This module has no engine or browser dependency: the worker host loads packs
// with it and the offline builders can check their output against it.

export const PACK_FORMAT = 1;

export interface PackSource {
	name: string;
	url: string;
	licence: string;
	attribution?: string;
	revision?: string;
	retrieved?: string;
}

interface PartBase {
	id: string;
	file: string;
	count: number;
	bytes: number;
	sha256: string;
}

export interface NodePart extends PartBase {
	kind: 'node';
	label: string;
	/** The property holding the stable key. */
	key: string;
}

export interface RelPart extends PartBase {
	kind: 'rel';
	type: string;
	from: string;
	to: string;
}

export type PackPart = NodePart | RelPart;

export interface PackManifest {
	format: number;
	name: string;
	title: string;
	description: string;
	/** True for hand-made sample content that a pipeline build will replace. */
	placeholder: boolean;
	built: string;
	licence: string;
	sources: PackSource[];
	nodes: number;
	relationships: number;
	bytes: number;
	/** Hash over the parts' hashes: the pack's identity. */
	sha256: string;
	parts: PackPart[];
}

/** Quote a label, type or property name for use in Cypher text. */
export function ident(name: string): string {
	return '`' + name.replaceAll('`', '``') + '`';
}

/** The uniqueness constraint a node part needs before rows merge on its key. */
export function constraintStatement(part: NodePart): string {
	return `CREATE CONSTRAINT IF NOT EXISTS FOR (n:${ident(part.label)}) REQUIRE n.${ident(part.key)} IS UNIQUE`;
}

/**
 * The statement that loads one batch of a part (binds `$rows`). Nodes merge on
 * their key so a reload is idempotent. Relationships have no key to merge on,
 * so a relationship part must only ever be loaded once per store.
 */
export function loadStatement(part: PackPart): string {
	if (part.kind === 'node') {
		const key = ident(part.key);
		return `UNWIND $rows AS row MERGE (n:${ident(part.label)} {${key}: row.${key}}) SET n = row`;
	}
	return (
		`UNWIND $rows AS row MATCH (a:${ident(part.from)} {key: row.a}) MATCH (b:${ident(part.to)} {key: row.b}) ` +
		`CREATE (a)-[r:${ident(part.type)}]->(b) SET r = row.p`
	);
}

/** Node parts first: relationship parts match their endpoints by key. */
export function loadOrder(parts: PackPart[]): PackPart[] {
	return [...parts.filter((p) => p.kind === 'node'), ...parts.filter((p) => p.kind === 'rel')];
}

export function checkManifest(value: unknown): PackManifest {
	const m = value as Partial<PackManifest> | null;
	if (!m || m.format !== PACK_FORMAT || !Array.isArray(m.parts) || typeof m.name !== 'string') {
		throw new Error(`not a format-${PACK_FORMAT} pack manifest`);
	}
	if (typeof m.licence !== 'string' || !Array.isArray(m.sources) || m.sources.length === 0) {
		throw new Error(`pack ${m.name} does not state its licence and sources`);
	}
	return m as PackManifest;
}
