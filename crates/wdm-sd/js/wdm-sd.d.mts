export declare const ABI_VERSION: 1;

export interface Sd {
  /** An independent copy in time-major order with both endpoints included. */
  run(program: Float64Array): Float64Array<ArrayBuffer>;
}

type Source = BufferSource | WebAssembly.Module | Response;
export declare function instantiate(source: Source | Promise<Source>): Promise<Sd>;
