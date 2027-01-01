//! Cases worked out by hand, bad input, and properties that hold for any grid.

mod common;
use common::{Random, BOTH};
use wdm_inundation::{cell_area, Bounds, Connected, Error, Grid, Neighbours};
use Neighbours::{Eight, Four};

const BOUNDS: Bounds = Bounds {
    first_latitude: 33.0,
    last_latitude: 32.0,
    longitude_span: 1.0,
};
const DRY: f32 = f32::INFINITY;

/// A grid from a drawing: `~` sea of height 0, `s` sea without elevation,
/// `?` land without data, a digit land of that height, `a` land 1 below zero.
fn draw(drawing: &[&str]) -> Grid {
    let cells: Vec<char> = drawing.iter().flat_map(|row| row.chars()).collect();
    let height = |&c: &char| match c {
        '~' => 0.0,
        's' | '?' => f32::NAN,
        'a' => -1.0,
        digit => digit.to_digit(10).unwrap() as f32,
    };
    Grid::new(
        drawing.len(),
        drawing[0].len(),
        cells.iter().map(height).collect(),
        cells.iter().map(|c| u8::from("s?".contains(*c))).collect(),
        cells.iter().map(|c| u8::from("~s".contains(*c))).collect(),
    )
    .unwrap()
}

/// Connection levels of chosen cells, by row and column.
fn at(connected: &Connected, cols: usize, cells: &[(usize, usize)]) -> Vec<f32> {
    let level = |&(row, col): &(usize, usize)| connected.levels()[row * cols + col];
    cells.iter().map(level).collect()
}

fn flooded(connected: &Connected, sea_level: f64) -> usize {
    connected.flooded(sea_level, &BOUNDS).unwrap().land_cells
}

#[test]
fn a_basin_behind_a_wall_floods_when_the_wall_is_overtopped() {
    for neighbours in BOTH {
        let c = draw(&["~1511", "~15a1", "~1611"])
            .connect(neighbours)
            .unwrap();
        // The wall is 5 high at its lowest; the basin's floor is below the sea.
        // tolerance inundation/by-hand: 0
        assert_eq!(
            at(&c, 5, &[(0, 1), (1, 2), (1, 3), (2, 2), (2, 4)]),
            [1.0, 5.0, 5.0, 6.0, 5.0]
        );
        // tolerance inundation/by-hand: 0
        assert_eq!(flooded(&c, 0.5), 0);
        // tolerance inundation/by-hand: 0
        assert_eq!(flooded(&c, 4.9), 3);
        // Equal heights flood: the wall's two low cells and the basin of six.
        // tolerance inundation/by-hand: 0
        assert_eq!(flooded(&c, 5.0), 11);
        // tolerance inundation/by-hand: 0
        assert_eq!(flooded(&c, 6.0), 12);
    }
}

#[test]
fn a_one_cell_gap_lets_the_water_in() {
    for neighbours in BOTH {
        let c = draw(&["~1511", "~12a1", "~1611"])
            .connect(neighbours)
            .unwrap();
        // tolerance inundation/by-hand: 0
        assert_eq!(
            at(&c, 5, &[(1, 2), (1, 3), (0, 4), (0, 2)]),
            [2.0, 2.0, 2.0, 5.0]
        );
        // tolerance inundation/by-hand: 0
        assert_eq!((flooded(&c, 1.9), flooded(&c, 2.0)), (3, 10));
    }
}

#[test]
fn a_diagonal_gap_opens_with_eight_neighbours_only() {
    // The dike of nines runs from corner to corner. The cells of height 1 on
    // its two sides touch at a corner, between two dike cells.
    let drawing = ["~19", "191", "911"];
    let behind = |n| {
        at(
            &draw(&drawing).connect(n).unwrap(),
            3,
            &[(1, 2), (2, 1), (2, 2)],
        )
    };
    // tolerance inundation/by-hand: 0
    assert_eq!(behind(Four), [9.0, 9.0, 9.0]);
    // tolerance inundation/by-hand: 0
    assert_eq!(behind(Eight), [1.0, 1.0, 1.0]);
}

#[test]
fn an_island_floods_from_its_shore_to_its_top() {
    for neighbours in BOTH {
        let c = draw(&["~~~~~", "~121~", "~232~", "~121~", "~~~~~"])
            .connect(neighbours)
            .unwrap();
        let counts = [0.0, 1.0, 2.0, 3.0].map(|s| flooded(&c, s));
        // tolerance inundation/by-hand: 0
        assert_eq!(counts, [0, 4, 8, 9]);
    }
}

