//! Connected inundation: which land a still sea reaches as it rises.
//!
//! A plain threshold on elevation floods inland basins that the sea cannot
//! reach. Here every cell gets its **connection level**, the lowest sea level
//! at which water from the sea gets to it:
//!
//! ```text
//! L(c) = min over paths p from a sea cell to c of ( max over cells x of p of z(x) )
//! ```
//!
//! with `z` the ground elevation. Once `L` is known, the cells flooded at sea
//! level `s` are those with `L(c) <= s`: one comparison per cell.
//!
//! # Method
//!
//! Priority-Flood with a plain queue for depressions, Algorithm 2 of Barnes,
//! Lehman and Mulla (2014), *Computers & Geosciences* 62, 117-127,
//! <https://doi.org/10.1016/j.cageo.2013.04.024>, read in the authors' copy,
//! <https://arxiv.org/abs/1511.04463>. The paper starts from the edge of the
//! grid and fills depressions; this crate starts from the sea cells, and water
//! does not enter through the edge. The lowest cell reached so far is always
//! taken next, so the first time a cell is reached is by its best path, and
//! each cell is visited once. Elevations are compared and copied, never
//! computed with, so the result is exact.
//!
//! # Rules
//!
//! 1. **Diagonals** connect or not, as the caller chooses with [`Neighbours`].
//!    It matters behind narrow dikes: a dike one cell wide that runs
//!    diagonally holds water back with 4 neighbours and leaks with 8.
//! 2. **A land cell without data blocks** the water. Its own level is unknown
//!    (NaN), and [`Connected::missing_land_cells`] counts such cells.
//! 3. **Equality floods**: a cell whose connection level equals the sea level
//!    is flooded, to a depth of zero if it is the highest on its path.
//!
//! The sea mask, not the elevation, says where water starts; land below the
//! sea level is not sea. A sea cell with an elevation counts as part of every
//! path from it, like any other cell. A sea cell without one is a source that
//! adds no height: its level is minus infinity. To ignore the elevations an
//! elevation model has over water, mark the sea cells as without data.
//!
//! # Left out
//!
//! This is a still-water surface. There is no flow, so no time the water
//! takes, no friction, waves, surge, tide, river, rain or groundwater, and no
//! drains, culverts or flood gates that the grid does not resolve. A grid is a
//! window: a path that leaves it is not seen.

mod area;
pub mod ffi;

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::sync::atomic::{AtomicU32, Ordering};

pub use area::{cell_area, Bounds, WGS84_A, WGS84_F};

/// Why there is no result.
#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    /// A grid with no rows or no columns.
    EmptyGrid,
    /// An array that does not have one value per cell.
    WrongLength {
        what: &'static str,
        expected: usize,
        got: usize,
    },
    /// NaN or an infinite elevation in a cell that is not marked as without data.
    NotFinite { row: usize, column: usize },
    /// No cell is sea, so there is nowhere for the water to come from.
    NoSea,
    /// A number of neighbours other than 4 and 8.
    BadNeighbours(u32),
    /// A sea level that is NaN or infinite.
    BadLevel(f64),
    /// Latitudes or a longitude span that do not bound a grid.
    BadBounds(&'static str),
    /// More cells than can be numbered, or than there is memory for.
    TooLarge,
    /// A misuse of the C interface.
    NullPointer,
}

impl Error {
    /// A short name that stays the same, for code that tells errors apart.
    pub fn name(&self) -> &'static str {
        match self {
            Error::EmptyGrid => "empty-grid",
            Error::WrongLength { .. } => "wrong-length",
            Error::NotFinite { .. } => "not-finite",
            Error::NoSea => "no-sea",
            Error::BadNeighbours(_) => "bad-neighbours",
            Error::BadLevel(_) => "bad-level",
            Error::BadBounds(_) => "bad-bounds",
            Error::TooLarge => "too-large",
            Error::NullPointer => "null-pointer",
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::EmptyGrid => write!(f, "the grid has no cells"),
            Error::WrongLength {
                what,
                expected,
                got,
            } => write!(f, "{what} has {got} values for {expected} cells"),
            Error::NotFinite { row, column } => write!(
                f,
                "the elevation in row {row}, column {column} is not a finite number; mark missing data in the mask"
            ),
            Error::NoSea => write!(f, "the grid has no sea cell for the water to come from"),
            Error::BadNeighbours(n) => write!(f, "a cell has 4 or 8 neighbours, not {n}"),
            Error::BadLevel(level) => write!(f, "the sea level {level} is not a finite number"),
            Error::BadBounds(why) => write!(f, "{why}"),
            Error::TooLarge => write!(f, "the grid is too large for the memory there is"),
            Error::NullPointer => write!(f, "null pointer"),
        }
    }
}

