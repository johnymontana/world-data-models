// The WebAssembly module under Node, against the golden files and against the
// native build, byte for byte; then bad input, which must never make it trap.
//
//   cargo build -p wdm-inundation --release --target wasm32-unknown-unknown
//   node --test crates/wdm-inundation/js/wdm-inundation.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { nativeLine, readGolden, sameBytes } from "./golden.mjs";
import { InundationError, instantiate } from "./wdm-inundation.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const wasm = await WebAssembly.compile(
  readFileSync(process.env.WDM_INUNDATION_WASM ?? join(repo, "target/wasm32-unknown-unknown/release/wdm_inundation.wasm")),
);
const golden = (name) => readFileSync(join(repo, "validation/inundation/golden", name));
const grids = ["made-up.bin", "random.bin", "real.bin"].flatMap((name) => readGolden(golden(name)));
const bounds = { firstLatitude: 1, lastLatitude: 0, longitudeSpan: 1 };
const small = { rows: 1, cols: 3, elevation: Float32Array.of(0, 1, 2), sea: Uint8Array.of(1, 0, 0), neighbours: 4 };

test("the golden files are the ones the index describes", () => {
  const { files } = JSON.parse(golden("index.json"));
  assert.equal(files.length, 4);
  for (const { file, sha256 } of files) assert.equal(createHash("sha256").update(golden(file)).digest("hex"), sha256, file);
});

test("levels equal the reference, and every answer the native build, byte for byte", async () => {
  const inundation = await instantiate(wasm);
  const lines = [];
  for (const grid of grids) {
    for (const neighbours of [4, 8]) {
      const model = inundation.connect({ ...grid, neighbours });
      const levels = model.levels();
      // validation/check.mjs recognises the count, but not the byte comparison.
      const different = levels.filter((level, i) => !Object.is(level, grid.levels[neighbours][i])).length;
      // tolerance inundation/levels: 0
      assert.equal(different, 0, `${grid.name}, ${neighbours}`);
      assert.ok(sameBytes(levels, grid.levels[neighbours]), `${grid.name}, ${neighbours}`);
      // tolerance inundation/missing-land-cells: 0
      assert.equal(model.missingLandCells, grid.missingLandCells);
      const at = [...grid.seaLevels];
      const wrong = at.filter((s, bit) => levels.some((level, i) => level <= s !== Boolean((grid.sets[neighbours][i] >> bit) & 1)));
      // tolerance inundation/flooded-cells: 0
      assert.equal(wrong.length, 0, `${grid.name}, ${neighbours}, sea levels ${wrong}`);
      lines.push(nativeLine(grid, neighbours, { levels, depths: at.map((s) => model.depth(s)), flooded: at.map((s) => model.flooded(s, grid.bounds)) }));
      model.free();
    }
  }
  const native = golden("native.txt").toString().split("\n").filter((line) => line && !line.startsWith("#"));
  assert.equal(lines.length, 504);
  assert.deepEqual(lines, native);
});

test("bad input gives a named error, no result and no trap, and the module goes on working", async () => {
  const inundation = await instantiate(wasm);
  const fails = (code, fn) => assert.throws(fn, (e) => e instanceof InundationError && e.code === code && e.message.length > 20, code);
  const connect = (change) => () => inundation.connect({ ...small, ...change });
  for (const [rows, cols] of [[0, 0], [0, 3], [3, 0], [-1, 3], [1.5, 2], [NaN, 3], [undefined, 3]]) fails("empty-grid", connect({ rows, cols }));
  fails("wrong-length", connect({ elevation: new Float32Array(2) }));
  fails("wrong-length", connect({ noData: new Uint8Array(4) }));
  fails("wrong-length", connect({ sea: new Uint8Array(0) }));
  fails("wrong-length", connect({ sea: undefined }));
  fails("wrong-length", connect({ elevation: undefined }));
  for (const bad of [NaN, Infinity, -Infinity]) fails("not-finite", connect({ elevation: Float32Array.of(0, 1, bad) }));
  fails("no-sea", connect({ sea: new Uint8Array(3) }));
  fails("no-sea", connect({ sea: new Uint8Array(3), noData: new Uint8Array(3).fill(1) }));
  for (const neighbours of [undefined, 0, 6, "8"]) fails("bad-neighbours", connect({ neighbours }));
  fails("too-large", connect({ rows: 2 ** 20, cols: 2 ** 20 }));
  const model = inundation.connect(small);
  for (const level of [NaN, Infinity, undefined]) {
    fails("bad-level", () => model.flooded(level, bounds));
    fails("bad-level", () => model.depth(level));
  }
  fails("bad-bounds", () => model.flooded(1, { ...bounds, firstLatitude: 95 }));
  fails("bad-bounds", () => model.flooded(1, {}));
  assert.deepEqual([...model.levels()], [0, 1, 2]);
  assert.equal(model.flooded(1, bounds).landCells, 1);
  model.free();
  model.free();
  assert.throws(() => model.levels(), /freed/);
});

test("a grid that does not fit in the module's memory is refused, not a trap", async () => {
  const inundation = await instantiate(wasm);
  // 4 bytes of elevation a cell would be 8 GB, which 32 bits cannot address.
  assert.throws(() => inundation._checked(inundation.exports.wdm_inundation_grid_new(2 ** 16, 2 ** 15)), { code: "too-large" });
  assert.deepEqual([...inundation.connect(small).levels()], [0, 1, 2]);
});

test("the grid fits but its levels do not, and the module goes on working", async () => {
  const inundation = await instantiate(wasm);
  const x = inundation.exports;
  const grid = inundation._checked(x.wdm_inundation_grid_new(1024, 1024));
  // All sea, so the queues would need no storage.
  new Uint8Array(x.memory.buffer, x.wdm_inundation_grid_sea(grid) >>> 0, 1024 * 1024).fill(1);
  // Reserve address space without touching those pages. Leave 1 MiB for the
  // allocator. Even with the 1 MiB mask it frees, the 4 MiB of levels cannot fit.
  const page = 64 * 1024;
  x.memory.grow((2 ** 32 - 1024 * 1024 - inundation.memoryBytes) / page);
  assert.throws(() => inundation._checked(x.wdm_inundation_connect(grid, 8)), { name: "InundationError", code: "too-large" });
  assert.equal(inundation.queueRuns, 1);
  const model = inundation.connect(small);
  assert.deepEqual([...model.levels()], [0, 1, 2]);
  model.free();
});

test("a new sea level does not run the queue again, and freed memory is used again", async () => {
  const inundation = await instantiate(wasm);
  const grid = grids.at(-1);
  const model = inundation.connect({ ...grid, neighbours: 8 });
  assert.equal(inundation.queueRuns, 1);
  for (let s = 0; s < 5; s += 0.1) {
    model.flooded(s, grid.bounds);
    model.depth(s);
  }
  assert.equal(inundation.queueRuns, 1);
  model.free();
  const before = inundation.memoryBytes;
  for (let i = 0; i < 20; i += 1) inundation.connect({ ...grid, neighbours: 4 }).free();
  assert.equal(inundation.queueRuns, 21);
  assert.equal(inundation.memoryBytes, before);
});
