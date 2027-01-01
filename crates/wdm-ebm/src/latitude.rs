//! A latitude model with ice-albedo feedback and diffusive heat transport.
//!
//! Surface temperature `T(φ, t)` in °C, averaged around each latitude circle
//! and over the year, follows
//!
//! ```text
//! C ∂T/∂t = Q s(φ) (1 − α(φ, T)) − (A + B T − F) + D/cos φ · ∂/∂φ( cos φ ∂T/∂φ )
//!           absorbed sunlight       emitted heat   heat moved along the meridian
//! ```
//!
//! | Term | Formulation | Source |
//! | --- | --- | --- |
//! | `Q s(φ)` | annual mean insolation from the orbit | [`crate::insolation`] |
//! | `A + B T` | emitted longwave radiation, linear in temperature | Budyko (1969), <https://doi.org/10.1111/j.2153-3490.1969.tb00466.x>; North (1975) |
//! | `F = 5.35 ln(CO₂/CO₂ᵣ)` W m⁻² | less heat escapes when CO₂ is above its reference | Myhre et al. (1998), <https://doi.org/10.1029/98GL01908> |
//! | `α = αᵢ` where `T < T_f`, else `a₀ + a₂ P₂(sin φ)` | bright ice, dark ice-free surface | North (1975) |
//! | `D` | transport proportional to the temperature gradient | Sellers (1969), <https://doi.org/10.1175/1520-0450(1969)008%3C0392:AGCMBO%3E2.0.CO;2>; North (1975), <https://doi.org/10.1175/1520-0469(1975)032%3C1301:ASTASC%3E2.0.CO;2> |
//!
//! `P₂(x) = (3x² − 1)/2`. The default parameters are those of the
//! `EBM_annual` class of climlab 0.9.2 with its step-function albedo.
//!
//! # Numerics
//!
//! Finite volumes on equal steps of latitude from pole to pole. What leaves
//! one band enters the next, so diffusion conserves energy exactly. Emission
//! and diffusion are stepped implicitly and albedo is taken from the start of
//! the step:
//!
//! ```text
//! (C/Δt + B + 𝓛) Tⁿ⁺¹ = C/Δt Tⁿ + Q s (1 − α(Tⁿ)) − A + F
//! ```
//!
//! The matrix on the left has a non-negative inverse and a warmer surface
//! never absorbs less, so a step keeps order: of two states, the one that is
//! warmer everywhere stays so. Three useful things follow. A step of any
//! length is stable. Starting hotter than any solution leads down to the
//! warmest equilibrium, and starting colder leads up to the coldest. And when
//! a parameter is changed, steps of unlimited length (`C/Δt = 0`) started
//! from the old equilibrium lead to the same new one as stepping in time.

use crate::insolation;
use std::f64::consts::PI;

/// Radiative forcing per unit of `ln(CO₂/CO₂ᵣ)`, W m⁻². Myhre et al. (1998).
pub const CO2_FORCING: f64 = 5.35;
/// Density of water times its specific heat, J m⁻³ K⁻¹ (values as in climlab).
pub const WATER_HEAT_CAPACITY: f64 = 1000.0 * 4181.3;
/// Seconds in a year of 365.2422 days.
pub const SECONDS_PER_YEAR: f64 = 365.2422 * 86_400.0;
/// Radius of the Earth in metres (value as in climlab).
pub const EARTH_RADIUS: f64 = 6.373e6;

/// An equilibrium has been reached when an unlimited step changes no band by more, K.
const CONVERGED: f64 = 1e-10;
/// Steps allowed for that. Only needed within a hair of a tipping point.
const MAX_ITERATIONS: usize = 200_000;
/// Time stepping that settles which equilibrium an arbitrary start leads to.
const SETTLING_STEP: f64 = 0.05;
const SETTLING_STEPS: usize = 400;

