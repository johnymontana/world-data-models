//! Summation in the order NumPy uses.
//!
//! Floating-point addition is not associative, so the order in which a list
//! of numbers is added changes the last bits of the result. The Python
//! reference sums forcings over species with `numpy.nansum`, which adds in a
//! particular blocked order; using the same order keeps this port within a
//! rounding error or two of the reference instead of a few dozen.

/// Sum a slice the way `numpy.add.reduce` does along a contiguous axis.
///
/// Fewer than eight values are added left to right. Up to 128 values are
/// added into eight running totals (element `i` goes to total `i % 8`), the
/// totals are combined pairwise, and the last `n % 8` values are added one by
/// one. Longer input is split in two recursively.
pub fn pairwise_sum(a: &[f64]) -> f64 {
    let n = a.len();
    if n < 8 {
        let mut res = 0.0;
        for &x in a {
            res += x;
        }
        res
    } else if n <= 128 {
        let (blocks, rest) = a.as_chunks::<8>();
        let mut r = blocks[0];
        for block in &blocks[1..] {
            for (total, &x) in r.iter_mut().zip(block) {
                *total += x;
            }
        }
        let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
        for &x in rest {
            res += x;
        }
        res
    } else {
        let mut half = n / 2;
        half -= half % 8;
        pairwise_sum(&a[..half]) + pairwise_sum(&a[half..])
    }
}

/// `numpy.nansum`: [`pairwise_sum`] with every NaN counted as zero.
///
/// `scratch` must be at least as long as `a`; it receives the cleaned copy.
pub fn nan_sum(a: &[f64], scratch: &mut [f64]) -> f64 {
    let scratch = &mut scratch[..a.len()];
    for (s, &x) in scratch.iter_mut().zip(a) {
        *s = if x.is_nan() { 0.0 } else { x };
    }
    pairwise_sum(scratch)
}

/// A plan for [`pairwise_sum`] over an array that is zero except at a few
/// known positions, without visiting the zeros.
///
/// Adding zero changes nothing, so only the non-zero terms need adding, but
/// they must be added in the order and grouping [`pairwise_sum`] would use:
/// the plan records which running total each term belongs to.
#[derive(Debug, Clone)]
pub struct SparseSum {
    len: usize,
    positions: Vec<usize>,
    /// `(running total, index of the term)` for terms in the blocked part.
    head: Vec<(u8, u32)>,
    /// Indices of the terms added one by one at the end.
    tail: Vec<u32>,
}

impl SparseSum {
    /// Plan the sum of an array of `len` values that can be non-zero only
    /// at `positions`, which must be strictly increasing.
    pub fn new(len: usize, positions: &[usize]) -> Self {
        debug_assert!(positions.windows(2).all(|w| w[0] < w[1]));
        debug_assert!(positions.iter().all(|&p| p < len));
        let whole = if len < 8 { 0 } else { len - len % 8 };
        let mut head = Vec::new();
        let mut tail = Vec::new();
        for (i, &position) in positions.iter().enumerate() {
            if position < whole {
                head.push(((position % 8) as u8, i as u32));
            } else {
                tail.push(i as u32);
            }
        }
        Self {
            len,
            positions: positions.to_vec(),
            head,
            tail,
        }
    }

    /// Number of terms the plan expects.
    pub fn n_terms(&self) -> usize {
        self.positions.len()
    }

    /// The sum; `terms[i]` is the value at `positions[i]`.
    #[inline]
    pub fn sum(&self, terms: &[f64]) -> f64 {
        if self.len > 128 {
            // beyond one block the grouping is recursive: do it the plain way
            let mut dense = vec![0.0; self.len];
            for (&position, &term) in self.positions.iter().zip(terms) {
                dense[position] = term;
            }
            return pairwise_sum(&dense);
        }
        let mut r = [0.0; 8];
        for &(total, i) in &self.head {
            r[total as usize] += terms[i as usize];
        }
        let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
        for &i in &self.tail {
            res += terms[i as usize];
        }
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_input_is_sequential() {
        let a = [1e16, 1.0, -1e16, 1.0];
        assert_eq!(pairwise_sum(&a), ((1e16 + 1.0) - 1e16) + 1.0);
    }

    #[test]
    fn blocked_order() {
        // 17 values: 16 go through the eight running totals, one is added last
        let a: Vec<f64> = (0..17).map(|i| 0.1 * (i as f64 + 1.0)).collect();
        let mut r = [0.0; 8];
        for j in 0..8 {
            r[j] = a[j] + a[j + 8];
        }
        let want = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7])) + a[16];
        assert_eq!(pairwise_sum(&a), want);
    }

    #[test]
    fn sparse_plan_matches_dense_sum() {
        // a deterministic scatter of awkward magnitudes
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for len in [3, 8, 17, 61, 64, 128, 130, 300] {
            for _ in 0..200 {
                let mut dense = vec![0.0; len];
                let mut positions = Vec::new();
                let mut terms = Vec::new();
                for (position, slot) in dense.iter_mut().enumerate() {
                    if next() % 5 == 0 {
                        let value = (next() % 2001) as f64 - 1000.0;
                        let value = value * 10f64.powi((next() % 31) as i32 - 15);
                        *slot = value;
                        positions.push(position);
                        terms.push(value);
                    }
                }
                let plan = SparseSum::new(len, &positions);
                assert_eq!(plan.sum(&terms), pairwise_sum(&dense), "len {len}");
            }
        }
    }

    #[test]
    fn nan_counts_as_zero() {
        let mut scratch = [0.0; 3];
        assert_eq!(nan_sum(&[1.0, f64::NAN, 2.0], &mut scratch), 3.0);
    }
}
