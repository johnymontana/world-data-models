//! The reference files in `validation/inundation/golden`, and random numbers.
#![allow(dead_code)]

use std::path::PathBuf;
use wdm_inundation::{Bounds, Connected, Grid, Neighbours};

pub const BOTH: [Neighbours; 2] = [Neighbours::Four, Neighbours::Eight];

pub fn validation(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../validation/inundation")
        .join(path)
}

/// One grid of a golden file; the format is in `validation/inundation/README.md`.
pub struct Golden {
    pub name: String,
    pub rows: usize,
    pub cols: usize,
    pub missing_land_cells: usize,
    pub bounds: Bounds,
    pub elevation: Vec<f32>,
    pub no_data: Vec<u8>,
    pub sea: Vec<u8>,
    /// With 4 and with 8 neighbours.
    pub levels: [Vec<f32>; 2],
    pub sea_levels: Vec<f64>,
    /// Bit `i`: under water at `sea_levels[i]`.
    pub sets: [Vec<u16>; 2],
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, n: usize) -> &'a [u8] {
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        head
    }
    fn many<const N: usize, T>(&mut self, n: usize, read: fn([u8; N]) -> T) -> Vec<T> {
        let (chunks, _) = self.bytes(n * N).as_chunks();
        chunks.iter().map(|&b| read(b)).collect()
    }
    fn size(&mut self) -> usize {
        self.many(1, u32::from_le_bytes)[0] as usize
    }
}

impl Golden {
    pub fn load(file: &str) -> Vec<Golden> {
        let path = validation("golden").join(file);
        let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let mut r = Reader(&bytes);
        let mut all = Vec::new();
        while !r.0.is_empty() {
            assert_eq!(r.bytes(4), b"WDMI");
            let length = r.size();
            let name = String::from_utf8(r.bytes(length).to_vec()).unwrap();
            let (rows, cols, missing_land_cells, count) = (r.size(), r.size(), r.size(), r.size());
            let bounds = r.many(3, f64::from_le_bytes);
            let n = rows * cols;
            all.push(Golden {
                name,
                rows,
                cols,
                missing_land_cells,
                bounds: Bounds {
                    first_latitude: bounds[0],
                    last_latitude: bounds[1],
                    longitude_span: bounds[2],
                },
                elevation: r.many(n, f32::from_le_bytes),
                no_data: r.bytes(n).to_vec(),
                sea: r.bytes(n).to_vec(),
                levels: [r.many(n, f32::from_le_bytes), r.many(n, f32::from_le_bytes)],
                sea_levels: r.many(count, f64::from_le_bytes),
                sets: [r.many(n, u16::from_le_bytes), r.many(n, u16::from_le_bytes)],
            });
        }
        all
    }

    pub fn grid(&self) -> Grid {
        Grid::new(
            self.rows,
            self.cols,
            self.elevation.clone(),
            self.no_data.clone(),
            self.sea.clone(),
        )
        .unwrap()
    }

    pub fn connect(&self, neighbours: Neighbours) -> Connected {
        self.grid().connect(neighbours).unwrap()
    }
}

/// The FNV-1a hash, 32 bits: `js/golden.mjs` has the same.
pub fn fnv(bytes: impl IntoIterator<Item = u8>) -> u32 {
    bytes.into_iter().fold(0x811c_9dc5, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    })
}

/// A small generator (PCG without its output permutation), for made-up grids.
pub struct Random(pub u64);

impl Random {
    pub fn below(&mut self, n: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((self.0 >> 33) % n as u64) as usize
    }

    /// Made-up elevations (half of the grids have few heights and so many
    /// ties), missing cells and at least one sea cell: rows, columns, arrays.
    #[allow(clippy::type_complexity)]
    pub fn grid(&mut self) -> (usize, usize, Vec<f32>, Vec<u8>, Vec<u8>) {
        let (rows, cols) = (1 + self.below(20), 1 + self.below(20));
        let n = rows * cols;
        let heights = [8, 4000][self.below(2)];
        let elevation = (0..n)
            .map(|_| self.below(heights) as f32 * 8.0 / heights as f32 - 2.0)
            .collect();
        let missing = [0, 1, 5][self.below(3)];
        let no_data = (0..n).map(|_| u8::from(self.below(20) < missing)).collect();
        let mut sea: Vec<u8> = (0..n).map(|_| u8::from(self.below(20) == 0)).collect();
        sea[self.below(n)] = 1;
        (rows, cols, elevation, no_data, sea)
    }
}