/// Everything that decides the climate. Angles in degrees.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Params {
    /// `S₀`, sunlight at the Earth's mean distance, W m⁻².
    pub solar_constant: f64,
    /// Tilt of the Earth's axis.
    pub obliquity: f64,
    /// Eccentricity of the orbit, 0 for a circle.
    pub eccentricity: f64,
    /// `A`, heat emitted at 0 °C when CO₂ is at its reference, W m⁻².
    pub emission_at_zero: f64,
    /// `B`, extra heat emitted per degree, W m⁻² K⁻¹.
    pub emission_slope: f64,
    /// CO₂ concentration, ppm.
    pub co2: f64,
    /// CO₂ concentration at which `A` holds, ppm.
    pub co2_reference: f64,
    /// `a₀`, global mean albedo without ice.
    pub albedo_mean: f64,
    /// `a₂`, how much more the ice-free surface reflects towards the poles.
    pub albedo_gradient: f64,
    /// `αᵢ`, albedo where there is ice.
    pub albedo_ice: f64,
    /// `T_f`, annual mean temperature below which there is ice, °C.
    pub freezing: f64,
    /// `D`, heat diffusion, W m⁻² K⁻¹.
    pub diffusivity: f64,
    /// Depth of the water layer that stores heat, m. Sets how fast the model
    /// responds, not where it ends up.
    pub water_depth: f64,
}

impl Params {
    /// Number of parameters, for [`Params::from_slice`].
    pub const COUNT: usize = 13;

    /// Parameters in the order of the fields.
    pub fn from_slice(v: &[f64]) -> Result<Params, String> {
        let &[solar_constant, obliquity, eccentricity, emission_at_zero, emission_slope, co2, co2_reference, albedo_mean, albedo_gradient, albedo_ice, freezing, diffusivity, water_depth] =
            v
        else {
            return Err(format!(
                "expected {} parameters, got {}",
                Params::COUNT,
                v.len()
            ));
        };
        Ok(Params {
            solar_constant,
            obliquity,
            eccentricity,
            emission_at_zero,
            emission_slope,
            co2,
            co2_reference,
            albedo_mean,
            albedo_gradient,
            albedo_ice,
            freezing,
            diffusivity,
            water_depth,
        })
    }

    /// The parameters in the order of the fields.
    pub fn to_array(&self) -> [f64; Params::COUNT] {
        [
            self.solar_constant,
            self.obliquity,
            self.eccentricity,
            self.emission_at_zero,
            self.emission_slope,
            self.co2,
            self.co2_reference,
            self.albedo_mean,
            self.albedo_gradient,
            self.albedo_ice,
            self.freezing,
            self.diffusivity,
            self.water_depth,
        ]
    }

    /// `F = 5.35 ln(CO₂/CO₂ᵣ)`, W m⁻².
    pub fn co2_forcing(&self) -> f64 {
        CO2_FORCING * (self.co2 / self.co2_reference).ln()
    }

    /// Albedo of an ice-free surface at a latitude given by its sine.
    pub fn albedo_ice_free(&self, sin_latitude: f64) -> f64 {
        self.albedo_mean + self.albedo_gradient * p2(sin_latitude)
    }

    /// Check that the parameters describe a planet this model can solve.
    pub fn validate(&self) -> Result<(), String> {
        if self.to_array().iter().any(|v| !v.is_finite()) {
            return Err("every parameter must be a finite number".into());
        }
        let positive = [
            ("solar constant", self.solar_constant),
            ("emission slope B", self.emission_slope),
            ("CO2 concentration", self.co2),
            ("CO2 reference", self.co2_reference),
            ("diffusivity", self.diffusivity),
            ("water depth", self.water_depth),
        ];
        for (name, value) in positive {
            if value <= 0.0 {
                return Err(format!("the {name} must be positive, not {value}"));
            }
        }
        if !(0.0..=90.0).contains(&self.obliquity) {
            return Err("the obliquity must be between 0 and 90 degrees".into());
        }
        if !(0.0..1.0).contains(&self.eccentricity) {
            return Err("the eccentricity must be at least 0 and less than 1".into());
        }
        let ends = [self.albedo_ice_free(0.0), self.albedo_ice_free(1.0)];
        if ends
            .iter()
            .chain([&self.albedo_ice])
            .any(|a| !(0.0..=1.0).contains(a))
        {
            return Err("albedos must be between 0 and 1".into());
        }
        // The solver relies on ice never absorbing more than open ground.
        if ends.iter().any(|&a| a > self.albedo_ice) {
            return Err("ice must reflect at least as much as the ice-free surface".into());
        }
        Ok(())
    }
}

