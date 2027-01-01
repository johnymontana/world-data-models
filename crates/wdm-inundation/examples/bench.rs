//! Time and peak memory of the native build on made-up terrain, the same as
//! `js/terrain.mjs` makes. One process per case, as the peak is the process's.
//!
//! ```sh
//! cargo run --release -p wdm-inundation --example bench -- coast 4096 8 5
//! ```
//!
//! Arguments: terrain (coast, flat, rough), cells on a side, neighbours, runs.

use std::time::Instant;
use wdm_inundation::{Bounds, Grid, Neighbours};

fn noise(x: u32, y: u32) -> f64 {
    let mut h = x.wrapping_mul(0x27d4_eb2d) ^ y.wrapping_mul(0x1656_67b1);
    h = (h ^ h >> 15).wrapping_mul(0x85eb_ca6b);
    h = (h ^ h >> 13).wrapping_mul(0xc2b2_ae35);
    f64::from(h ^ h >> 16) / 4_294_967_296.0
}

fn height(kind: &str, size: u32, row: u32, col: u32) -> f32 {
    if kind == "flat" {
        return 1.0;
    }
    if kind == "rough" {
        return (10.0 * noise(col, row)) as f32;
    }
    let shore = size / 20;
    let mut z = 20.0 * f64::from(col - shore) / f64::from(size) - 4.0;
    let (mut step, mut height) = (256, 8.0);
    while step >= 8 {
        let (x, y) = (col / step, row / step);
        let u = f64::from(col) / f64::from(step) - f64::from(x);
        let v = f64::from(row) / f64::from(step) - f64::from(y);
        let north = noise(x, y) * (1.0 - u) + noise(x + 1, y) * u;
        let south = noise(x, y + 1) * (1.0 - u) + noise(x + 1, y + 1) * u;
        z += height * (north * (1.0 - v) + south * v - 0.5);
        step /= 2;
        height /= 2.0;
    }
    z as f32
}

fn terrain(kind: &str, size: u32) -> Grid {
    let n = (size * size) as usize;
    let (mut elevation, mut sea) = (Vec::with_capacity(n), Vec::with_capacity(n));
    for (row, col) in (0..size).flat_map(|row| (0..size).map(move |col| (row, col))) {
        let at_sea = col < size / 20;
        sea.push(u8::from(at_sea));
        elevation.push(if at_sea {
            0.0
        } else {
            height(kind, size, row, col)
        });
    }
    Grid::new(size as usize, size as usize, elevation, vec![0; n], sea).unwrap()
}

/// Peak resident memory of this process in MiB, where the system tells (Linux).
fn peak() -> Option<f64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|l| l.starts_with("VmHWM"))?;
    Some(line.split_whitespace().nth(1)?.parse::<f64>().ok()? / 1024.0)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize, default: &str| args.get(i).map_or(default.to_string(), String::clone);
    let (kind, size) = (arg(0, "coast"), arg(1, "1024").parse().unwrap());
    let count: u32 = arg(2, "8").parse().unwrap();
    let neighbours = Neighbours::try_from(count).unwrap();
    let bounds = Bounds {
        first_latitude: 33.0,
        last_latitude: 32.0,
        longitude_span: 1.0,
    };
    let (mut connecting, mut flooding, mut first_peak, mut cells) = (vec![], vec![], None, 0);
    for _ in 0..arg(3, "5").parse().unwrap() {
        let grid = terrain(&kind, size);
        let start = Instant::now();
        let connected = grid.connect(neighbours).unwrap();
        connecting.push(start.elapsed().as_secs_f64() * 1e3);
        first_peak = first_peak.or_else(peak);
        let start = Instant::now();
        cells = connected.flooded(1.0, &bounds).unwrap().land_cells;
        flooding.push(start.elapsed().as_secs_f64() * 1e3);
    }
    let middle = |times: &mut Vec<f64>| {
        times.sort_by(f64::total_cmp);
        (times[times.len() / 2], times[0], times[times.len() - 1])
    };
    let (median, least, most) = middle(&mut connecting);
    println!(
        "{kind} {size}x{size}, {count} neighbours: connect {median:.0} ms ({least:.0} to {most:.0}), \
         flooded {:.1} ms, peak {:.0} MiB, {cells} land cells at 1",
        middle(&mut flooding).0,
        first_peak.unwrap_or(f64::NAN),
    );
}
