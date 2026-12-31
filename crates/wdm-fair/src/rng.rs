//! A small counter-based random number generator for internal variability.
//!
//! "Counter-based" means there is no hidden state: the value drawn for
//! (seed, stream, counter) is a pure function of those three numbers. A run
//! can therefore be repeated, split across threads or restarted half way and
//! still see the same noise.
//!
//! The draws are **not** those of NumPy. FaIR draws its noise with
//! `scipy.stats.multivariate_normal.rvs(random_state=seed)`, which is built
//! on NumPy's Mersenne Twister and an eigendecomposition; reproducing that
//! stream bit for bit is out of scope. A stochastic run here has the same
//! statistics as one in FaIR, not the same trajectory. To replay FaIR's own
//! noise, pass it in with [`crate::Noise::Provided`].

/// SplitMix64's output function: a bijective scramble of 64 bits.
#[inline]
pub fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// 64 random bits for (seed, stream, counter).
#[inline]
pub fn bits(seed: u64, stream: u64, counter: u64) -> u64 {
    let a = mix(seed.wrapping_add(0x9E37_79B9_7F4A_7C15));
    let b = mix(a ^ stream.wrapping_mul(0xD6E8_FEB8_6659_FD93));
    mix(b ^ counter
        .wrapping_mul(0xA076_1D64_78BD_642F)
        .wrapping_add(0x9E37_79B9_7F4A_7C15))
}

/// A uniform number strictly between 0 and 1 from 64 random bits.
#[inline]
pub fn uniform(bits: u64) -> f64 {
    ((bits >> 11) as f64 + 0.5) * (1.0 / 9_007_199_254_740_992.0)
}

/// Two independent standard normal numbers (Box–Muller transform).
pub fn normal_pair(seed: u64, stream: u64, counter: u64) -> (f64, f64) {
    let u1 = uniform(bits(seed, stream, counter.wrapping_mul(2)));
    let u2 = uniform(bits(seed, stream, counter.wrapping_mul(2).wrapping_add(1)));
    let radius = (-2.0 * u1.ln()).sqrt();
    let angle = std::f64::consts::TAU * u2;
    (radius * angle.cos(), radius * angle.sin())
}

/// Fill `out` with standard normal numbers for one timestep of one member.
pub fn standard_normals(seed: u64, step: u64, out: &mut [f64]) {
    for (pair, chunk) in out.chunks_mut(2).enumerate() {
        let (a, b) = normal_pair(seed, step, pair as u64);
        chunk[0] = a;
        if let Some(second) = chunk.get_mut(1) {
            *second = b;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeatable_and_distinct() {
        assert_eq!(bits(1, 2, 3), bits(1, 2, 3));
        assert_ne!(bits(1, 2, 3), bits(1, 2, 4));
        assert_ne!(bits(1, 2, 3), bits(1, 3, 3));
        assert_ne!(bits(1, 2, 3), bits(2, 2, 3));
    }

    #[test]
    fn normals_have_unit_moments() {
        let n = 200_000;
        let (mut sum, mut sum2, mut sum4, mut cross) = (0.0, 0.0, 0.0, 0.0);
        let mut z = [0.0; 4];
        for step in 0..n / 4 {
            standard_normals(42, step as u64, &mut z);
            for v in z {
                sum += v;
                sum2 += v * v;
                sum4 += v * v * v * v;
            }
            cross += z[0] * z[1] + z[2] * z[3] + z[0] * z[2];
        }
        let n = n as f64;
        assert!((sum / n).abs() < 0.01);
        assert!((sum2 / n - 1.0).abs() < 0.01);
        assert!((sum4 / n - 3.0).abs() < 0.05);
        assert!((cross / n).abs() < 0.01);
    }
}