impl Default for Params {
    /// As `climlab.EBM_annual(a0=0.3, a2=0.078, ai=0.62)`, version 0.9.2, whose
    /// emission `A` is taken to hold at a pre-industrial 280 ppm of CO₂.
    fn default() -> Self {
        Params {
            solar_constant: 1365.2,
            obliquity: 23.446,
            eccentricity: 0.017236,
            emission_at_zero: 210.0,
            emission_slope: 2.0,
            co2: 280.0,
            co2_reference: 280.0,
            albedo_mean: 0.3,
            albedo_gradient: 0.078,
            albedo_ice: 0.62,
            freezing: -10.0,
            diffusivity: 0.555,
            water_depth: 10.0,
        }
    }
}

/// The second Legendre polynomial, `(3x² − 1)/2`.
fn p2(x: f64) -> f64 {
    0.5 * (3.0 * x * x - 1.0)
}

/// How the edge of the ice is treated.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum IceEdge {
    /// The edge lies where a straight line between neighbouring bands crosses
    /// the freezing temperature, and a band can be partly covered. The ice
    /// line then moves smoothly with the climate.
    #[default]
    Interpolated,
    /// A band is covered or not, as in climlab. The ice line then moves in
    /// steps of one band and sticks at each, so there are many spurious
    /// equilibria. Kept for comparing with climlab.
    PerBand,
}

/// Where a run starts from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Start<'a> {
    /// Hotter than any equilibrium: leads to the warmest one.
    Hot,
    /// `12 − 40 P₂(sin φ)` °C, climlab's default start: warm tropics and
    /// frozen poles, much like today.
    Today,
    /// Frozen everywhere and colder than any equilibrium: leads to the
    /// coldest one.
    Snowball,
    /// A temperature for each band, °C, south to north.
    Given(&'a [f64]),
}

/// The three kinds of climate the model has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Climate {
    /// Ice everywhere.
    Snowball = 0,
    /// Ice towards the poles.
    IceCaps = 1,
    /// No ice.
    IceFree = 2,
}

/// The state of the model and its energy budget, at one moment.
#[derive(Debug, Clone, PartialEq)]
pub struct State {
    /// Temperature of each band, °C.
    pub temperature: Vec<f64>,
    /// Albedo of each band.
    pub albedo: Vec<f64>,
    /// Sunlight reflected nowhere: absorbed by each band, W m⁻².
    pub absorbed: Vec<f64>,
    /// Longwave radiation to space from each band, W m⁻².
    pub emitted: Vec<f64>,
    /// Northward heat transport across each band edge, PW (n + 1 values).
    pub transport: Vec<f64>,
    /// Area-weighted mean temperature, °C.
    pub global_mean: f64,
    /// Latitude of the ice edge: 90 without ice, 0 if all is ice.
    pub ice_line_north: f64,
    /// The same for the southern hemisphere, −90 to 0.
    pub ice_line_south: f64,
    /// Share of the globe under ice.
    pub ice_area: f64,
    /// Steps of unlimited length taken to get here; 0 after stepping in time.
    pub iterations: usize,
}

impl State {
    // The budget can overflow even when the temperatures are all finite.
    fn checked(self) -> Result<Self, String> {
        crate::check_finite(&[
            self.global_mean,
            self.ice_line_north,
            self.ice_line_south,
            self.ice_area,
        ])?;
        for field in [
            &self.temperature,
            &self.albedo,
            &self.absorbed,
            &self.emitted,
            &self.transport,
        ] {
            crate::check_finite(field)?;
        }
        Ok(self)
    }

    /// Which of the three climates this is.
    pub fn climate(&self) -> Climate {
        if self.ice_area <= 0.0 {
            Climate::IceFree
        } else if self.ice_area >= 1.0 - 1e-12 {
            Climate::Snowball
        } else {
            Climate::IceCaps
        }
    }
}

