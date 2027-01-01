#!/usr/bin/env node
// Open app/static/bundles/knowledge.rl with the app's own engine, read-only,
// and ask it what the app and its features will ask.
//
//   (cd app && npm ci)
//   node pipeline/knowledge/check-bundle.mjs

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BUNDLE, PACK_DIR, entriesOf, readTree, repoRoot } from './tree.mjs';

const engine = join(repoRoot, 'app', 'node_modules', '@relate', 'relate-wasm');
const relate = await import(pathToFileURL(join(engine, 'relate.js')));
await relate.default({ module_or_path: readFileSync(join(engine, 'relate_bg.wasm')) });

const bytes = readFileSync(join(repoRoot, BUNDLE));
const report = JSON.parse(readFileSync(join(repoRoot, BUNDLE.replace(/\.rl$/, '.json')), 'utf8'));
const manifest = JSON.parse(readFileSync(join(repoRoot, PACK_DIR, 'manifest.json'), 'utf8'));
const entries = entriesOf(readTree(), repoRoot);
const db = relate.RelateDb.openBundle(bytes);
const rows = (statement, params = {}) => {
	const raw = db.execute(statement, JSON.stringify(params));
	const envelope = typeof raw === 'string' ? JSON.parse(raw) : raw;
	if (envelope.error) throw new Error(JSON.stringify(envelope.error));
	return envelope.rows;
};

let failed = false;
function check(name, fn) {
	try {
		const detail = fn();
		console.log(`pass  ${name}${detail ? `: ${detail}` : ''}`);
	} catch (error) {
		failed = true;
		console.log(`FAIL  ${name}: ${error.message}`);
	}
}
const expect = (ok, message) => {
	if (!ok) throw new Error(message);
};

check('the bundle matches its report, and the report names the committed pack', () => {
	expect(createHash('sha256').update(bytes).digest('hex') === report.sha256, 'the checksum differs');
	expect(report.pack.sha256 === manifest.sha256, 'built from another pack');
});
check('it holds every entry and relationship', () => {
	const nodes = rows('MATCH (n) RETURN count(n) AS n')[0].n;
	const relationships = rows('MATCH ()-[r]->() RETURN count(r) AS n')[0].n;
	expect(nodes === entries.length && nodes === manifest.nodes && relationships === manifest.relationships, `${nodes} nodes, ${relationships} relationships`);
	return `${nodes} nodes, ${relationships} relationships`;
});
check('it refuses a write', () => {
	let refused = '';
	try {
		rows('CREATE (:Probe)');
	} catch (error) {
		refused = error.message;
	}
	expect(refused, 'a write was accepted');
});
check('what the app queries today still answers', () => {
	const codes = rows('MATCH (s:Scenario)-[:IN_SET]->(:ScenarioSet {key: "cmip7-scenariomip"}) RETURN s.code AS code ORDER BY code').map((row) => row.code).join();
	expect(codes === 'H,HL,L,LN,M,ML,VL', codes);
	const models = rows('MATCH (v:Variable)<-[:TAKES]-(m:Model)-[:COMPUTES]->(:Variable {key: "gmst"}) MATCH (m)-[:DESCRIBED_IN]->(s:Source) RETURN DISTINCT m.key AS key ORDER BY key').map((row) => row.key).join();
	expect(models === 'fair,two-layer-ebm', models);
	expect(rows('MATCH (:ScenarioSet)-[:SUCCEEDS]->(s:ScenarioSet) RETURN s.key AS key')[0].key === 'ssp-rcp', 'SUCCEEDS');
});
check('every claim reaches a source with a label and a place in it', () => {
	const found = rows('MATCH (c:Claim)-[r:SUPPORTED_BY]->(s:Source) WHERE s.kind_label IS NOT NULL AND r.locator <> "" RETURN count(DISTINCT c) AS n')[0].n;
	expect(found === entries.filter((entry) => entry.type === 'Claim').length, `${found} claims`);
	return `${found} claims`;
});
check('an assessed value comes with the evidence beside it', () => {
	const found = rows('MATCH (a:Claim {key: "ar6-ecs"})<-[r:SUPPORTS|CONTRASTS_WITH]-(c:Claim) RETURN a.quantity_text AS value, type(r) AS rel, c.key AS claim ORDER BY claim');
	const beside = entries.filter((entry) => entry.type === 'Claim' && [...(entry.supports ?? []), ...(entry.contrasts_with ?? [])].includes('ar6-ecs')).map((entry) => entry.id);
	expect(beside.length > 0 && found.map((row) => row.claim).join() === beside.sort().join() && found[0].value.startsWith('3 °C'), JSON.stringify(found));
	return found.map((row) => `${row.claim} ${row.rel}`).join(', ');
});
check('every experiment reaches its question, a model and the sources of its claims', () => {
	const found = rows('MATCH (e:Experiment)-[:ADDRESSES]->(:OpenQuestion) MATCH (e)-[:USES]->(:Model) MATCH (e)-[:SHOWS]->(c:Claim)-[:SUPPORTED_BY]->(:Source) RETURN e.key AS key, count(DISTINCT c) AS claims ORDER BY key');
	const experiments = entries.filter((entry) => entry.type === 'Experiment');
	expect(experiments.length > 0 && found.map((row) => `${row.key} ${row.claims}`).join() === experiments.map((entry) => `${entry.id} ${entry.shows.length}`).sort().join(), JSON.stringify(found));
	return `${found.length} experiments`;
});
db.free();
process.exitCode = failed ? 1 : 0;
