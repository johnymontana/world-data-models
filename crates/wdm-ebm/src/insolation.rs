//! Annual mean sunlight at the top of the atmosphere, by latitude.

use std::f64::consts::PI;

/// Points of the trapezoidal rule around the orbit. The integrand is periodic
/// and smooth except at the polar circles, so the rule converges fast.
const ORBIT_POINTS: usize = 256;

/// Nodes and weights of 4-point Gauss–Legendre quadrature on `[-1, 1]`.
const GAUSS: [(f64, f64); 4] = [
    (-0.861_136_311_594_052_6, 0.347_854_845_137_453_85),
    (-0.339_981_043_584_856_3, 0.652_145_154_862_546_2),
    (0.339_981_043_584_856_3, 0.652_145_154_862_546_2),
    (0.861_136_311_594_052_6, 0.347_854_845_137_453_85),
];

/// How annual mean sunlight is spread over latitude, relative to its global
/// mean. `sin_latitude` is `y`, `obliquity` is the axial tilt `β` in radians.
///
/// ```text
/// s(y, β) = 2/π² ∫₀²π √( 1 − (√(1−y²) sin β cos γ − y cos β)² ) dγ,   ∫₀¹ s dy = 1
/// ```
///
/// The distance to the Sun does not appear: the sunlight received while the
/// Earth moves through a small angle of its orbit is the same everywhere on
/// the orbit (Kepler's second law cancels the inverse square), so the annual
/// mean does not depend on when in the year the Earth is closest to the Sun.
///
/// Source: McGehee and Lehman (2012), *A paleoclimate model of ice-albedo
/// feedback forced by variations in Earth's orbit*, SIAM J. Appl. Dyn. Syst.
/// 11, 684–707, <https://doi.org/10.1137/10079879X>.
pub fn distribution(sin_latitude: f64, obliquity: f64) -> f64 {
    let (sin_tilt, cos_tilt) = obliquity.sin_cos();
    let y = sin_latitude;
    let across = (1.0 - y * y).max(0.0).sqrt() * sin_tilt;
    // The integrand is even in γ: half the circle, ends at half weight.
    let half = ORBIT_POINTS / 2;
    let mut sum = 0.0;
    for k in 0..=half {
        let gamma = PI * k as f64 / half as f64;
        let u = across * gamma.cos() - y * cos_tilt;
        let weight = if k == 0 || k == half { 0.5 } else { 1.0 };
        sum += weight * (1.0 - u * u).max(0.0).sqrt();
    }
    2.0 / (PI * PI) * 2.0 * PI * sum / half as f64
}

/// Global and annual mean sunlight, W m⁻²:
///
/// ```text
/// Q = S₀ / (4 √(1 − e²))
/// ```
///
/// `S₀` is the solar constant, the sunlight at the Earth's mean distance. The
/// 4 is the ratio of a sphere's area to that of its shadow. The eccentricity
/// `e` of today's orbit, 0.017, changes the mean by 0.015%.
pub fn global_mean(solar_constant: f64, eccentricity: f64) -> f64 {
    solar_constant / (4.0 * (1.0 - eccentricity * eccentricity).sqrt())
}

/// Annual mean sunlight at one latitude, W m⁻². Angles in degrees.
pub fn at_latitude(latitude: f64, solar_constant: f64, obliquity: f64, eccentricity: f64) -> f64 {
    global_mean(solar_constant, eccentricity)
        * distribution(latitude.to_radians().sin(), obliquity.to_radians())
}

/// Mean of [`distribution`] over a latitude band given by the sines of its
/// edges. With band means, the area-weighted mean over the globe is one.
pub fn band_mean(sin_south: f64, sin_north: f64, obliquity: f64) -> f64 {
    let (mid, half) = (0.5 * (sin_north + sin_south), 0.5 * (sin_north - sin_south));
    GAUSS
        .iter()
        .map(|&(x, w)| 0.5 * w * distribution(mid + half * x, obliquity))
        .sum()
}