/// Global means over time.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct History {
    /// Years since the start.
    pub years: Vec<f64>,
    /// Global mean temperature, °C.
    pub global_mean: Vec<f64>,
    /// Northern ice edge, degrees.
    pub ice_line: Vec<f64>,
    /// Absorbed minus emitted, W m⁻²: the heat going into the water layer.
    pub imbalance: Vec<f64>,
}

/// The parameter a sweep changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SweepVariable {
    /// The solar constant, W m⁻², in equal steps.
    SolarConstant = 0,
    /// CO₂, ppm, in equal ratios.
    Co2 = 1,
}

/// A change of climate found on a sweep.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tipping {
    /// 0 on the way out, 1 on the way back.
    pub leg: usize,
    /// The value of the swept parameter at which the climate changes.
    pub at: f64,
    /// The climate before.
    pub from: Climate,
    /// The climate after.
    pub to: Climate,
    /// Global mean temperature just before, °C.
    pub mean_before: f64,
    /// Global mean temperature just after, °C. A jump if it differs much.
    pub mean_after: f64,
    /// Northern ice edge just before, degrees.
    pub ice_line_before: f64,
    /// Northern ice edge just after, degrees.
    pub ice_line_after: f64,
}

/// One leg of a sweep, in the order it was walked.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Leg {
    /// Global mean temperature at each value, °C.
    pub global_mean: Vec<f64>,
    /// Northern ice edge at each value, degrees.
    pub ice_line: Vec<f64>,
}

/// Equilibria along a parameter and back again.
#[derive(Debug, Clone, PartialEq)]
pub struct Sweep {
    /// Parameter values from the first to the last, the order of leg 0. Leg 1
    /// visits them in reverse.
    pub values: Vec<f64>,
    /// The way out and the way back. Both are indexed like `values`, so the
    /// two legs can be compared at the same parameter value.
    pub legs: [Leg; 2],
    /// Where the climate changed kind, in the order met.
    pub tippings: Vec<Tipping>,
}

/// The model on a grid, for one set of parameters.
#[derive(Debug, Clone)]
pub struct LatitudeModel {
    params: Params,
    ice_edge: IceEdge,
    /// Band centres and edges, degrees.
    latitude: Vec<f64>,
    edges: Vec<f64>,
    sin_latitude: Vec<f64>,
    sin_edges: Vec<f64>,
    /// Share of the globe's area in each band; adds up to one.
    area: Vec<f64>,
    /// Sunlight relative to its global mean.
    sunlight: Vec<f64>,
    ice_free_albedo: Vec<f64>,
    /// Exchange with the band to the south and to the north, W m⁻² K⁻¹.
    south: Vec<f64>,
    north: Vec<f64>,
}

impl LatitudeModel {
    /// Set the model up on `bands` equal steps of latitude, an even number
    /// from 10 to 2000. 180 bands put the tipping points of the default
    /// parameters within 0.05 W m⁻² of the exact solution.
    pub fn new(params: Params, bands: usize) -> Result<Self, String> {
        params.validate()?;
        if !(10..=2000).contains(&bands) || bands % 2 == 1 {
            return Err(format!(
                "the number of bands must be even and from 10 to 2000, not {bands}"
            ));
        }
        let width = 180.0 / bands as f64;
        let edges: Vec<f64> = (0..=bands).map(|i| -90.0 + i as f64 * width).collect();
        let latitude: Vec<f64> = (0..bands)
            .map(|i| -90.0 + (i as f64 + 0.5) * width)
            .collect();
        let sine = |d: &f64| d.to_radians().sin();
        let sin_edges: Vec<f64> = edges.iter().map(sine).collect();
        let sin_latitude: Vec<f64> = latitude.iter().map(sine).collect();
        let area = sin_edges.windows(2).map(|e| 0.5 * (e[1] - e[0])).collect();
        // The annual mean is the same in both hemispheres: compute one.
        let tilt = params.obliquity.to_radians();
        let mut sunlight = vec![0.0; bands];
        for i in bands / 2..bands {
            sunlight[i] = insolation::band_mean(sin_edges[i], sin_edges[i + 1], tilt);
            sunlight[bands - 1 - i] = sunlight[i];
        }
        let step = width.to_radians();
        // Flux across an edge, −D cos φₑ ΔT/Δφ, spread over a band's cos φ Δφ.
        let exchange = |edge: usize, band: usize| {
            if edge == 0 || edge == bands {
                0.0
            } else {
                params.diffusivity * edges[edge].to_radians().cos()
                    / (latitude[band].to_radians().cos() * step * step)
            }
        };
        Ok(LatitudeModel {
            south: (0..bands).map(|i| exchange(i, i)).collect(),
            north: (0..bands).map(|i| exchange(i + 1, i)).collect(),
            ice_free_albedo: sin_latitude
                .iter()
                .map(|&x| params.albedo_ice_free(x))
                .collect(),
            params,
            ice_edge: IceEdge::default(),
            latitude,
            edges,
            sin_latitude,
            sin_edges,
            area,
            sunlight,
        })
    }

