// JavaScript wrapper around the C interface of the wdm-inundation WebAssembly
// module (see src/ffi.rs). Works in browsers, web workers and Node 22+. No
// build step and no dependencies. Types are in wdm-inundation.d.mts.
//
//   import { instantiate } from "./wdm-inundation.mjs";
//   const inundation = await instantiate(fetch("wdm_inundation.wasm"));
//   const model = inundation.connect({ rows, cols, elevation, noData, sea, neighbours: 8 });
//   const levels = model.levels();        // flooded at s: levels[i] <= s
//   model.flooded(0.5, { firstLatitude: 33, lastLatitude: 32.9, longitudeSpan: 0.1 }).area;
//   model.free();
//
// Arrays returned are copies. A model holds memory in the module until free().

/** Interface version this wrapper was written for. */
export const ABI_VERSION = 1;

const decoder = new TextDecoder();

/** A failure with a stable `code`, such as "no-sea"; the list is in src/lib.rs, `Error::name`. */
export class InundationError extends Error {
  constructor(code, message) {
    super(`wdm-inundation: ${message}`);
    this.name = "InundationError";
    this.code = code;
  }
}

/**
 * Compile and instantiate the module.
 * @param source bytes, a compiled module, a Response, or a promise of one
 */
export async function instantiate(source) {
  source = await source;
  if (typeof Response !== "undefined" && source instanceof Response) source = await source.arrayBuffer();
  const result = await WebAssembly.instantiate(source, {});
  return new Inundation((result.instance ?? result).exports);
}

const isSize = (n) => Number.isInteger(n) && n >= 0;

class Inundation {
  constructor(exports) {
    this.exports = exports;
    const version = exports.wdm_inundation_abi_version();
    if (version !== ABI_VERSION) throw new Error(`wdm-inundation: module has interface version ${version}, wrapper expects ${ABI_VERSION}`);
  }

  /** How often the priority queue has run in this module. */
  get queueRuns() {
    return this.exports.wdm_inundation_queue_runs() >>> 0;
  }

  /** Bytes of memory the module has. It never shrinks, so this is also its peak. */
  get memoryBytes() {
    return this.exports.memory.buffer.byteLength;
  }

  /** The pointer, or the module's last error if it is null. */
  _checked(pointer) {
    if (pointer) return pointer >>> 0;
    const x = this.exports;
    const text = (at, length) => decoder.decode(new Uint8Array(x.memory.buffer, at >>> 0, length));
    throw new InundationError(
      text(x.wdm_inundation_last_error_name_ptr(), x.wdm_inundation_last_error_name_len()),
      text(x.wdm_inundation_last_error_ptr(), x.wdm_inundation_last_error_len()),
    );
  }

  /** Compute the connection level of every cell of a grid. */
  connect({ rows, cols, elevation, noData, sea, neighbours }) {
    if (!isSize(rows) || !isSize(cols)) throw new InundationError("empty-grid", `a grid cannot have ${rows} rows and ${cols} columns`);
    const cells = rows * cols;
    if (cells >= 2 ** 32) throw new InundationError("too-large", `a grid of ${cells} cells is too large`);
    if (cells > 0) {
      for (const [what, array] of Object.entries({ elevation, noData, sea })) {
        if (array === undefined && what === "noData") continue;
        if (array?.length !== cells) throw new InundationError("wrong-length", `${what} has ${array?.length ?? "no"} values for ${cells} cells`);
      }
    }
    if (neighbours !== 4 && neighbours !== 8) throw new InundationError("bad-neighbours", `a cell has 4 or 8 neighbours, not ${neighbours}`);
    const x = this.exports;
    const grid = this._checked(x.wdm_inundation_grid_new(rows, cols));
    const at = (pointer, Type) => new Type(x.memory.buffer, pointer >>> 0, cells);
    at(x.wdm_inundation_grid_elevation(grid), Float32Array).set(elevation);
    if (noData) at(x.wdm_inundation_grid_no_data(grid), Uint8Array).set(noData);
    at(x.wdm_inundation_grid_sea(grid), Uint8Array).set(sea);
    return new Model(this, this._checked(x.wdm_inundation_connect(grid, neighbours)), cells);
  }
}

class Model {
  constructor(inundation, pointer, cells) {
    this._module = inundation;
    this._pointer = pointer;
    this._cells = cells;
    /** Land cells without data; whether they flood is not known. */
    this.missingLandCells = inundation.exports.wdm_inundation_missing_land_cells(pointer) >>> 0;
  }

  _live() {
    if (!this._pointer) throw new Error("wdm-inundation: this model was freed");
    return this._pointer;
  }

  _copy(pointer) {
    return new Float32Array(this._module.exports.memory.buffer, pointer, this._cells).slice();
  }

  /** The connection level of every cell. */
  levels() {
    return this._copy(this._module.exports.wdm_inundation_levels(this._live()) >>> 0);
  }

  /** Land cells under water at a sea level, and their area in m². */
  flooded(seaLevel, { firstLatitude, lastLatitude, longitudeSpan }) {
    const x = this._module.exports;
    const pointer = this._module._checked(x.wdm_inundation_flooded(this._live(), seaLevel, firstLatitude, lastLatitude, longitudeSpan));
    const [landCells, area] = new Float64Array(x.memory.buffer, pointer, 2);
    return { landCells, area };
  }

  /** Depth of the water at a sea level, NaN where there is none or it is not known. */
  depth(seaLevel) {
    return this._copy(this._module._checked(this._module.exports.wdm_inundation_depth(this._live(), seaLevel)));
  }

  /** Give the memory back to the module. */
  free() {
    if (this._pointer) this._module.exports.wdm_inundation_free(this._pointer);
    this._pointer = 0;
  }
}
