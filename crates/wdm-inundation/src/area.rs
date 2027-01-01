//! Area of the cells of a latitude-longitude grid on the WGS 84 ellipsoid.
//!
//! Between latitudes φ₁ and φ₂ and over a longitude span Δλ, an ellipsoid with
//! semi-minor axis `b` and eccentricity `e` has the area
//!
//! ```text
//! A = b² Δλ ∫ cos φ / (1 - e² sin² φ)² dφ
//!   = b² Δλ/2 [ sin φ / (1 - e² sin² φ) + atanh(e sin φ) / e ]   from φ₁ to φ₂
//! ```
//!
//! It is evaluated from the power series of the integrand in `e² sin² φ`. With
//! `s = sin φ`,
//!
//! ```text
//! A = b² Δλ Σ_k (k+1)/(2k+1) e^(2k) ( s₂^(2k+1) - s₁^(2k+1) )
//! ```
//!
//! where nine terms reach rounding, as `e² = 0.0067`. The factor `s₂ - s₁` is
//! taken out and written as `2 cos((φ₁+φ₂)/2) sin((φ₂-φ₁)/2)`, so that cells of
//! a fraction of an arc second lose no digits, next to a pole included. Only
//! additions, multiplications and divisions are used, and a sine of its own,
//! so that every build gives the same bytes; the sine of the standard library
//! differs between platforms.

use crate::Error;

/// Semi-major axis of WGS 84, metres.
pub const WGS84_A: f64 = 6_378_137.0;
/// Flattening of WGS 84.
pub const WGS84_F: f64 = 1.0 / 298.257_223_563;

/// The outer edges of a grid (not the centres of its outer cells), degrees.
/// Cells have equal steps in latitude and in longitude.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    /// Latitude of the outer edge of the first row; north if rows run southwards.
    pub first_latitude: f64,
    /// Latitude of the outer edge of the last row.
    pub last_latitude: f64,
    /// From the western edge to the eastern one.
    pub longitude_span: f64,
}

impl Bounds {
    pub(crate) fn check(&self) -> Result<(), Error> {
        let latitude = -90.0..=90.0;
        if !latitude.contains(&self.first_latitude) || !latitude.contains(&self.last_latitude) {
            return Err(Error::BadBounds(
                "the latitudes of the edges must lie between -90 and 90 degrees",
            ));
        }
        if self.first_latitude == self.last_latitude {
            return Err(Error::BadBounds(
                "the first and the last edge have the same latitude",
            ));
        }
        if !(self.longitude_span > 0.0 && self.longitude_span <= 360.0) {
            return Err(Error::BadBounds(
                "the longitude span must be above 0 and at most 360 degrees",
            ));
        }
        Ok(())
    }
}

/// Sine of an angle from -90 to 90 degrees: the Taylor series to x^27, whose
/// first missing term is below 1e-24.
fn sin_degrees(angle: f64) -> f64 {
    let x = angle * (std::f64::consts::PI / 180.0);
    let square = x * x;
    let mut sum = 1.0;
    let mut n = 27.0;
    while n > 1.0 {
        sum = 1.0 - square / (n * (n - 1.0)) * sum;
        n -= 2.0;
    }
    x * sum
}

/// Area of one cell of a row, square metres; cells of a row are all alike.
/// `bounds` must be valid, which [`Connected::flooded`](crate::Connected::flooded) checks.
pub fn cell_area(bounds: &Bounds, rows: usize, cols: usize, row: usize) -> f64 {
    let step = (bounds.last_latitude - bounds.first_latitude) / rows as f64;
    let edge = |r: f64| (bounds.first_latitude + step * r).clamp(-90.0, 90.0);
    let middle = edge(row as f64 + 0.5);
    let (s1, s2) = (
        sin_degrees(edge(row as f64)),
        sin_degrees(edge(row as f64 + 1.0)),
    );
    let difference = 2.0 * sin_degrees(90.0 - middle.abs()) * sin_degrees(step.abs() / 2.0);

    // (s₂^(2k+1) - s₁^(2k+1)) / (s₂ - s₁) = Σ_j s₂^j s₁^(2k-j), built up power by power.
    let e2 = WGS84_F * (2.0 - WGS84_F);
    let (mut quotient, mut power, mut e2k, mut sum) = (1.0, 1.0, 1.0, 1.0);
    for k in 1..9 {
        for _ in 0..2 {
            power *= s1;
            quotient = quotient * s2 + power;
        }
        e2k *= e2;
        sum += f64::from(k + 1) / f64::from(2 * k + 1) * e2k * quotient;
    }
    let b = WGS84_A * (1.0 - WGS84_F);
    let width = bounds.longitude_span / cols as f64 * (std::f64::consts::PI / 180.0);
    b * b * width * difference * sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sine_equals_the_standard_one_to_rounding() {
        for i in -900..=900 {
            let angle = f64::from(i) / 10.0;
            let want = angle.to_radians().sin();
            assert!((sin_degrees(angle) - want).abs() <= 2.3e-16, "{angle}");
        }
    }

    /// The closed form above, from equator to pole, where it loses no digits.
    #[test]
    fn a_hemisphere_has_the_closed_form_area() {
        let hemisphere = Bounds {
            first_latitude: 90.0,
            last_latitude: 0.0,
            longitude_span: 360.0,
        };
        let e = (WGS84_F * (2.0 - WGS84_F)).sqrt();
        let b = WGS84_A * (1.0 - WGS84_F);
        let want = b * b * std::f64::consts::PI * (1.0 / (1.0 - e * e) + e.atanh() / e);
        for rows in [1, 7, 180] {
            let got: f64 = (0..rows)
                .map(|row| cell_area(&hemisphere, rows, 1, row))
                .sum();
            // tolerance inundation/area-closed-form: 1e-14
            assert!((got / want - 1.0).abs() < 1e-14, "{rows} rows: {got}");
        }
    }
}
