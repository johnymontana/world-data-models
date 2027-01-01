// Made-up terrain for measurements, no real place. examples/bench.rs makes the
// same, value for value, so that both builds are timed on the same work.

/** A number from 0 to 1 for a point of a lattice. */
function noise(x, y) {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * A square grid whose first twentieth is sea, at height 0.
 * `coast`: hills of all sizes from 8 to 256 cells, rising inland.
 * `flat`: land of one height. `rough`: a random height in every cell.
 */
export function terrain(kind, size) {
  const elevation = new Float32Array(size * size);
  const sea = new Uint8Array(size * size);
  const shore = Math.floor(size / 20);
  for (let row = 0, i = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1, i += 1) {
      if (col < shore) {
        sea[i] = 1;
        continue;
      }
      let z = 1;
      if (kind === "rough") z = 10 * noise(col, row);
      if (kind === "coast") {
        z = (20 * (col - shore)) / size - 4;
        for (let step = 256, height = 8; step >= 8; step /= 2, height /= 2) {
          const [x, y] = [Math.floor(col / step), Math.floor(row / step)];
          const [u, v] = [col / step - x, row / step - y];
          const north = noise(x, y) * (1 - u) + noise(x + 1, y) * u;
          const south = noise(x, y + 1) * (1 - u) + noise(x + 1, y + 1) * u;
          z += height * (north * (1 - v) + south * v - 0.5);
        }
      }
      elevation[i] = z;
    }
  }
  return { rows: size, cols: size, elevation, sea };
}