    /// Choose how the ice edge is treated.
    pub fn with_ice_edge(mut self, ice_edge: IceEdge) -> Self {
        self.ice_edge = ice_edge;
        self
    }

    /// Replace the distribution of sunlight: one value per band, relative to
    /// the global mean `S₀ / (4 √(1 − e²))`. For comparing with other models.
    pub fn with_sunlight(mut self, sunlight: &[f64]) -> Result<Self, String> {
        if sunlight.len() != self.bands() || sunlight.iter().any(|s| !s.is_finite() || *s < 0.0) {
            return Err("sunlight must be one non-negative number per band".into());
        }
        self.sunlight = sunlight.to_vec();
        Ok(self)
    }

    /// The parameters.
    pub fn params(&self) -> &Params {
        &self.params
    }

    /// Number of latitude bands.
    pub fn bands(&self) -> usize {
        self.latitude.len()
    }

    /// Centres of the bands, degrees, south to north.
    pub fn latitude(&self) -> &[f64] {
        &self.latitude
    }

    /// Edges of the bands, degrees: one more than there are bands.
    pub fn edges(&self) -> &[f64] {
        &self.edges
    }

    /// Share of the globe's area in each band.
    pub fn area(&self) -> &[f64] {
        &self.area
    }

    /// Sunlight arriving at each band, W m⁻².
    pub fn insolation(&self) -> Vec<f64> {
        let mean = self.mean_sunlight();
        self.sunlight.iter().map(|s| mean * s).collect()
    }

    /// Area-weighted mean of a value per band.
    pub fn mean(&self, values: &[f64]) -> f64 {
        values.iter().zip(&self.area).map(|(v, a)| v * a).sum()
    }

    fn mean_sunlight(&self) -> f64 {
        insolation::global_mean(self.params.solar_constant, self.params.eccentricity)
    }

    /// Share of band `i` that is under ice.
    fn ice_share(&self, t: &[f64], i: usize) -> f64 {
        let freezing = self.params.freezing;
        if self.ice_edge == IceEdge::PerBand {
            return if t[i] < freezing { 1.0 } else { 0.0 };
        }
        let n = t.len();
        let south = if i == 0 {
            t[i]
        } else {
            0.5 * (t[i - 1] + t[i])
        };
        let north = if i == n - 1 {
            t[i]
        } else {
            0.5 * (t[i] + t[i + 1])
        };
        // Almost every band is wholly on one side.
        if south >= freezing && t[i] >= freezing && north >= freezing {
            return 0.0;
        }
        if south < freezing && t[i] < freezing && north < freezing {
            return 1.0;
        }
        // Each half of the band has a straight temperature profile.
        let covered = |ta: f64, tb: f64, a: f64, sin_a: f64, sin_b: f64, b: f64| {
            let whole = sin_b - sin_a;
            match (ta < freezing, tb < freezing) {
                (true, true) => whole,
                (false, false) => 0.0,
                (a_frozen, _) => {
                    let edge = a + (b - a) * (freezing - ta) / (tb - ta);
                    let to_edge = edge.to_radians().sin() - sin_a;
                    if a_frozen {
                        to_edge
                    } else {
                        whole - to_edge
                    }
                }
            }
        };
        let (lat, sin_lat) = (self.latitude[i], self.sin_latitude[i]);
        let ice = covered(south, t[i], self.edges[i], self.sin_edges[i], sin_lat, lat)
            + covered(
                t[i],
                north,
                lat,
                sin_lat,
                self.sin_edges[i + 1],
                self.edges[i + 1],
            );
        (ice / (self.sin_edges[i + 1] - self.sin_edges[i])).clamp(0.0, 1.0)
    }