impl std::error::Error for Error {}

/// Which cells touch. See rule 1 of the [crate].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Neighbours {
    /// Cells that share an edge.
    Four,
    /// Cells that share an edge or a corner.
    Eight,
}

impl TryFrom<u32> for Neighbours {
    type Error = Error;
    fn try_from(n: u32) -> Result<Self, Error> {
        match n {
            4 => Ok(Neighbours::Four),
            8 => Ok(Neighbours::Eight),
            other => Err(Error::BadNeighbours(other)),
        }
    }
}

/// An elevation grid, row by row, with its two masks.
pub struct Grid {
    rows: usize,
    cols: usize,
    elevation: Vec<f32>,
    /// Not zero: no data.
    no_data: Vec<u8>,
    /// Not zero: sea.
    sea: Vec<u8>,
}

/// A vector of `len` copies, or [`Error::TooLarge`] where `vec!` would abort.
fn filled<T: Clone>(value: T, len: usize) -> Result<Vec<T>, Error> {
    let mut v = Vec::new();
    v.try_reserve_exact(len).map_err(|_| Error::TooLarge)?;
    v.resize(len, value);
    Ok(v)
}

impl Grid {
    /// A grid from arrays of `rows * cols` values, row after row.
    ///
    /// `elevation` is in metres (any unit works, if the sea level is in the
    /// same one and above the same zero). Where `no_data` is not zero, the
    /// elevation is ignored and may be anything.
    pub fn new(
        rows: usize,
        cols: usize,
        elevation: Vec<f32>,
        no_data: Vec<u8>,
        sea: Vec<u8>,
    ) -> Result<Self, Error> {
        let expected = Self::cells(rows, cols)?;
        for (what, got) in [
            ("elevation", elevation.len()),
            ("the mask of missing data", no_data.len()),
            ("the mask of the sea", sea.len()),
        ] {
            if got != expected {
                return Err(Error::WrongLength {
                    what,
                    expected,
                    got,
                });
            }
        }
        Ok(Self {
            rows,
            cols,
            elevation,
            no_data,
            sea,
        })
    }

    /// A grid of zeros without sea, to be filled in place.
    pub(crate) fn zeros(rows: usize, cols: usize) -> Result<Self, Error> {
        let n = Self::cells(rows, cols)?;
        Self::new(rows, cols, filled(0.0, n)?, filled(0, n)?, filled(0, n)?)
    }

    fn cells(rows: usize, cols: usize) -> Result<usize, Error> {
        if rows == 0 || cols == 0 {
            return Err(Error::EmptyGrid);
        }
        // Cells are numbered with 32 bits in the queues.
        rows.checked_mul(cols)
            .filter(|&n| u32::try_from(n).is_ok())
            .ok_or(Error::TooLarge)
    }

    /// Check the grid and compute every connection level.
    pub fn connect(mut self, neighbours: Neighbours) -> Result<Connected, Error> {
        let cols = self.cols;
        let mut any_sea = false;
        let mut missing_land_cells = 0;
        for (i, z) in self.elevation.iter_mut().enumerate() {
            let sea = self.sea[i] != 0;
            any_sea |= sea;
            if self.no_data[i] != 0 {
                *z = f32::NAN;
                missing_land_cells += usize::from(!sea);
            } else if !z.is_finite() {
                return Err(Error::NotFinite {
                    row: i / cols,
                    column: i % cols,
                });
            } else {
                // -0 becomes +0, so that equal heights have equal bytes.
                *z += 0.0;
            }
        }
        if !any_sea {
            return Err(Error::NoSea);
        }
        self.no_data = Vec::new();
        let sea_cells = 0..self.elevation.len();
        let levels = levels(&self.elevation, &self.sea, cols, neighbours, sea_cells)?;
        Ok(Connected {
            rows: self.rows,
            cols,
            elevation: self.elevation,
            sea: self.sea,
            levels,
            missing_land_cells,
        })
    }
}

static QUEUE_RUNS: AtomicU32 = AtomicU32::new(0);