#[test]
fn missing_data_blocks_the_water_and_is_counted() {
    for neighbours in BOTH {
        // Three missing cells close off the last column; a fourth is at sea.
        let c = draw(&["~1?2", "s1?2", "~1?2"]).connect(neighbours).unwrap();
        // tolerance inundation/by-hand: 0
        assert_eq!(c.missing_land_cells(), 3);
        // tolerance inundation/by-hand: 0
        assert_eq!(
            at(&c, 4, &[(0, 1), (0, 3), (1, 3), (2, 3)]),
            [1.0, DRY, DRY, DRY]
        );
        assert!(at(&c, 4, &[(0, 2), (1, 2), (2, 2)])
            .iter()
            .all(|l| l.is_nan()));
        // tolerance inundation/by-hand: 0
        assert_eq!(flooded(&c, 1e30), 3);
    }
}

#[test]
fn a_sea_cell_without_elevation_is_a_source_that_adds_no_height() {
    for neighbours in BOTH {
        let c = draw(&["sa2"]).connect(neighbours).unwrap();
        // tolerance inundation/by-hand: 0
        assert_eq!(c.levels(), [f32::NEG_INFINITY, -1.0, 2.0]);
        // tolerance inundation/by-hand: 0
        assert_eq!(c.missing_land_cells(), 0);
        // A known height of the sea cell, 0, is part of the path.
        let c = draw(&["~a2"]).connect(neighbours).unwrap();
        // tolerance inundation/by-hand: 0
        assert_eq!(c.levels(), [0.0, 0.0, 2.0]);
    }
}

#[test]
fn all_sea_has_its_own_heights_and_no_flooded_land() {
    for neighbours in BOTH {
        let c = draw(&["~s", "s~"]).connect(neighbours).unwrap();
        let none = f32::NEG_INFINITY;
        // tolerance inundation/by-hand: 0
        assert_eq!(c.levels(), [0.0, none, none, 0.0]);
        let answer = c.flooded(10.0, &BOUNDS).unwrap();
        // tolerance inundation/by-hand: 0
        assert_eq!((answer.land_cells, answer.area), (0, 0.0));
    }
}

#[test]
fn depth_is_sea_level_minus_ground_where_flooded() {
    let c = draw(&["~1a5s?"]).connect(Four).unwrap();
    let mut depth = Vec::new();
    c.depth(1.5, &mut depth).unwrap();
    // tolerance inundation/by-hand: 0
    assert_eq!(depth[..3], [1.5, 0.5, 2.5]);
    // Dry; sea of unknown depth; no data.
    assert!(depth[3..].iter().all(|d| d.is_nan()));
    c.depth(1.0, &mut depth).unwrap();
    // tolerance inundation/by-hand: 0
    assert_eq!(depth[1], 0.0);
}

/// 1.1 in single precision is 1.10000002…, above a sea level of 1.1. Rounding
/// the sea level to single precision first would flood the cell.
#[test]
fn sea_levels_are_compared_in_double_precision() {
    let height = 1.1_f32;
    let c = Grid::new(1, 2, vec![0.0, height], vec![0, 0], vec![1, 0])
        .unwrap()
        .connect(Four)
        .unwrap();
    let mut depth = Vec::new();
    // tolerance inundation/by-hand: 0
    assert_eq!(flooded(&c, 1.1), 0);
    c.depth(1.1, &mut depth).unwrap();
    assert!(depth[1].is_nan());
    // At the height as it is stored the cell floods, to a depth of zero.
    // tolerance inundation/by-hand: 0
    assert_eq!(flooded(&c, f64::from(height)), 1);
    c.depth(f64::from(height), &mut depth).unwrap();
    // tolerance inundation/by-hand: 0
    assert_eq!(depth[1], 0.0);
}

/// Two rows at different latitudes: the area is that of the flooded cells.
#[test]
fn area_adds_up_the_flooded_land_cells() {
    let c = draw(&["~1", "~2"]).connect(Four).unwrap();
    let area = |s| c.flooded(s, &BOUNDS).unwrap().area;
    let rows = [0, 1].map(|row| cell_area(&BOUNDS, 2, 2, row));
    assert!(rows[0] < rows[1], "cells narrow towards the pole");
    assert_eq!(
        [area(0.5), area(1.0), area(2.0)],
        [0.0, rows[0], rows[0] + rows[1]]
    );
}

