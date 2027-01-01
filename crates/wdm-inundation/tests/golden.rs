//! Against the references in `validation/inundation`. No tolerance: levels are
//! heights of the grid, copied, so they must be equal bit for bit.

mod common;
use common::{fnv, validation, Golden, BOTH};
use wdm_inundation::{cell_area, Bounds};

const FILES: [(&str, usize); 3] = [("made-up.bin", 11), ("random.bin", 240), ("real.bin", 1)];

/// scikit-image's reconstruction by erosion, for every cell.
#[test]
fn levels_equal_the_morphological_reconstruction_bit_for_bit() {
    for (file, count) in FILES {
        let grids = Golden::load(file);
        assert_eq!(grids.len(), count);
        for grid in grids {
            for (i, neighbours) in BOTH.into_iter().enumerate() {
                let connected = grid.connect(neighbours);
                let got = connected.levels().iter().map(|l| l.to_bits());
                let want = grid.levels[i].iter().map(|l| l.to_bits());
                assert!(got.eq(want), "{}, {neighbours:?}", grid.name);
                // The same once more, as a count: validation/check.mjs cannot read the line above.
                let wrong = (connected.levels().iter().zip(&grid.levels[i]))
                    .filter(|(got, want)| got.to_bits() != want.to_bits())
                    .count();
                // tolerance inundation/levels: 0
                assert_eq!(wrong, 0, "{}, {neighbours:?}", grid.name);
                // tolerance inundation/missing-land-cells: 0
                assert_eq!(connected.missing_land_cells(), grid.missing_land_cells);
            }
        }
    }
}

/// The components of `scipy.ndimage.label` that hold a sea cell, at ten sea
/// levels per grid, half of them equal to a height of the grid.
#[test]
fn flooded_cells_equal_the_labelled_component_of_the_sea() {
    for (file, _) in FILES {
        for grid in Golden::load(file) {
            assert_eq!(grid.sea_levels.len(), 10);
            for (i, neighbours) in BOTH.into_iter().enumerate() {
                let connected = grid.connect(neighbours);
                for (bit, &sea_level) in grid.sea_levels.iter().enumerate() {
                    let wrong = (connected.levels().iter().zip(&grid.sets[i]))
                        .filter(|(&l, &set)| (f64::from(l) <= sea_level) != (set >> bit & 1 == 1))
                        .count();
                    // tolerance inundation/flooded-cells: 0
                    assert_eq!(wrong, 0, "{}, {neighbours:?}, {sea_level}", grid.name);
                }
            }
        }
    }
}

#[test]
fn the_diagonal_gap_floods_with_eight_neighbours_and_not_with_four() {
    let grids = Golden::load("made-up.bin");
    let grid = grids.iter().find(|g| g.name == "diagonal-gap").unwrap();
    // The dike is 5 high, the land on both sides 0.5; the sea is in the first corner.
    let inside = 80;
    let levels = BOTH.map(|n| grid.connect(n).levels()[inside]);
    // tolerance inundation/by-hand: 0
    assert_eq!(levels, [5.0, 0.5]);
}

/// PROJ's equal-area projection and GeographicLib's polygons (1e-7 apart at most).
#[test]
fn areas_agree_with_two_ellipsoidal_calculations() {
    let text = std::fs::read_to_string(validation("golden/areas.txt")).unwrap();
    let mut worst = 0.0_f64;
    let lines = text.lines().filter(|l| !l.starts_with('#'));
    for line in lines.clone() {
        let v: Vec<f64> = line.split('\t').map(|v| v.parse().unwrap()).collect();
        // Rows from north to south and from south to north, one cell and many.
        for (first_latitude, last_latitude) in [(v[1], v[0]), (v[0], v[1])] {
            let bounds = Bounds {
                first_latitude,
                last_latitude,
                longitude_span: v[2],
            };
            for (rows, cols) in [(1, 1), (1800, 2700)] {
                let area: f64 = (0..rows)
                    .map(|row| cols as f64 * cell_area(&bounds, rows, cols, row))
                    .sum();
                for want in &v[3..] {
                    worst = worst.max((area / want - 1.0).abs());
                }
            }
        }
    }
    println!("largest relative difference in area: {worst:e}");
    assert_eq!(lines.count(), 6);
    // tolerance inundation/area-proj: 1e-6
    // tolerance inundation/area-geographiclib: 1e-6
    assert!(worst < 1e-6);
}

/// `native.txt` holds hashes of everything the native build answers for every
/// golden grid. The tests of the WebAssembly module under Node and in Chromium
/// compare with the same file. `UPDATE_NATIVE=1` writes it.
#[test]
fn answers_hash_to_the_committed_file() {
    let mut text = String::from(
        "# Hashes of the native build's answers, written by crates/wdm-inundation/tests/golden.rs\n\
         # grid, neighbours, levels, depth at ten sea levels, flooded land cells and area at the same\n",
    );
    for (file, _) in FILES {
        for grid in Golden::load(file) {
            for (count, neighbours) in [4, 8].into_iter().zip(BOTH) {
                let connected = grid.connect(neighbours);
                let (mut depths, mut flooded, mut depth) = (Vec::new(), Vec::new(), Vec::new());
                for &sea_level in &grid.sea_levels {
                    connected.depth(sea_level, &mut depth).unwrap();
                    depths.extend(depth.iter().flat_map(|d| d.to_le_bytes()));
                    let answer = connected.flooded(sea_level, &grid.bounds).unwrap();
                    flooded.extend((answer.land_cells as f64).to_le_bytes());
                    flooded.extend(answer.area.to_le_bytes());
                }
                let levels = fnv(connected.levels().iter().flat_map(|l| l.to_le_bytes()));
                text += &format!(
                    "{}\t{count}\t{levels:08x}\t{:08x}\t{:08x}\n",
                    grid.name,
                    fnv(depths),
                    fnv(flooded)
                );
            }
        }
    }
    let path = validation("golden/native.txt");
    if std::env::var_os("UPDATE_NATIVE").is_some() {
        std::fs::write(&path, &text).unwrap();
    }
    assert!(
        std::fs::read_to_string(&path).unwrap() == text,
        "native.txt differs"
    );
}