    fn albedo(&self, t: &[f64], i: usize) -> f64 {
        let free = self.ice_free_albedo[i];
        free + (self.params.albedo_ice - free) * self.ice_share(t, i)
    }

    /// Latitude of the edge nearest the equator, as a distance from it.
    fn ice_line(&self, t: &[f64], northern: bool) -> f64 {
        let n = t.len();
        let freezing = self.params.freezing;
        let at = |k: usize| if northern { n / 2 + k } else { n / 2 - 1 - k };
        let Some(k) = (0..n / 2).find(|&k| t[at(k)] < freezing) else {
            return 90.0;
        };
        if k == 0 {
            // The band next to the equator: its edge is at the equator.
            return 0.0;
        }
        let (inner, outer) = (at(k - 1), at(k));
        match self.ice_edge {
            IceEdge::PerBand => k as f64 * 180.0 / n as f64,
            IceEdge::Interpolated => {
                let part = (freezing - t[inner]) / (t[outer] - t[inner]);
                (self.latitude[inner] + part * (self.latitude[outer] - self.latitude[inner])).abs()
            }
        }
    }

    /// Energy budget, ice edge and means that go with a temperature profile.
    pub fn diagnose(&self, temperature: Vec<f64>) -> State {
        let p = &self.params;
        let forcing = p.co2_forcing();
        let sunlight = self.insolation();
        let n = self.bands();
        let t = &temperature;
        let ice: Vec<f64> = (0..n).map(|i| self.ice_share(t, i)).collect();
        let albedo: Vec<f64> = (0..n).map(|i| self.albedo(t, i)).collect();
        let step = PI / n as f64;
        State {
            absorbed: sunlight
                .iter()
                .zip(&albedo)
                .map(|(q, a)| q * (1.0 - a))
                .collect(),
            emitted: t
                .iter()
                .map(|t| p.emission_at_zero + p.emission_slope * t - forcing)
                .collect(),
            // H = −2π a² D cos φ ∂T/∂φ
            transport: (0..=n)
                .map(|e| {
                    if e == 0 || e == n {
                        return 0.0;
                    }
                    let gradient = (t[e] - t[e - 1]) / step;
                    let circle = 2.0 * PI * EARTH_RADIUS * EARTH_RADIUS;
                    -circle * self.edges[e].to_radians().cos() * p.diffusivity * gradient * 1e-15
                })
                .collect(),
            global_mean: self.mean(t),
            ice_line_north: self.ice_line(t, true),
            ice_line_south: -self.ice_line(t, false),
            ice_area: self.mean(&ice),
            iterations: 0,
            albedo,
            temperature,
        }
    }

    /// The temperature profile a [`Start`] stands for.
    fn initial(&self, start: Start) -> Result<Vec<f64>, String> {
        let p = &self.params;
        let n = self.bands();
        let sunlight = self.insolation();
        // Uniform temperature at which a band would balance on its own.
        let balance =
            |absorbed: f64| (absorbed - p.emission_at_zero + p.co2_forcing()) / p.emission_slope;
        Ok(match start {
            Start::Hot => {
                let most = (0..n)
                    .map(|i| sunlight[i] * (1.0 - self.ice_free_albedo[i]))
                    .fold(f64::MIN, f64::max);
                vec![balance(most); n]
            }
            Start::Snowball => {
                let least = sunlight.iter().fold(f64::MAX, |a, &b| a.min(b));
                vec![balance(least * (1.0 - p.albedo_ice)).min(p.freezing - 1.0); n]
            }
            Start::Today => self
                .sin_latitude
                .iter()
                .map(|&x| 12.0 - 40.0 * p2(x))
                .collect(),
            Start::Given(t) => {
                if t.len() != n || t.iter().any(|v| !v.is_finite()) {
                    return Err(format!("the start must be {n} finite temperatures"));
                }
                t.to_vec()
            }
        })
    }

