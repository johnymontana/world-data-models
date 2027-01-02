// Test-only independent route from the committed JSON Lines to the compiler.
// The app reads the same records through the store host and VerifiedPack.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkManifest } from '../../runtime/pack';
import type { SystemEdge, SystemGraph, SystemModel, SystemVariable } from './types';

export const packDirectory = join(process.cwd(), 'static/packs/systems-world3');

export function readGraph(): SystemGraph {
	const read = (file: string) => readFileSync(join(packDirectory, file), 'utf8');
	const manifest = checkManifest(JSON.parse(read('manifest.json')));
	const models: SystemModel[] = [];
	const variables: SystemVariable[] = [];
	const edges: SystemEdge[] = [];
	for (const part of manifest.parts) {
		const rows = read(part.file).trimEnd().split('\n').map((line) => JSON.parse(line));
		if (rows.length !== part.count) throw new Error(`Wrong row count in ${part.file}`);
		if (part.kind === 'rel') {
			for (const { a, b } of rows) edges.push({ from: a, to: b, type: part.type as SystemEdge['type'] });
		} else if (part.label === 'SystemModel') models.push(...rows);
		else if (part.label === 'SystemVariable') variables.push(...rows);
		else throw new Error(`Unexpected label in ${part.file}`);
	}
	if (models.length !== 1) throw new Error('Expected one model in the pack');
	return { model: models[0]!, variables, edges };
}
