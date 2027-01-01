// Types for wdm-inundation.mjs. Definition, rules and source are in the crate's rustdoc.

type Floats = Float32Array<ArrayBuffer>;

export declare const ABI_VERSION: 1;

export type InundationErrorCode =
  | "empty-grid"
  | "wrong-length"
  | "not-finite"
  | "no-sea"
  | "bad-neighbours"
  | "bad-level"
  | "bad-bounds"
  | "too-large"
  | "null-pointer";

export declare class InundationError extends Error {
  constructor(code: InundationErrorCode, message: string);
  readonly code: InundationErrorCode;
}

/** An elevation grid, row after row, each array with `rows * cols` values. */
export interface ElevationGrid {
  rows: number;
  cols: number;
  /** In the unit, and above the zero, that sea levels are given in. Ignored where `noData` is set. */
  elevation: Float32Array;
  /** Not zero: no elevation here. Land without data blocks the water. Left out: every cell has data. */
  noData?: Uint8Array;
  /** Not zero: sea, where the water comes from. At least one cell. */
  sea: Uint8Array;
  /** 4: cells connect by edges. 8: by corners too, which lets water through a diagonal dike one cell wide. */
  neighbours: 4 | 8;
}

/** Outer edges of a grid in degrees (not the centres of its outer cells). */
export interface GridBounds {
  /** Of the first row's outer edge. */
  firstLatitude: number;
  /** Of the last row's outer edge. */
  lastLatitude: number;
  longitudeSpan: number;
}

/** Land under water. Sea cells are not counted. */
export interface Flooded {
  landCells: number;
  /** m², on the WGS 84 ellipsoid. */
  area: number;
}

export declare class Model {
  private constructor();
  readonly missingLandCells: number;
  /**
   * The lowest sea level at which the sea reaches each cell; a cell is under
   * water where `levels[i] <= seaLevel`. NaN: land without data. Infinity: land
   * the sea never reaches. -Infinity: sea without elevation.
   */
  levels(): Floats;
  flooded(seaLevel: number, bounds: GridBounds): Flooded;
  /** Sea level minus ground where under water, sea included; NaN where dry or unknown. */
  depth(seaLevel: number): Floats;
  /** The model must not be used afterwards. */
  free(): void;
}

export declare class Inundation {
  private constructor();
  readonly queueRuns: number;
  readonly memoryBytes: number;
  /** Throws an `InundationError`. */
  connect(grid: ElevationGrid): Model;
}

export declare function instantiate(source: BufferSource | WebAssembly.Module | Response | Promise<BufferSource | WebAssembly.Module | Response>): Promise<Inundation>;