/// How often the priority queue has run since the program or module started.
/// A new sea level must not change it.
pub fn queue_runs() -> u32 {
    QUEUE_RUNS.load(Ordering::Relaxed)
}

/// Order of a height among the heights, as an unsigned integer.
fn rank(z: f32) -> u32 {
    let bits = z.to_bits();
    if bits >> 31 == 1 {
        !bits
    } else {
        bits | 1 << 31
    }
}

/// The connection levels. `elevation` is NaN where there is no data.
/// `order` has every sea cell, in any order, and may have other cells too.
fn levels(
    elevation: &[f32],
    sea: &[u8],
    cols: usize,
    neighbours: Neighbours,
    order: impl Iterator<Item = usize>,
) -> Result<Vec<f32>, Error> {
    QUEUE_RUNS.fetch_add(1, Ordering::Relaxed);
    let n = elevation.len();
    // Plus infinity: not reached yet, which is also the answer if it never is.
    let mut levels = filled(f32::INFINITY, n)?;
    for ((level, &z), &sea) in levels.iter_mut().zip(elevation).zip(sea) {
        *level = match (sea != 0, z.is_nan()) {
            (true, true) => f32::NEG_INFINITY,
            (true, false) => z,
            (false, true) => f32::NAN,
            (false, false) => continue,
        };
    }

    // Lowest first. The key is the rank of the level and then the cell, so
    // ties are broken in one way only; any other way gives the same levels.
    let mut open: BinaryHeap<Reverse<u64>> = BinaryHeap::new();
    // Cells no higher than the one they were reached from. They have the level
    // the queue is at, so they need not go through it. Any order will do.
    let mut pit: Vec<u32> = Vec::new();

    macro_rules! each_neighbour {
        ($cell:expr, $visit:expr) => {{
            let cell: usize = $cell;
            let column = cell % cols;
            let (west, east) = (column > 0, column + 1 < cols);
            let (north, south) = (cell >= cols, cell + cols < n);
            let corners = neighbours == Neighbours::Eight;
            if north {
                $visit(cell - cols)?;
            }
            if west {
                $visit(cell - 1)?;
            }
            if east {
                $visit(cell + 1)?;
            }
            if south {
                $visit(cell + cols)?;
            }
            if corners {
                if north && west {
                    $visit(cell - cols - 1)?;
                }
                if north && east {
                    $visit(cell - cols + 1)?;
                }
                if south && west {
                    $visit(cell + cols - 1)?;
                }
                if south && east {
                    $visit(cell + cols + 1)?;
                }
            }
        }};
    }
    fn push(open: &mut BinaryHeap<Reverse<u64>>, level: f32, cell: usize) -> Result<(), Error> {
        open.try_reserve(1).map_err(|_| Error::TooLarge)?;
        open.push(Reverse(u64::from(rank(level)) << 32 | cell as u64));
        Ok(())
    }

    for cell in order {
        if sea[cell] == 0 {
            continue;
        }
        // Inside the sea there is nothing to reach; leave it out of the queue.
        let mut shore = false;
        each_neighbour!(cell, |other: usize| {
            shore |= sea[other] == 0;
            Ok::<(), Error>(())
        });
        if shore {
            push(&mut open, levels[cell], cell)?;
        }
    }
    loop {
        let cell = match pit.pop() {
            Some(cell) => cell as usize,
            None => match open.pop() {
                Some(Reverse(key)) => key as u32 as usize,
                None => break,
            },
        };
        let level = levels[cell];
        each_neighbour!(cell, |other: usize| {
            // Cells without data are NaN and never equal.
            if levels[other] == f32::INFINITY {
                let z = elevation[other];
                if z <= level {
                    levels[other] = level;
                    pit.try_reserve(1).map_err(|_| Error::TooLarge)?;
                    pit.push(other as u32);
                } else {
                    levels[other] = z;
                    push(&mut open, z, other)?;
                }
            }
            Ok::<(), Error>(())
        });
    }
    Ok(levels)
}

/// What is under water at one sea level. Land only: sea cells are not counted.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flooded {
    pub land_cells: usize,
    /// Square metres on the WGS 84 ellipsoid.
    pub area: f64,
}

/// A grid whose connection levels are known.
pub struct Connected {
    rows: usize,
    cols: usize,
    elevation: Vec<f32>,
    sea: Vec<u8>,
    levels: Vec<f32>,
    missing_land_cells: usize,
}

