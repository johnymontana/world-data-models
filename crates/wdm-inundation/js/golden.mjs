// The golden files of validation/inundation for JavaScript, in Node and in a
// browser. The format is in validation/inundation/README.md.

/** Every grid of a golden file. */
export function readGolden(bytes) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const view = new DataView(buffer);
  const grids = [];
  let at = 0;
  const take = (Type, length) => {
    const array = new Type(buffer.slice(at, at + length * Type.BYTES_PER_ELEMENT));
    at += array.byteLength;
    return array;
  };
  while (at < buffer.byteLength) {
    const head = new TextDecoder().decode(take(Uint8Array, 4));
    if (head !== "WDMI") throw new Error(`not a golden grid at byte ${at - 4}`);
    const length = view.getUint32(at, true);
    at += 4;
    const name = new TextDecoder().decode(take(Uint8Array, length));
    const [rows, cols, missingLandCells, count] = take(Uint32Array, 4);
    const [firstLatitude, lastLatitude, longitudeSpan] = take(Float64Array, 3);
    const n = rows * cols;
    grids.push({
      name,
      rows,
      cols,
      missingLandCells,
      bounds: { firstLatitude, lastLatitude, longitudeSpan },
      elevation: take(Float32Array, n),
      noData: take(Uint8Array, n),
      sea: take(Uint8Array, n),
      levels: { 4: take(Float32Array, n), 8: take(Float32Array, n) },
      seaLevels: take(Float64Array, count),
      sets: { 4: take(Uint16Array, n), 8: take(Uint16Array, n) },
    });
  }
  return grids;
}

const bytesOf = (array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

/** Whether two typed arrays hold the same bytes, which tells -0 from 0 and NaN from NaN. */
export function sameBytes(a, b) {
  const [x, y] = [bytesOf(a), bytesOf(b)];
  return x.length === y.length && x.every((value, i) => value === y[i]);
}

/** FNV-1a, 32 bits, as eight hexadecimal digits; tests/common/mod.rs has the same. */
export function fnv(arrays) {
  let hash = 0x811c9dc5;
  for (const array of arrays) for (const byte of bytesOf(array)) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** One line of native.txt, from what a build answers for a grid. */
export const nativeLine = (grid, neighbours, { levels, depths, flooded }) =>
  [grid.name, neighbours, fnv([levels]), fnv(depths), fnv(flooded.map((f) => Float64Array.of(f.landCells, f.area)))].join("\t");
