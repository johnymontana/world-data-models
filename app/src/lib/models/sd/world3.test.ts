import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { instantiate } from '../../../../../crates/wdm-sd/js/wdm-sd.mjs';
import { compile } from './compiler';
import { readGraph } from './testing';

const graph = readGraph();
const wasm = readFileSync('src/lib/models/wasm/wdm-sd.wasm');
const runs: [string, Record<string, number>][] = [
	['standard', {}],
	['double-nri', { nri: 2e12 }]
];

test.each(runs)('World3 agrees with PyWorld3 1.1 at every step of %s', async (run, levers) => {
	const { names, program } = compile(graph, levers);
	const sd = await instantiate(wasm);
	const output = sd.run(program);
	const lines = readFileSync(`../validation/world3/${run}.csv`, 'utf8').trimEnd().split(/\r?\n/);
	const [time, ...columns] = lines.shift()!.split(',');
	expect(time).toBe('time');
	expect(graph.model).toMatchObject({ version: '1974', start: 1900, stop: 2100, step: 0.5, method: 'Euler' });
	expect(lines).toHaveLength(401);
	expect(output).toHaveLength(401 * names.length);
	expect(columns).toHaveLength(66);
	expect(new Set(columns).size).toBe(66);
	const stocks = graph.variables.filter((v) => v.kind === 'stock').map((v) => v.name);
	expect(stocks).toHaveLength(29);
	expect(columns).toEqual(expect.arrayContaining([...stocks, 'nrfr', 'iopc', 'fpc', 'pop', 'ppolx']));
	const indices = columns.map((name) => {
		const id = names.indexOf(name);
		if (id === -1) throw new Error(`Missing World3 series ${name}`);
		return id;
	});

	let worst = 0;
	let where = '';
	for (const [i, line] of lines.entries()) {
		const year = graph.model.start + i * graph.model.step;
		const row = line.split(',');
		if (Number(row[0]) !== year || row.length !== 1 + columns.length) throw new Error(`Bad reference row for ${year}`);
		for (const [j, id] of indices.entries()) {
			const expected = Number(row[j + 1]);
			const got = output[i * names.length + id]!;
			if (!row[j + 1]!.trim() || !Number.isFinite(expected) || !Number.isFinite(got)) {
				throw new Error(`Invalid ${columns[j]} at ${year}`);
			}
			if (expected === 0) {
				// tolerance world3/pyworld3: 0
				expect(Math.abs(got), `${columns[j]} at ${year}`).toBe(0);
			} else {
				const error = Math.abs(got - expected) / Math.abs(expected);
				if (error > worst) {
					worst = error;
					where = `${columns[j]} at ${year}: got ${got}, expected ${expected}`;
				}
			}
		}
	}
	// tolerance world3/pyworld3: 1e-10
	expect(worst, where).toBeLessThanOrEqual(1e-10);
});

// The native runner's input and output are little-endian on every host.
function littleEndian(values: Float64Array): Buffer {
	const bytes = Buffer.alloc(values.byteLength);
	for (const [i, value] of values.entries()) bytes.writeDoubleLE(value, 8 * i);
	return bytes;
}

// With a cold native build, this took 1.361 s idle and 30.317 s under load.
// One-minute loads at suite start were 1.12 and 25.02 with 32 busy loops in the same session for the latter.
test('native and WebAssembly agree bit for bit on every World3 register in the standard run', async () => {
	const { program } = compile(graph);
	const sd = await instantiate(wasm);
	const expected = littleEndian(sd.run(program));
	const native = promisify(execFile)('cargo', ['run', '--quiet', '--locked', '-p', 'wdm-sd', '--example', 'sd_run'], {
		cwd: '..', encoding: 'buffer', maxBuffer: expected.byteLength + 1024
	});
	native.child.stdin!.end(littleEndian(program));
	const { stdout } = await native;
	expect(stdout.equals(expected)).toBe(true);
}, 100_000);

test('a missing World3 influence names the equation and its missing input', () => {
	const edges = graph.edges.filter((e) => !(e.type === 'INFLUENCES' && e.from === 'world3/p1' && e.to === 'world3/pop'));
	expect(edges).toHaveLength(graph.edges.length - 1);
	expect(() => compile({ ...graph, edges })).toThrow('pop: missing INFLUENCES for p1');
});