    /// Prepare steps of `years`; infinity for steps of unlimited length.
    fn stepper(&self, years: f64) -> Stepper<'_> {
        let p = &self.params;
        let storage = p.water_depth * WATER_HEAT_CAPACITY / (years * SECONDS_PER_YEAR);
        let n = self.bands();
        // Forward elimination of the tridiagonal matrix (Thomas algorithm).
        let mut pivot = vec![0.0; n];
        let mut upper = vec![0.0; n];
        for i in 0..n {
            let diagonal = storage + p.emission_slope + self.south[i] + self.north[i];
            let carried = if i == 0 {
                0.0
            } else {
                self.south[i] * upper[i - 1]
            };
            pivot[i] = 1.0 / (diagonal - carried);
            upper[i] = self.north[i] * pivot[i];
        }
        Stepper {
            model: self,
            storage,
            source: p.co2_forcing() - p.emission_at_zero,
            mean_sunlight: self.mean_sunlight(),
            pivot,
            upper,
            next: vec![0.0; n],
        }
    }

    /// Steps of unlimited length until nothing changes.
    fn relax(&self, mut t: Vec<f64>) -> Result<State, String> {
        let mut stepper = self.stepper(f64::INFINITY);
        for iteration in 1..=MAX_ITERATIONS {
            if stepper.step(&mut t)? < CONVERGED {
                let mut state = self.diagnose(t);
                state.iterations = iteration;
                return state.checked();
            }
        }
        Err(format!(
            "no equilibrium within {MAX_ITERATIONS} steps: the climate is at a tipping point"
        ))
    }

    /// The equilibrium that a start leads to.
    ///
    /// From [`Start::Today`] and [`Start::Given`] the model first steps
    /// through 20 years in time, because unlimited steps could lead an
    /// arbitrary start to another equilibrium than time does.
    pub fn equilibrium(&self, start: Start) -> Result<State, String> {
        let mut t = self.initial(start)?;
        if matches!(start, Start::Today | Start::Given(_)) {
            let mut stepper = self.stepper(SETTLING_STEP);
            for _ in 0..SETTLING_STEPS {
                stepper.step(&mut t)?;
            }
        }
        self.relax(t)
    }

    /// Step through time. Returns the last state and the global means at the
    /// start and after every step.
    pub fn transient(
        &self,
        start: Start,
        step_years: f64,
        steps: usize,
    ) -> Result<(State, History), String> {
        if !(step_years.is_finite() && step_years > 0.0) {
            return Err(format!("the time step must be positive, not {step_years}"));
        }
        if steps > 1_000_000 {
            return Err("at most a million steps".into());
        }
        let mut t = self.initial(start)?;
        let mut stepper = self.stepper(step_years);
        let mut history = History::default();
        let mut note = |step: usize, t: &[f64]| -> Result<(), String> {
            let absorbed: f64 = (0..t.len())
                .map(|i| self.area[i] * self.sunlight[i] * (1.0 - self.albedo(t, i)))
                .sum();
            let mean = self.mean(t);
            let p = &self.params;
            let emitted = p.emission_at_zero + p.emission_slope * mean - p.co2_forcing();
            let years = step as f64 * step_years;
            let ice_line = self.ice_line(t, true);
            let imbalance = absorbed * self.mean_sunlight() - emitted;
            crate::check_finite(&[years, mean, ice_line, imbalance])?;
            history.years.push(years);
            history.global_mean.push(mean);
            history.ice_line.push(ice_line);
            history.imbalance.push(imbalance);
            Ok(())
        };
        note(0, &t)?;
        for step in 1..=steps {
            stepper.step(&mut t)?;
            note(step, &t)?;
        }
        Ok((self.diagnose(t).checked()?, history))
    }

    /// Change one parameter slowly from `first` to `last` and back, letting
    /// the climate reach equilibrium at each of `points` values and starting
    /// each from the one before. Where the climate changes kind, the value at
    /// which it does is narrowed down by bisection, to a millionth of the
    /// range.
    pub fn sweep(
        &self,
        variable: SweepVariable,
        first: f64,
        last: f64,
        points: usize,
        start: Start,
    ) -> Result<Sweep, String> {
        if !(first.is_finite() && last.is_finite() && first > 0.0 && last > 0.0 && first != last) {
            return Err("a sweep needs two different positive ends".into());
        }
        if !(2..=2000).contains(&points) {
            return Err(format!("a sweep takes 2 to 2000 points, not {points}"));
        }
        // `x` runs from 0 to 1 along the sweep.
        let value = |x: f64| match variable {
            _ if x == 1.0 => last,
            SweepVariable::SolarConstant => first + (last - first) * x,
            SweepVariable::Co2 => first * (last / first).powf(x),
        };
        let at = |x: f64| {
            let mut model = self.clone();
            match variable {
                SweepVariable::SolarConstant => model.params.solar_constant = value(x),
                SweepVariable::Co2 => model.params.co2 = value(x),
            }
            model
        };
        let position = |i: usize| i as f64 / (points - 1) as f64;
        let mut sweep = Sweep {
            values: (0..points).map(|i| value(position(i))).collect(),
            legs: [Leg::default(), Leg::default()],
            tippings: Vec::new(),
        };
        let mut state = at(0.0).equilibrium(start)?;
        let mut x = 0.0;
        for leg in 0..2 {
            for k in 0..points {
                let target = position(if leg == 0 { k } else { points - 1 - k });
                let next = at(target).relax(state.temperature.clone())?;
                // More than one change can lie within one step.
                while state.climate() != next.climate() {
                    let (mut low, mut high, mut after) = (x, target, next.clone());
                    while (high - low).abs() > 1e-6 {
                        let middle = 0.5 * (low + high);
                        let trial = at(middle).relax(state.temperature.clone())?;
                        if trial.climate() == state.climate() {
                            (low, state) = (middle, trial);
                        } else {
                            (high, after) = (middle, trial);
                        }
                    }
                    sweep.tippings.push(Tipping {
                        leg,
                        at: value(high),
                        from: state.climate(),
                        to: after.climate(),
                        mean_before: state.global_mean,
                        mean_after: after.global_mean,
                        ice_line_before: state.ice_line_north,
                        ice_line_after: after.ice_line_north,
                    });
                    (x, state) = (high, after);
                }
                (x, state) = (target, next);
                sweep.legs[leg].global_mean.push(state.global_mean);
                sweep.legs[leg].ice_line.push(state.ice_line_north);
            }
        }
        sweep.legs[1].global_mean.reverse();
        sweep.legs[1].ice_line.reverse();
        Ok(sweep)
    }
}