fn finite(sea_level: f64) -> Result<f64, Error> {
    if sea_level.is_finite() {
        // -0 becomes +0, as for the heights.
        Ok(sea_level + 0.0)
    } else {
        Err(Error::BadLevel(sea_level))
    }
}

impl Connected {
    /// The connection level of every cell, in the unit of the elevation.
    ///
    /// * NaN: a land cell without data.
    /// * Plus infinity: land that no path reaches, closed in by such cells.
    /// * Minus infinity: a sea cell without elevation.
    ///
    /// So `level <= sea_level` is true exactly for the cells under water.
    pub fn levels(&self) -> &[f32] {
        &self.levels
    }

    /// Land cells without data. Whether they flood is not known.
    pub fn missing_land_cells(&self) -> usize {
        self.missing_land_cells
    }

    /// Land under water at a sea level: cells with `L(c) <= sea_level`.
    ///
    /// The comparison is made in double precision: a cell of height 1.1 in
    /// single precision (1.10000002…) is above a sea level of 1.1.
    pub fn flooded(&self, sea_level: f64, bounds: &Bounds) -> Result<Flooded, Error> {
        let sea_level = finite(sea_level)?;
        bounds.check()?;
        let mut flooded = Flooded {
            land_cells: 0,
            area: 0.0,
        };
        let rows = self
            .levels
            .chunks_exact(self.cols)
            .zip(self.sea.chunks_exact(self.cols));
        for (row, (levels, sea)) in rows.enumerate() {
            let cells = levels
                .iter()
                .zip(sea)
                .filter(|(&level, &sea)| sea == 0 && f64::from(level) <= sea_level)
                .count();
            flooded.land_cells += cells;
            flooded.area += cells as f64 * cell_area(bounds, self.rows, self.cols, row);
        }
        Ok(flooded)
    }

    /// Depth of the water, `sea_level - z(c)` where `L(c) <= sea_level`, sea
    /// cells included. NaN where the cell is dry or its elevation is unknown.
    /// Writes into `depth`, whose storage is reused.
    pub fn depth(&self, sea_level: f64, depth: &mut Vec<f32>) -> Result<(), Error> {
        let sea_level = finite(sea_level)?;
        depth.clear();
        depth
            .try_reserve_exact(self.levels.len())
            .map_err(|_| Error::TooLarge)?;
        depth.extend(self.levels.iter().zip(&self.elevation).map(|(&level, &z)| {
            if f64::from(level) <= sea_level && !z.is_nan() {
                (sea_level - f64::from(z)) as f32
            } else {
                f32::NAN
            }
        }));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rank_orders_heights_as_numbers() {
        let heights = [f32::NEG_INFINITY, -1e30, -2.0, -1e-40, 0.0, 1e-40, 0.5, 9e9];
        for pair in heights.windows(2) {
            assert!(rank(pair[0]) < rank(pair[1]), "{pair:?}");
        }
    }

    /// The order in which the sea cells enter the queue, and with it the order
    /// of ties, changes nothing. Heights are whole numbers, so ties abound.
    #[test]
    fn the_order_of_the_sea_cells_changes_nothing() {
        let mut state = 7_u64;
        let mut below = |n: u64| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) % n
        };
        for _ in 0..200 {
            let (rows, cols) = (1 + below(12) as usize, 1 + below(12) as usize);
            let n = rows * cols;
            let elevation: Vec<f32> = (0..n)
                .map(|_| match below(12) {
                    0 => f32::NAN,
                    _ => below(6) as f32,
                })
                .collect();
            let mut sea: Vec<u8> = (0..n).map(|_| u8::from(below(4) == 0)).collect();
            sea[below(n as u64) as usize] = 1;
            let mut order: Vec<usize> = (0..n).collect();
            for neighbours in [Neighbours::Four, Neighbours::Eight] {
                let bits = |order: &[usize]| -> Vec<u32> {
                    levels(&elevation, &sea, cols, neighbours, order.iter().copied())
                        .unwrap()
                        .iter()
                        .map(|l| l.to_bits())
                        .collect()
                };
                let expected = bits(&order);
                for _ in 0..3 {
                    for i in (1..n).rev() {
                        order.swap(i, below(i as u64 + 1) as usize);
                    }
                    assert_eq!(bits(&order), expected);
                }
            }
        }
    }
}
