// Types for golden.mjs.
import type { Flooded, GridBounds } from "./wdm-inundation.mjs";

export interface GoldenGrid {
  name: string;
  rows: number;
  cols: number;
  missingLandCells: number;
  bounds: GridBounds;
  elevation: Float32Array<ArrayBuffer>;
  noData: Uint8Array<ArrayBuffer>;
  sea: Uint8Array<ArrayBuffer>;
  /** By number of neighbours. */
  levels: Record<4 | 8, Float32Array<ArrayBuffer>>;
  seaLevels: Float64Array<ArrayBuffer>;
  /** Bit `i`: under water at `seaLevels[i]`. */
  sets: Record<4 | 8, Uint16Array<ArrayBuffer>>;
}

export declare function readGolden(bytes: Uint8Array): GoldenGrid[];
export declare function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean;
export declare function fnv(arrays: Iterable<ArrayBufferView>): string;
export declare function nativeLine(grid: GoldenGrid, neighbours: 4 | 8, answers: { levels: Float32Array; depths: Float32Array[]; flooded: Flooded[] }): string;