/// The implicit step, with the matrix already eliminated.
struct Stepper<'a> {
    model: &'a LatitudeModel,
    /// `C/Δt`, W m⁻² K⁻¹.
    storage: f64,
    /// `F − A`, W m⁻².
    source: f64,
    mean_sunlight: f64,
    pivot: Vec<f64>,
    upper: Vec<f64>,
    next: Vec<f64>,
}

impl Stepper<'_> {
    /// Advance `t` by one step; returns the largest change, K.
    fn step(&mut self, t: &mut [f64]) -> Result<f64, String> {
        let m = self.model;
        let n = t.len();
        let mut carried = 0.0;
        for i in 0..n {
            let absorbed = self.mean_sunlight * m.sunlight[i] * (1.0 - m.albedo(t, i));
            let right = self.storage * t[i] + absorbed + self.source;
            carried = (right + m.south[i] * carried) * self.pivot[i];
            self.next[i] = carried;
        }
        let mut change = 0.0_f64;
        let mut beyond = 0.0;
        for i in (0..n).rev() {
            beyond = self.next[i] + self.upper[i] * beyond;
            // max ignores a NaN and could report zero change at every latitude.
            let delta = (beyond - t[i]).abs();
            crate::check_finite(&[delta])?;
            change = change.max(delta);
            t[i] = beyond;
        }
        Ok(change)
    }
}
