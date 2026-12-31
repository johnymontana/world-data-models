//! Physical constants and fixed coefficients, with the values FaIR uses.

/// Molecular weight of dry air, g mol⁻¹.
pub const MOLECULAR_WEIGHT_AIR: f64 = 28.97;

/// Radius of Earth, m.
pub const EARTH_RADIUS: f64 = 6_371_000.0;

/// Mass of Earth's atmosphere, kg.
pub const MASS_ATMOSPHERE: f64 = 5.1352e18;

/// Length of a tropical year, s.
pub const SECONDS_PER_YEAR: f64 = 86_400.0 * 365.24219;

/// The model timestep, years. The port is annual only.
pub const TIMESTEP: f64 = 1.0;

/// Number of atmospheric decay boxes per greenhouse gas.
pub const N_GAS_BOXES: usize = 4;

/// Time horizon of the time-integrated airborne fraction, years.
pub const IIRF_HORIZON: f64 = 100.0;

/// Years for CO₂ to double when it rises by 1 % a year: `ln 2 / ln 1.01`.
pub fn doubling_time_1pct() -> f64 {
    2.0_f64.ln() / 1.01_f64.ln()
}

/// Coefficients of the greenhouse gas forcing fits of Meinshausen et al.
/// (2020), Table 3, as used by FaIR's `meinshausen2020`.
pub mod meinshausen {
    /// CO₂: quadratic term of the concentration-dependent coefficient.
    pub const A1: f64 = -2.4785e-07;
    /// CO₂: linear term.
    pub const B1: f64 = 0.00075906;
    /// CO₂: overlap with N₂O.
    pub const C1: f64 = -0.0021492;
    /// CO₂: constant term.
    pub const D1: f64 = 5.2488;
    /// N₂O: overlap with CO₂.
    pub const A2: f64 = -0.00034197;
    /// N₂O: self term.
    pub const B2: f64 = 0.00025455;
    /// N₂O: overlap with CH₄.
    pub const C2: f64 = -0.00024357;
    /// N₂O: constant term.
    pub const D2: f64 = 0.12173;
    /// CH₄: self term.
    pub const A3: f64 = -8.9603e-05;
    /// CH₄: overlap with N₂O.
    pub const B3: f64 = -0.00012462;
    /// CH₄: constant term.
    pub const D3: f64 = 0.045194;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seconds_per_year_matches_python() {
        // 60 * 60 * 24 * 365.24219 evaluated by CPython
        assert_eq!(SECONDS_PER_YEAR, 31556925.216);
    }
}
