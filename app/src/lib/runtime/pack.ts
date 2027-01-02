// Pack format 1: how a graph reaches a store as static files.
//
// A pack is a directory with a `manifest.json` and one JSON Lines part per node
// label and per (from label, relationship type, to label). Nodes carry a stable
// `key`; relationships name their endpoints by key. It is the same shape the
// spatially-relate web app uses, so the two loaders can converge.
//
// This module has no engine or browser dependency: the worker host loads packs
// with it and the offline builders can check their output against it.

import { licenceString, type LicenceEntry } from '../packs/licence';
import { isInside } from '../packs/verified';

export const PACK_FORMAT = 1;

export interface PackSource extends LicenceEntry {
	name: string;
	url: string;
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

export interface PackManifest extends LicenceEntry {
	format: number;
	name: string;
	title: string;
	description: string;
	/** True for hand-made sample content that a pipeline build will replace. */
	placeholder: boolean;
	built: string;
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
 * so a relationship part must only ever be loaded once per store. `parts` says
 * which property holds the key of each endpoint's label.
 */
export function loadStatement(part: PackPart, parts: PackPart[]): string {
	if (part.kind === 'node') {
		const key = ident(part.key);
		return `UNWIND $rows AS row MERGE (n:${ident(part.label)} {${key}: row.${key}}) SET n = row`;
	}
	const key = (label: string) => ident(parts.find((p): p is NodePart => p.kind === 'node' && p.label === label)?.key ?? 'key');
	return (
		`UNWIND $rows AS row MATCH (a:${ident(part.from)} {${key(part.from)}: row.a}) MATCH (b:${ident(part.to)} {${key(part.to)}: row.b}) ` +
		`CREATE (a)-[r:${ident(part.type)}]->(b) SET r = row.p`
	);
}

/** Node parts first: relationship parts match their endpoints by key. */
export function loadOrder(parts: PackPart[]): PackPart[] {
	return [...parts.filter((p) => p.kind === 'node'), ...parts.filter((p) => p.kind === 'rel')];
}

/** The text whose SHA-256 is the manifest's `sha256`. */
export const identityText = (parts: PackPart[]): string => parts.map((p) => `${p.file}:${p.sha256}`).join('\n');

/** Unknown names still reach the label, which tells the reader to check the terms. */
function statesLicence(entry: unknown): boolean {
	return typeof entry === 'object' && entry !== null && !!licenceString(entry as LicenceEntry)?.trim();
}

/** Reports for shipped bundles keep the pack's sources and terms, without its files. */
export function bundleCredits(value: unknown, name: string) {
	const pack = value as Partial<PackManifest> | undefined;
	if (pack?.name !== name || !statesLicence(pack) || !Array.isArray(pack.sources) || !pack.sources.length || !pack.sources.every(statesLicence)) {
		throw new Error(`the report does not state the licence and sources for ${name}`);
	}
	return pack;
}

export function checkManifest(value: unknown): PackManifest {
	const m = value as Partial<PackManifest> | null;
	if (!m || m.format !== PACK_FORMAT || !Array.isArray(m.parts) || typeof m.name !== 'string') {
		throw new Error(`not a format-${PACK_FORMAT} pack manifest`);
	}
	if (!statesLicence(m) || !Array.isArray(m.sources) || m.sources.length === 0 || !m.sources.every(statesLicence)) {
		throw new Error(`pack ${m.name} does not state its licence and sources`);
	}
	const labels = new Set(m.parts.map((p) => p.kind === 'node' && p.label));
	for (const part of m.parts) {
		// Everything loads from the app's own origin, whatever a manifest says.
		if (!isInside(part.file)) throw new Error(`pack ${m.name}: "${part.file}" is outside the pack's directory`);
		if (part.kind === 'rel' && !(labels.has(part.from) && labels.has(part.to))) {
			throw new Error(`pack ${m.name}: ${part.file} links labels the pack has no nodes for`);
		}
	}
	for (const [kind, stated] of [['node', m.nodes], ['rel', m.relationships]] as const) {
		const total = m.parts.reduce((n, p) => n + (p.kind === kind ? p.count : 0), 0);
		if (total !== stated) throw new Error(`pack ${m.name}: its ${kind} parts hold ${total} rows, the manifest says ${stated}`);
	}
	return m as PackManifest;
}