#[test]
fn bad_input_gives_a_named_error_and_no_result() {
    fn error<T>(result: Result<T, Error>) -> &'static str {
        result.err().expect("an error").name()
    }
    let grid = |z: Vec<f32>, no_data: Vec<u8>, sea: Vec<u8>| Grid::new(1, 2, z, no_data, sea);
    for (rows, cols) in [(0, 0), (0, 5), (5, 0)] {
        assert_eq!(
            error(Grid::new(rows, cols, vec![], vec![], vec![])),
            "empty-grid"
        );
    }
    assert_eq!(
        error(Grid::new(usize::MAX, 2, vec![], vec![], vec![])),
        "too-large"
    );
    assert_eq!(
        error(grid(vec![0.0; 3], vec![0; 2], vec![1; 2])),
        "wrong-length"
    );
    assert_eq!(
        error(grid(vec![0.0; 2], vec![0; 1], vec![1; 2])),
        "wrong-length"
    );
    assert_eq!(
        error(grid(vec![0.0; 2], vec![0; 2], vec![])),
        "wrong-length"
    );
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        // On land and at sea; under the mask it does not matter.
        for sea in [[1, 0], [1, 1]] {
            let g = grid(vec![0.0, bad], vec![0, 0], sea.to_vec()).unwrap();
            let e = g.connect(Four).err().unwrap();
            assert_eq!(e, Error::NotFinite { row: 0, column: 1 });
        }
        assert!(grid(vec![0.0, bad], vec![0, 1], vec![1, 0])
            .unwrap()
            .connect(Four)
            .is_ok());
    }
    for no_data in [[0, 0], [1, 1]] {
        let g = grid(vec![-5.0, 1.0], no_data.to_vec(), vec![0, 0]).unwrap();
        assert_eq!(error(g.connect(Eight)), "no-sea");
    }
    assert_eq!(error(Neighbours::try_from(6)), "bad-neighbours");
    let c = draw(&["~1"]).connect(Four).unwrap();
    for bad in [f64::NAN, f64::INFINITY] {
        assert_eq!(error(c.flooded(bad, &BOUNDS)), "bad-level");
        assert_eq!(error(c.depth(bad, &mut Vec::new())), "bad-level");
    }
    for (first_latitude, last_latitude, longitude_span) in [
        (91.0, 0.0, 1.0),
        (0.0, f64::NAN, 1.0),
        (1.0, 1.0, 1.0),
        (1.0, 0.0, 0.0),
        (1.0, 0.0, 361.0),
        (1.0, 0.0, f64::NAN),
    ] {
        let bounds = Bounds {
            first_latitude,
            last_latitude,
            longitude_span,
        };
        assert_eq!(error(c.flooded(1.0, &bounds)), "bad-bounds");
    }
}

/// For 300 random grids and both neighbourhoods.
fn for_random_grids(
    mut check: impl FnMut(&mut Random, [usize; 2], [Vec<u8>; 2], Vec<f32>, Neighbours),
) {
    let mut random = Random(35);
    for _ in 0..300 {
        let (rows, cols, z, no_data, sea) = random.grid();
        for neighbours in BOTH {
            check(
                &mut random,
                [rows, cols],
                [no_data.clone(), sea.clone()],
                z.clone(),
                neighbours,
            );
        }
    }
}

fn connect(
    [rows, cols]: [usize; 2],
    [no_data, sea]: [Vec<u8>; 2],
    z: Vec<f32>,
    n: Neighbours,
) -> Connected {
    Grid::new(rows, cols, z, no_data, sea)
        .unwrap()
        .connect(n)
        .unwrap()
}

#[test]
fn the_flooded_area_never_falls_as_the_sea_rises() {
    for_random_grids(|_, shape, masks, z, neighbours| {
        let c = connect(shape, masks, z, neighbours);
        let areas: Vec<f64> = (-30..=70)
            .map(|s| c.flooded(f64::from(s) / 10.0, &BOUNDS).unwrap().area)
            .collect();
        assert!(areas.windows(2).all(|w| w[0] <= w[1]));
    });
}

#[test]
fn no_cell_connects_below_its_own_height() {
    for_random_grids(|_, shape, masks, z, neighbours| {
        let known = masks[0].clone();
        let c = connect(shape, masks, z.clone(), neighbours);
        for ((level, z), no_data) in c.levels().iter().zip(z).zip(known) {
            assert!(no_data != 0 || *level >= z);
        }
    });
}

#[test]
fn lowering_a_cell_never_raises_a_level() {
    for_random_grids(|random, shape, masks, mut z, neighbours| {
        let before = connect(shape, masks.clone(), z.clone(), neighbours);
        let cell = random.below(z.len());
        z[cell] -= random.below(5000) as f32 / 1000.0;
        let after = connect(shape, masks, z, neighbours);
        for (after, before) in after.levels().iter().zip(before.levels()) {
            assert!(after <= before || (after.is_nan() && before.is_nan()));
        }
    });
}

/// Turning the grid round renumbers the cells, and so reverses every tie in
/// the queue. The order of the sea cells alone is shuffled in `src/lib.rs`.
#[test]
fn a_grid_turned_round_has_the_same_levels_turned_round() {
    for_random_grids(|_, shape, mut masks, mut z, neighbours| {
        let mut want: Vec<u32> = connect(shape, masks.clone(), z.clone(), neighbours)
            .levels()
            .iter()
            .map(|l| l.to_bits())
            .collect();
        want.reverse();
        z.reverse();
        masks.iter_mut().for_each(|m| m.reverse());
        let got = connect(shape, masks, z, neighbours);
        assert!(got.levels().iter().map(|l| l.to_bits()).eq(want));
    });
}
