// The C interface counts f64 words except for the UTF-8 error message.
export const ABI_VERSION = 1;

const decoder = new TextDecoder();

/** Compile and instantiate from bytes, a module, a Response or a promise of one. */
export async function instantiate(source) {
  source = await source;
  if (typeof Response !== "undefined" && source instanceof Response) source = await source.arrayBuffer();
  const result = await WebAssembly.instantiate(source, {});
  const x = (result.instance ?? result).exports;
  const version = x.wdm_sd_abi_version();
  if (version !== ABI_VERSION) throw new Error(`wdm-sd: module has interface version ${version}, wrapper expects ${ABI_VERSION}`);

  return {
    /** One row of registers per time, including both endpoints. The caller owns the copy. */
    run(program) {
      if (!(program instanceof Float64Array)) throw new TypeError("wdm-sd: expected a Float64Array");
      const length = program.length;
      if (length > 0xffffffff) throw new RangeError("wdm-sd: program too long");
      const pointer = x.wdm_sd_alloc(length);
      if (!pointer) throw new RangeError("wdm-sd: empty or oversized program");
      let output;
      try {
        new Float64Array(x.memory.buffer, pointer, length).set(program);
        output = x.wdm_sd_run(pointer, length);
        // A run can grow memory. Get fresh views after it returns.
        if (!output) {
          const bytes = new Uint8Array(x.memory.buffer, x.wdm_sd_last_error_ptr(), x.wdm_sd_last_error_len());
          throw new Error(`wdm-sd: ${decoder.decode(bytes)}`);
        }
        return new Float64Array(x.memory.buffer, x.wdm_sd_output_ptr(output), x.wdm_sd_output_len(output)).slice();
      } finally {
        if (output) x.wdm_sd_output_free(output);
        x.wdm_sd_free(pointer, length);
      }
    },
  };
}
