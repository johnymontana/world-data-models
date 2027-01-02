//! The model itself: one member, one scenario, stepped a year at a time.
//!
//! Each step takes the state at the start of a year (a *timebound*) and the
//! emissions during it, and produces the state at the end. The stages are
//! those of FaIR's main loop (Leach et al. 2021; Smith et al. 2024), in the
//! same order:
//!
//! 1. **Lifetime scaling.** Each greenhouse gas decays `α` times slower
//!    than in the pre-industrial atmosphere. For CO₂ (and N₂O) `α` follows
//!    from the state of the carbon cycle; for methane it follows from
//!    atmospheric chemistry. See [`alpha_scaling`] and [`alpha_methane`].
//! 2. **Gas cycle.** Emissions are added to up to four atmospheric boxes,
//!    each of which decays at its own rate. See [`step_gas_boxes`].
//! 3. **Greenhouse gas forcing** from concentrations, with the fits of
//!    Meinshausen et al. (2020). See [`ghg_forcing`].
//! 4. **Aerosol–radiation interactions**, linear in emissions.
//! 5. **Aerosol–cloud interactions**, logarithmic in emissions.
//! 6. **Equivalent effective stratospheric chlorine** from the halogenated
//!    gases. See [`eesc_term`].
//! 7. **Ozone** forcing, linear in precursors and with a temperature
//!    feedback (Thornhill et al. 2021), then the other linear forcings:
//!    light-absorbing particles on snow, stratospheric water vapour from
//!    methane, land use, and contrails.
//! 8. **Energy balance.** The forcings are summed and passed to the
//!    [`crate::EnergyBalance`] model, which returns the temperatures at the
//!    end of the year.
//!
//! The arithmetic is written in the same order as the Python reference, down
//! to the order in which species are added up, because the port is tested
//! against the reference to a relative error of 1e-10.

use crate::constants::{meinshausen as m, EARTH_RADIUS, MASS_ATMOSPHERE, MOLECULAR_WEIGHT_AIR};
use crate::constants::{N_GAS_BOXES, SECONDS_PER_YEAR, TIMESTEP};
use crate::energy_balance::{ClimateConfig, EnergyBalance};
use crate::scenario::Scenario;
use crate::species::{InputMode, Property as P, SpeciesKind, SpeciesTable};
use crate::sum::{nan_sum, pairwise_sum, SparseSum};
use crate::Error;

/// Which release of the Python model to follow where they differ.
///
/// The two agree to better than one part in 10⁷ in temperature, forcing
/// and concentrations. They differ in three places:
///
/// * **Gas boxes.** 2.2 computes the fraction of a box that decays in a year
///   as `1 − exp(−x)`, 2.3 as `−expm1(−x)`. For CO₂'s permanent box `x` is
///   about 1e-9, where the first form keeps only seven significant digits
///   and its result changes with the last bit of `exp`.
/// * **Ocean heat content and top-of-atmosphere imbalance.** 2.2 diagnoses
///   the imbalance from forcing and temperatures and integrates it to get
///   the heat content; 2.3 adds up the heat stored in the layers and
///   differentiates it, which conserves energy. The two heat contents
///   differ by up to a few percent.
/// * **Noise covariance** of stochastic runs (same quantity, more robust
///   formula in 2.3). This port always uses the 2.3 formula.
///
/// # Reproducibility
///
/// With either choice a native build on a platform whose C library is glibc
/// reproduces the Python package bit for bit, provided NumPy used the C
/// library's `exp` and `log` too and SciPy used OpenBLAS's `SkylakeX` kernel
/// (see `validation/fair/README.md`). Where
/// `exp`, `expm1` and `log` round differently, as in WebAssembly, `V2_3`
/// results change in the last few bits (parts in 10¹⁴ of each series'
/// range), while `V2_2` results change by parts in 10⁹ to 10⁶, because of
/// the cancellation described above. Python FaIR 2.2 has the same
/// sensitivity: it differs from itself by 2e-6 in temperature between
/// NumPy's vectorised and scalar `exp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Reference {
    /// FaIR 2.2 (validated against 2.2.5).
    V2_2,
    /// FaIR 2.3 (validated against 2.3.0). The default: its results do not
    /// depend on the last bit of the platform's `exp`.
    #[default]
    V2_3,
}

/// How the methane lifetime responds to the state of the atmosphere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Ch4Method {
    /// The generic scaling of Leach et al. (2021), as for other gases.
    Leach2021,
    /// The chemistry-based scaling of Thornhill et al. (2021): the lifetime
    /// depends on emissions of NOx, VOC and other reactive gases, on
    /// concentrations of CH₄, N₂O and stratospheric chlorine, and on
    /// temperature. The calibration in the scenario pack assumes this.
    #[default]
    Thornhill2021,
}

/// Lifetime scaling `α` of a greenhouse gas (Leach et al. 2021, eqs. 4 and 5).
///
/// The 100-year time-integrated airborne fraction is taken to vary linearly
/// with the gas already taken up by land and ocean, with warming, and with
/// the airborne burden:
///
/// ```text
/// iIRF₁₀₀ = r₀ + r_U (cumulative − airborne) + r_T T + r_A airborne
/// α = g₀ exp(iIRF₁₀₀ / g₁)
/// ```
///
/// `g₀` and `g₁` are constants chosen so that `α = 1` in the unperturbed
/// state (defined below eq. 5 in the paper). `iIRF₁₀₀` is capped at 100 years; FaIR's cap sets a value that
/// reaches the cap exactly to zero, and so does this. A species whose
/// `g₀ exp(…)` is undefined (CF₄, which is treated as inert) has `α = 1`.
#[inline]
#[allow(clippy::too_many_arguments)]
pub fn alpha_scaling(
    airborne: f64,
    cumulative: f64,
    temperature: f64,
    g0: f64,
    g1: f64,
    iirf_0: f64,
    iirf_airborne: f64,
    iirf_temperature: f64,
    iirf_uptake: f64,
) -> f64 {
    const IIRF_MAX: f64 = 100.0;
    let iirf = iirf_0
        + iirf_uptake * (cumulative - airborne)
        + iirf_temperature * temperature
        + iirf_airborne * airborne;
    let over = if iirf > IIRF_MAX { 1.0 } else { 0.0 };
    let under = if iirf < IIRF_MAX { 1.0 } else { 0.0 };
    let iirf = over * IIRF_MAX + iirf * under;
    let alpha = g0 * (iirf / g1).exp();
    if alpha.is_nan() {
        1.0
    } else {
        alpha
    }
}

/// `fmax` as in C: the larger of two numbers, ignoring a NaN.
#[inline]
fn fmax(a: f64, b: f64) -> f64 {
    a.max(b)
}

/// Lifetime scaling of methane from atmospheric chemistry (Thornhill et al.
/// 2021, as implemented in FaIR).
///
/// Each reactive species scales the lifetime by `1 + s·Δ`, where `Δ` is its
/// emission or concentration above pre-industrial and `s` its sensitivity;
/// warming scales it by `1 + s_T·T`. The factors multiply, so their logarithms
/// add:
///
/// ```text
/// ln α = Σ ln(1 + sᵢ ΔEᵢ) + Σ ln(1 + sⱼ ΔCⱼ) + ln(1 + s_T T)
/// ```
///
/// `log_terms` holds the first two sums. Each logarithm is floored at
/// `ln 0.01`. (The reference also compares `1 + s_T T` itself with
/// `ln 0.01`, which is reproduced here; it never matters in practice.)
#[inline]
pub fn alpha_methane(log_terms: f64, temperature: f64, temperature_sensitivity: f64) -> f64 {
    let log_floor = 0.01_f64.ln();
    (log_terms + fmax(1.0 + temperature * temperature_sensitivity, log_floor).ln()).exp()
}

/// One factor of the methane lifetime: `max(ln(1 + sensitivity·excess), ln 0.01)`.
#[inline]
pub fn methane_log_term(excess: f64, sensitivity: f64) -> f64 {
    fmax((1.0 + excess * sensitivity).ln(), 0.01_f64.ln())
}

/// Advance the atmospheric boxes of one gas by a year (Leach et al. 2021,
/// eq. 2) and return the new airborne burden.
///
/// Box `b` receives the share `a_b` of the emissions `E` above
/// pre-industrial and decays with lifetime `α τ_b`. With the emission rate
/// constant over the year the exact solution is
///
/// ```text
/// R_b(t+1) = a_b E α τ_b (1 − e^(−1/(α τ_b))) + R_b(t) e^(−1/(α τ_b))
/// ```
///
/// Boxes with `a_b = 0` stay empty and are skipped.
#[inline]
pub fn step_gas_boxes(
    emissions: f64,
    alpha: f64,
    partition_fraction: &[f64; N_GAS_BOXES],
    lifetime: &[f64; N_GAS_BOXES],
    boxes: &mut [f64; N_GAS_BOXES],
    reference: Reference,
) -> f64 {
    let mut airborne = 0.0;
    for b in 0..N_GAS_BOXES {
        if partition_fraction[b] == 0.0 && boxes[b] == 0.0 {
            airborne += 0.0;
            continue;
        }
        let decay_rate = TIMESTEP / (alpha * lifetime[b]);
        let decay_factor = (-decay_rate).exp();
        let decayed = match reference {
            Reference::V2_2 => 1.0 - decay_factor,
            Reference::V2_3 => -(-decay_rate).exp_m1(),
        };
        boxes[b] = partition_fraction[b] * emissions * 1.0 / decay_rate * decayed * TIMESTEP
            + boxes[b] * decay_factor;
        airborne += boxes[b];
    }
    airborne
}

/// Effective radiative forcing of CO₂, CH₄ and N₂O (Meinshausen et al. 2020,
/// Table 3), before scaling. Returns `(co2, ch4, n2o)` in W m⁻².
///
/// The fits account for the overlap between the gases' absorption bands:
///
/// ```text
/// F_CO2 = (α' + c₁ √N) ln(C / C₀),   α' = d₁ + a₁ (C − C₀)² + b₁ (C − C₀)
/// F_CH4 = (a₃ √M + b₃ √N + d₃) (√M − √M₀)
/// F_N2O = (a₂ √C + b₂ √N + c₂ √M + d₂) (√N − √N₀)
/// ```
///
/// with `C`, `M`, `N` the CO₂ (ppm), CH₄ (ppb) and N₂O (ppb) concentrations
/// and subscript 0 the reference concentrations. `α'` is held at `d₁` below
/// `C₀` and at its maximum above `C₀ − b₁/(2a₁)`.
#[inline]
pub fn ghg_forcing(
    co2: f64,
    ch4: f64,
    n2o: f64,
    co2_ref: f64,
    ch4_ref: f64,
    n2o_ref: f64,
) -> (f64, f64, f64) {
    let ca_max = co2_ref - m::B1 / (2.0 * m::A1);
    let alpha_p = if co2_ref < co2 && co2 <= ca_max {
        let excess = co2 - co2_ref;
        m::D1 + m::A1 * (excess * excess) + m::B1 * excess
    } else if co2 <= co2_ref {
        m::D1
    } else if co2 > ca_max {
        m::D1 - m::B1 * m::B1 / (4.0 * m::A1)
    } else {
        f64::NAN
    };
    let alpha_n2o = m::C1 * n2o.sqrt();
    let f_co2 = (alpha_p + alpha_n2o) * (co2 / co2_ref).ln();
    let f_ch4 = (m::A3 * ch4.sqrt() + m::B3 * n2o.sqrt() + m::D3) * (ch4.sqrt() - ch4_ref.sqrt());
    let f_n2o = (m::A2 * co2.sqrt() + m::B2 * n2o.sqrt() + m::C2 * ch4.sqrt() + m::D2)
        * (n2o.sqrt() - n2o_ref.sqrt());
    (f_co2, f_ch4, f_n2o)
}

/// Contribution of one halogenated gas to equivalent effective
/// stratospheric chlorine (Newman et al. 2007):
///
/// ```text
/// EESC = Σ (n_Cl + 45 n_Br) C · f / f_CFC11 · f_CFC11
/// ```
///
/// `C` is the concentration in ppt, `n` the number of chlorine or bromine
/// atoms per molecule, `f` the fraction released in the stratosphere and 45
/// the ozone-destroying power of bromine relative to chlorine.
#[inline]
pub fn eesc_term(
    concentration: f64,
    cl_atoms: f64,
    br_atoms: f64,
    release: f64,
    release_cfc11: f64,
) -> f64 {
    const BR_CL_RATIO: f64 = 45.0;
    (cl_atoms * concentration * release / release_cfc11
        + BR_CL_RATIO * br_atoms * concentration * release / release_cfc11)
        * release_cfc11
}

/// Roles of the species, worked out once from the species table.
#[derive(Debug, Clone)]
pub(crate) struct Layout {
    n: usize,
    co2: Option<usize>,
    ch4: Option<usize>,
    n2o: Option<usize>,
    /// Greenhouse gases whose concentration is computed from emissions.
    gases: Vec<usize>,
    minor: Vec<usize>,
    chem_emis: Vec<usize>,
    chem_conc: Vec<usize>,
    halogens: Vec<usize>,
    cfc11: Option<usize>,
    eesc: Option<usize>,
    ari: Option<usize>,
    aci: Option<usize>,
    ozone: Option<usize>,
    lapsi: Option<usize>,
    h2o: Option<usize>,
    land_use: Option<usize>,
    contrails: Option<usize>,
    /// Contributors to aerosol–radiation forcing in species order; the flag
    /// says whether the driver is the emission (else the concentration).
    ari_terms: Vec<(usize, bool)>,
    ari_sum: SparseSum,
    aci_sum: SparseSum,
}

impl Layout {
    pub(crate) fn new(species: &SpeciesTable) -> Result<Self, Error> {
        let n = species.len();
        let kinds = species.kinds();
        let of = |kind| species.first_of(kind);
        let mut layout = Self {
            n,
            co2: of(SpeciesKind::Co2),
            ch4: of(SpeciesKind::Ch4),
            n2o: of(SpeciesKind::N2o),
            gases: Vec::new(),
            minor: Vec::new(),
            chem_emis: Vec::new(),
            chem_conc: Vec::new(),
            halogens: Vec::new(),
            cfc11: of(SpeciesKind::Cfc11),
            eesc: of(SpeciesKind::Eesc),
            ari: of(SpeciesKind::Ari),
            aci: of(SpeciesKind::Aci),
            ozone: of(SpeciesKind::Ozone),
            lapsi: of(SpeciesKind::Lapsi),
            h2o: of(SpeciesKind::StratosphericWaterVapour),
            land_use: of(SpeciesKind::LandUse),
            contrails: of(SpeciesKind::Contrails),
            ari_terms: Vec::new(),
            ari_sum: SparseSum::new(n, &[]),
            aci_sum: SparseSum::new(n, &[]),
        };
        for (s, &kind) in kinds.iter().enumerate() {
            let mode = species.input_modes()[s];
            if mode == InputMode::Concentration {
                return Err(Error::new(format!(
                    "{:?} is concentration-driven, which this port does not support",
                    species.names()[s]
                )));
            }
            if species.greenhouse_gas()[s] {
                if mode == InputMode::Forcing {
                    return Err(Error::new(format!(
                        "{:?} is a greenhouse gas with prescribed forcing, which this \
                         port does not support",
                        species.names()[s]
                    )));
                }
                layout.gases.push(s);
                if kind.is_minor_greenhouse_gas() {
                    layout.minor.push(s);
                }
            }
            if species.chemistry_from_emissions()[s] {
                layout.chem_emis.push(s);
            }
            if species.chemistry_from_concentration()[s] {
                layout.chem_conc.push(s);
            }
            if matches!(kind, SpeciesKind::Cfc11 | SpeciesKind::OtherHalogen) {
                layout.halogens.push(s);
            }
        }
        if !layout.gases.is_empty()
            && (layout.co2.is_none() || layout.ch4.is_none() || layout.n2o.is_none())
        {
            return Err(Error::new(
                "greenhouse gas forcing needs CO2, CH4 and N2O among the species",
            ));
        }
        // FaIR also lists stratospheric chlorine as a contributor to
        // aerosol forcing but evaluates those steps before its concentration
        // is known, so the term drops out; it is left out here as well.
        for s in 0..n {
            if species.chemistry_from_emissions()[s] {
                layout.ari_terms.push((s, true));
            } else if species.chemistry_from_concentration()[s] && Some(s) != layout.eesc {
                layout.ari_terms.push((s, false));
            }
        }
        let positions: Vec<usize> = layout.ari_terms.iter().map(|t| t.0).collect();
        layout.ari_sum = SparseSum::new(n, &positions);
        layout.aci_sum = SparseSum::new(n, &layout.chem_emis);
        if layout.eesc.is_some() && layout.cfc11.is_none() {
            return Err(Error::new("EESC needs CFC-11 among the species"));
        }
        Ok(layout)
    }

    /// Every `(property, species)` a run reads and has no meaning without.
    ///
    /// The species table marks what does not apply to a species with `nan`.
    /// Where a value does apply, the reference arithmetic would drop the term
    /// it belongs to, so [`crate::Ensemble`] refuses to run without it. The
    /// calibration may supply a value that the table lacks.
    pub(crate) fn required_properties(
        &self,
        species: &SpeciesTable,
        ch4_method: Ch4Method,
    ) -> Vec<(P, usize)> {
        let mut out = Vec::new();
        let mut need = |s: usize, list: &[P]| out.extend(list.iter().map(|&p| (p, s)));
        let chemical_methane = ch4_method == Ch4Method::Thornhill2021 && self.ch4.is_some();
        for s in 0..self.n {
            let kind = species.kinds()[s];
            if self.gases.contains(&s) {
                need(
                    s,
                    &[
                        P::PartitionFraction0,
                        P::PartitionFraction1,
                        P::PartitionFraction2,
                        P::PartitionFraction3,
                        P::UnperturbedLifetime0,
                        P::UnperturbedLifetime1,
                        P::UnperturbedLifetime2,
                        P::UnperturbedLifetime3,
                        P::MolecularWeight,
                        P::BaselineConcentration,
                        P::BaselineEmissions,
                        P::ForcingReferenceConcentration,
                    ],
                );
                if chemical_methane && Some(s) == self.ch4 {
                    need(s, &[P::LifetimeTemperatureSensitivity]);
                } else {
                    need(
                        s,
                        &[
                            P::Iirf0,
                            P::IirfAirborne,
                            P::IirfUptake,
                            P::IirfTemperature,
                            P::G0,
                            P::G1,
                        ],
                    );
                }
                if kind.is_minor_greenhouse_gas() {
                    need(s, &[P::GreenhouseGasRadiativeEfficiency]);
                }
            }
            if self.eesc.is_some() && self.halogens.contains(&s) {
                need(s, &[P::ClAtoms, P::BrAtoms, P::FractionalRelease]);
            }

            // contributions to the forcing of other species
            let emitted = self.chem_emis.contains(&s);
            if emitted {
                need(s, &[P::BaselineEmissions]);
                if self.lapsi.is_some() {
                    need(s, &[P::LapsiRadiativeEfficiency]);
                }
            }
            if self.chem_conc.contains(&s) {
                need(s, &[P::BaselineConcentration]);
                if self.h2o.is_some() && Some(s) != self.eesc {
                    need(s, &[P::H2oStratosphericFactor]);
                }
            }
            if emitted || self.chem_conc.contains(&s) {
                if chemical_methane {
                    need(s, &[P::Ch4LifetimeChemicalSensitivity]);
                }
                if self.ozone.is_some() {
                    need(s, &[P::OzoneRadiativeEfficiency]);
                }
                // stratospheric chlorine takes no part in aerosol forcing
                if self.ari.is_some() && Some(s) != self.eesc {
                    need(s, &[P::ErfariRadiativeEfficiency]);
                }
                if self.aci.is_some() && Some(s) != self.eesc {
                    need(s, &[P::AciShape]);
                }
            }
            if self.contrails.is_some() && (emitted || kind == SpeciesKind::NoxAviation) {
                need(s, &[P::ContrailsRadiativeEfficiency]);
            }
            if self.land_use.is_some()
                && matches!(kind, SpeciesKind::Co2Ffi | SpeciesKind::Co2Afolu)
            {
                need(s, &[P::LandUseCumulativeEmissionsToForcing]);
            }

            // the species' own forcing
            let calculated = self.gases.contains(&s)
                || [
                    self.ari,
                    self.aci,
                    self.ozone,
                    self.lapsi,
                    self.h2o,
                    self.land_use,
                    self.contrails,
                ]
                .contains(&Some(s));
            if calculated {
                need(s, &[P::ForcingScale, P::TroposphericAdjustment]);
            }
            if calculated || species.input_modes()[s] == InputMode::Forcing {
                need(s, &[P::ForcingEfficacy, P::ForcingTemperatureFeedback]);
            }
            if Some(s) == self.aci {
                need(s, &[P::AciScale]);
            }
        }
        out
    }
}

/// How a gas's lifetime scaling is found each step.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Scaling {
    /// `α` does not change: decay factors are worked out once.
    Fixed,
    /// The generic state-dependent scaling.
    Dynamic,
    /// Methane with chemistry.
    Methane,
}

#[derive(Debug, Clone)]
struct Gas {
    s: usize,
    scaling: Scaling,
    baseline_emissions: f64,
    baseline_concentration: f64,
    concentration_per_emission: f64,
    pf: [f64; N_GAS_BOXES],
    lifetime: [f64; N_GAS_BOXES],
    /// For fixed scaling: `exp(−x)`, `x` and `1 − exp(−x)` per box.
    decay_factor: [f64; N_GAS_BOXES],
    decay_rate: [f64; N_GAS_BOXES],
    decayed: [f64; N_GAS_BOXES],
    g0: f64,
    g1: f64,
    iirf_0: f64,
    iirf_airborne: f64,
    iirf_temperature: f64,
    iirf_uptake: f64,
}

/// A linear forcing: the species whose driver has a non-zero coefficient.
#[derive(Debug, Clone, Default)]
struct Linear {
    target: usize,
    scale: f64,
    /// `(species, coefficient, baseline)`
    terms: Vec<(usize, f64, f64)>,
}

impl Linear {
    fn new(target: usize, scale: f64, coefficient: &[f64], baseline: Option<&[f64]>) -> Self {
        let terms = coefficient
            .iter()
            .enumerate()
            .filter(|(_, c)| **c != 0.0 && !c.is_nan())
            .map(|(s, &c)| (s, c, baseline.map_or(0.0, |b| b[s])))
            .collect();
        Self {
            target,
            scale,
            terms,
        }
    }

    /// `nansum((driver − baseline) · coefficient · scale)` over all species.
    #[inline]
    fn eval(&self, driver: &[f64], scratch: &mut [f64], cleaned: &mut [f64]) -> f64 {
        let term = |&(s, c, b): &(usize, f64, f64)| (driver[s] - b) * c * self.scale;
        match self.terms.as_slice() {
            [] => 0.0,
            [only] => {
                let value = term(only);
                if value.is_nan() {
                    0.0
                } else {
                    value
                }
            }
            terms => {
                scratch.fill(0.0);
                for t in terms {
                    scratch[t.0] = term(t);
                }
                nan_sum(scratch, cleaned)
            }
        }
    }
}

/// A halogenated greenhouse gas, whose forcing is linear in its
/// concentration: `F = (C − C_ref) · efficiency · 0.001 · scale − offset`
/// (the 0.001 converts ppt to ppb).
#[derive(Debug, Clone, Copy)]
struct Minor {
    s: usize,
    /// Column in the shared trajectories, for a gas with a fixed lifetime.
    column: usize,
    reference: f64,
    efficiency: f64,
    scale: f64,
    offset: f64,
}

/// Concentration below which a halogenated gas counts as used up, in ppt.
///
/// Zero would be too strict: where emissions stop, a baseline concentration
/// and baseline emissions that do not quite match leave a trace below zero.
/// It is at most 1.6e-5 ppt in the published scenarios (CH₂Cl₂) and 2.1e-5
/// ppt with every halogenated emission set to zero from 1750 on (SO₂F₂).
pub(crate) const MINOR_GAS_USED_UP: f64 = -1e-3;

impl Minor {
    #[inline]
    fn forcing(&self, concentration: f64) -> f64 {
        (concentration - self.reference) * self.efficiency * 0.001 * self.scale - self.offset
    }
}

/// Everything about one member that does not change during a run.
#[derive(Debug, Clone)]
pub(crate) struct Compiled {
    gases: Vec<Gas>,
    /// Positions in `gases` of those with fixed and with state-dependent lifetimes.
    fixed: Vec<usize>,
    dynamic: Vec<usize>,
    /// Bit patterns of everything the fixed gases' trajectories depend on.
    fixed_key: Vec<u64>,
    /// Whether any concentration takes part in the aerosol–cloud forcing.
    aci_from_concentration: bool,
    forcing_scale: Vec<f64>,
    baseline_concentration: Vec<f64>,
    baseline_emissions: Vec<f64>,
    reference_concentration: [f64; 3],
    ghg_offset: Vec<f64>,
    /// Halogenated gases stepped once for the ensemble, and the others.
    minor_fixed: Vec<Minor>,
    minor_dynamic: Vec<Minor>,
    /// Whether anything but the gases' own forcing reads the concentration
    /// of a gas with a fixed lifetime.
    fixed_feeds_chemistry: bool,
    // methane chemistry
    methane_sensitivity: Vec<f64>,
    methane_temperature_sensitivity: f64,
    // aerosols
    ari_efficiency: Vec<f64>,
    ari_scale: f64,
    aci_shape: Vec<f64>,
    aci_scale: f64,
    aci_forcing_scale: f64,
    aci_baseline: f64,
    // eesc
    halogen: Vec<(usize, f64, f64, f64)>,
    release_cfc11: f64,
    // ozone
    ozone_efficiency: Vec<f64>,
    ozone_scale: f64,
    lapsi: Linear,
    h2o: Linear,
    land_use: Linear,
    contrails: Linear,
    /// species with a non-zero (or undefined) temperature feedback
    feedback: Vec<(usize, f64)>,
    /// forcing efficacy, with an undefined efficacy as zero
    efficacy: Vec<f64>,
}

/// Concentrations of the gases whose lifetime does not respond to the
/// climate, for every timebound.
///
/// These gases (the halogenated ones, in the standard setup) follow the
/// same path in every member that shares their properties, so they are
/// stepped once per ensemble and scenario rather than once per member. The
/// arithmetic is the same either way.
#[derive(Debug, Clone)]
pub(crate) struct FixedTrajectories {
    key: Vec<u64>,
    species: Vec<usize>,
    /// `[timebound * n_fixed + k]`
    concentration: Vec<f64>,
    airborne: Vec<f64>,
    /// Equivalent effective stratospheric chlorine per timebound, when every
    /// halogenated gas is among the fixed ones.
    eesc: Option<Vec<f64>>,
    /// The first timebound at which one of the halogenated gases among them
    /// is used up; see [`MINOR_GAS_USED_UP`].
    used_up_from: Option<usize>,
}

impl FixedTrajectories {
    /// Whether these trajectories apply to a member.
    pub(crate) fn matches(&self, c: &Compiled) -> bool {
        self.key == c.fixed_key
    }

    pub(crate) fn new(layout: &Layout, c: &Compiled, scenario: &Scenario) -> Self {
        let n = layout.n;
        let nf = c.fixed.len();
        let timebounds = scenario.n_timebounds();
        let emissions = scenario.emissions();
        let species: Vec<usize> = c.fixed.iter().map(|&g| c.gases[g].s).collect();
        let mut concentration = vec![0.0; timebounds * nf];
        let mut airborne = vec![0.0; timebounds * nf];
        let mut boxes = vec![[0.0; N_GAS_BOXES]; nf];
        for (k, &g) in c.fixed.iter().enumerate() {
            concentration[k] = c.gases[g].baseline_concentration;
        }
        for t in 0..scenario.n_timepoints() {
            for (k, &g) in c.fixed.iter().enumerate() {
                let gas = &c.gases[g];
                let excess = emissions[t * n + gas.s] - gas.baseline_emissions;
                let boxes = &mut boxes[k];
                let mut total = 0.0;
                for b in 0..N_GAS_BOXES {
                    if gas.pf[b] != 0.0 {
                        boxes[b] = gas.pf[b] * excess * 1.0 / gas.decay_rate[b]
                            * gas.decayed[b]
                            * TIMESTEP
                            + boxes[b] * gas.decay_factor[b];
                    }
                    total += boxes[b];
                }
                airborne[(t + 1) * nf + k] = total;
                concentration[(t + 1) * nf + k] =
                    gas.baseline_concentration + gas.concentration_per_emission * total;
            }
        }
        // stratospheric chlorine, if it depends on these gases only
        let position = |s: usize| species.iter().position(|&x| x == s);
        let eesc = if layout.eesc.is_some() && c.halogen.iter().all(|h| position(h.0).is_some()) {
            let columns: Vec<usize> = c.halogen.iter().filter_map(|h| position(h.0)).collect();
            let mut series = vec![f64::NAN; timebounds];
            for (t, slot) in series.iter_mut().enumerate().skip(1) {
                // added left to right, as the reference does for this sum
                let mut total = 0.0;
                for (&(_, cl, br, release), &k) in c.halogen.iter().zip(&columns) {
                    let term =
                        eesc_term(concentration[t * nf + k], cl, br, release, c.release_cfc11);
                    total += if term.is_nan() { 0.0 } else { term };
                }
                *slot = total;
            }
            Some(series)
        } else {
            None
        };
        let used_up_from = (1..timebounds).find(|&t| {
            c.minor_fixed
                .iter()
                .any(|gas| concentration[t * nf + gas.column] < MINOR_GAS_USED_UP)
        });
        Self {
            key: c.fixed_key.clone(),
            species,
            concentration,
            airborne,
            eesc,
            used_up_from,
        }
    }
}

impl Compiled {
    /// `p` holds the member's species properties, `[property * n + species]`.
    pub(crate) fn new(
        layout: &Layout,
        p: &[f64],
        ch4_method: Ch4Method,
        reference: Reference,
    ) -> Result<Self, Error> {
        let n = layout.n;
        let col = |property: P| &p[property as usize * n..(property as usize + 1) * n];
        let forcing_scale: Vec<f64> = col(P::ForcingScale)
            .iter()
            .zip(col(P::TroposphericAdjustment))
            .map(|(scale, adjustment)| scale * (1.0 + adjustment))
            .collect();
        let scale_of = |target: Option<usize>| target.map_or(f64::NAN, |s| forcing_scale[s]);
        let baseline_concentration = col(P::BaselineConcentration).to_vec();
        let baseline_emissions = col(P::BaselineEmissions).to_vec();

        let pf = [
            col(P::PartitionFraction0),
            col(P::PartitionFraction1),
            col(P::PartitionFraction2),
            col(P::PartitionFraction3),
        ];
        let life = [
            col(P::UnperturbedLifetime0),
            col(P::UnperturbedLifetime1),
            col(P::UnperturbedLifetime2),
            col(P::UnperturbedLifetime3),
        ];
        let mut gases = Vec::with_capacity(layout.gases.len());
        for &s in &layout.gases {
            let (ia, it, iu) = (
                col(P::IirfAirborne)[s],
                col(P::IirfTemperature)[s],
                col(P::IirfUptake)[s],
            );
            let scaling = if Some(s) == layout.ch4 && ch4_method == Ch4Method::Thornhill2021 {
                Scaling::Methane
            } else if ia == 0.0 && it == 0.0 && iu == 0.0 {
                Scaling::Fixed
            } else {
                Scaling::Dynamic
            };
            let mut gas = Gas {
                s,
                scaling,
                baseline_emissions: baseline_emissions[s],
                baseline_concentration: baseline_concentration[s],
                // ppm (or ppb, ppt) per Gt (Mt, kt) emitted: the reciprocal
                // of the mass of the atmosphere in units of the gas's
                // molecular weight
                concentration_per_emission: 1.0
                    / (MASS_ATMOSPHERE / 1e18 * col(P::MolecularWeight)[s] / MOLECULAR_WEIGHT_AIR),
                pf: [pf[0][s], pf[1][s], pf[2][s], pf[3][s]],
                lifetime: [life[0][s], life[1][s], life[2][s], life[3][s]],
                decay_factor: [0.0; N_GAS_BOXES],
                decay_rate: [0.0; N_GAS_BOXES],
                decayed: [0.0; N_GAS_BOXES],
                g0: col(P::G0)[s],
                g1: col(P::G1)[s],
                iirf_0: col(P::Iirf0)[s],
                iirf_airborne: ia,
                iirf_temperature: it,
                iirf_uptake: iu,
            };
            if gas.pf.iter().chain(&gas.lifetime).any(|v| v.is_nan()) {
                return Err(Error::new(format!(
                    "species {s} is a greenhouse gas without partition fractions or lifetimes"
                )));
            }
            if scaling == Scaling::Fixed {
                let alpha = alpha_scaling(0.0, 0.0, 0.0, gas.g0, gas.g1, gas.iirf_0, ia, it, iu);
                for b in 0..N_GAS_BOXES {
                    let rate = TIMESTEP / (alpha * gas.lifetime[b]);
                    gas.decay_rate[b] = rate;
                    gas.decay_factor[b] = (-rate).exp();
                    gas.decayed[b] = match reference {
                        Reference::V2_2 => 1.0 - gas.decay_factor[b],
                        Reference::V2_3 => -(-rate).exp_m1(),
                    };
                }
            }
            gases.push(gas);
        }

        // greenhouse gas forcing at pre-industrial concentrations, which is
        // subtracted so that forcing is zero in the baseline state
        let mut ghg_offset = vec![0.0; n];
        let mut reference_concentration = [f64::NAN; 3];
        let minor_efficiency = col(P::GreenhouseGasRadiativeEfficiency).to_vec();
        let minor_reference = col(P::ForcingReferenceConcentration).to_vec();
        if let (Some(co2), Some(ch4), Some(n2o)) = (layout.co2, layout.ch4, layout.n2o) {
            reference_concentration = [
                minor_reference[co2],
                minor_reference[ch4],
                minor_reference[n2o],
            ];
            let [r0, r1, r2] = reference_concentration;
            let c = &baseline_concentration;
            let (f0, f1, f2) = ghg_forcing(c[co2], c[ch4], c[n2o], r0, r1, r2);
            ghg_offset[co2] = f0 * forcing_scale[co2];
            ghg_offset[ch4] = f1 * forcing_scale[ch4];
            ghg_offset[n2o] = f2 * forcing_scale[n2o];
            for &s in &layout.minor {
                ghg_offset[s] =
                    (c[s] - minor_reference[s]) * minor_efficiency[s] * 0.001 * forcing_scale[s];
            }
        }

        // aerosol–cloud forcing in the baseline state
        let aci_shape = col(P::AciShape).to_vec();
        let aci_scale = layout.aci.map_or(f64::NAN, |s| col(P::AciScale)[s]);
        let mut scratch = vec![0.0; n];
        let mut cleaned = vec![0.0; n];
        for &s in &layout.chem_emis {
            scratch[s] = aci_shape[s] * baseline_emissions[s];
        }
        let from_emissions = nan_sum(&scratch, &mut cleaned);
        scratch.fill(0.0);
        for &s in &layout.chem_conc {
            scratch[s] = aci_shape[s] * baseline_concentration[s];
        }
        let from_concentration = nan_sum(&scratch, &mut cleaned);
        let aci_baseline = aci_scale * (1.0 + from_emissions + from_concentration).ln();

        let release = col(P::FractionalRelease);
        let halogen: Vec<(usize, f64, f64, f64)> = layout
            .halogens
            .iter()
            .map(|&s| (s, col(P::ClAtoms)[s], col(P::BrAtoms)[s], release[s]))
            .collect();

        let linear = |target: Option<usize>, coefficient: P, baseline: Option<&[f64]>| match target
        {
            Some(t) => Linear::new(t, forcing_scale[t], col(coefficient), baseline),
            None => Linear::default(),
        };
        let fixed: Vec<usize> = (0..gases.len())
            .filter(|&g| gases[g].scaling == Scaling::Fixed)
            .collect();
        let dynamic: Vec<usize> = (0..gases.len())
            .filter(|&g| gases[g].scaling != Scaling::Fixed)
            .collect();
        let release_cfc11 = layout.cfc11.map_or(f64::NAN, |s| release[s]);
        let (mut minor_fixed, mut minor_dynamic) = (Vec::new(), Vec::new());
        for &s in &layout.minor {
            let column = fixed.iter().position(|&g| gases[g].s == s);
            let minor = Minor {
                s,
                column: column.unwrap_or(usize::MAX),
                reference: minor_reference[s],
                efficiency: minor_efficiency[s],
                scale: forcing_scale[s],
                offset: ghg_offset[s],
            };
            if column.is_some() {
                &mut minor_fixed
            } else {
                &mut minor_dynamic
            }
            .push(minor);
        }
        let h2o = linear(
            layout.h2o,
            P::H2oStratosphericFactor,
            Some(&baseline_concentration),
        );
        let is_fixed = |s: usize| fixed.iter().any(|&g| gases[g].s == s);
        let fixed_feeds_chemistry = layout.chem_conc.iter().any(|&s| is_fixed(s))
            || [layout.co2, layout.ch4, layout.n2o]
                .into_iter()
                .flatten()
                .any(is_fixed)
            || h2o.terms.iter().any(|term| is_fixed(term.0));
        let mut fixed_key = Vec::with_capacity(fixed.len() * 20 + 70);
        for &g in &fixed {
            let gas = &gases[g];
            fixed_key.push(gas.s as u64);
            let scalars = [
                gas.baseline_emissions,
                gas.baseline_concentration,
                gas.concentration_per_emission,
            ];
            let arrays = [&gas.pf, &gas.decay_rate, &gas.decay_factor, &gas.decayed];
            fixed_key.extend(
                scalars
                    .iter()
                    .chain(arrays.into_iter().flatten())
                    .map(|v| v.to_bits()),
            );
        }
        for &(s, cl, br, fraction) in &halogen {
            fixed_key.extend([s as u64, cl.to_bits(), br.to_bits(), fraction.to_bits()]);
        }
        fixed_key.push(release_cfc11.to_bits());
        let aci_from_concentration = layout
            .chem_conc
            .iter()
            .any(|&s| Some(s) != layout.eesc && aci_shape[s] != 0.0 && !aci_shape[s].is_nan());
        let efficacy = col(P::ForcingEfficacy)
            .iter()
            .map(|&e| if e.is_nan() { 0.0 } else { e })
            .collect();
        Ok(Self {
            gases,
            fixed,
            dynamic,
            fixed_key,
            aci_from_concentration,
            reference_concentration,
            ghg_offset,
            minor_fixed,
            minor_dynamic,
            fixed_feeds_chemistry,
            methane_sensitivity: col(P::Ch4LifetimeChemicalSensitivity).to_vec(),
            methane_temperature_sensitivity: layout
                .ch4
                .map_or(f64::NAN, |s| col(P::LifetimeTemperatureSensitivity)[s]),
            ari_efficiency: col(P::ErfariRadiativeEfficiency).to_vec(),
            ari_scale: scale_of(layout.ari),
            aci_shape,
            aci_scale,
            aci_forcing_scale: scale_of(layout.aci),
            aci_baseline,
            halogen,
            release_cfc11,
            ozone_efficiency: col(P::OzoneRadiativeEfficiency).to_vec(),
            ozone_scale: scale_of(layout.ozone),
            lapsi: linear(
                layout.lapsi,
                P::LapsiRadiativeEfficiency,
                Some(&baseline_emissions),
            ),
            h2o,
            land_use: linear(
                layout.land_use,
                P::LandUseCumulativeEmissionsToForcing,
                None,
            ),
            contrails: linear(layout.contrails, P::ContrailsRadiativeEfficiency, None),
            feedback: col(P::ForcingTemperatureFeedback)
                .iter()
                .enumerate()
                .filter(|(_, f)| **f != 0.0)
                .map(|(s, &f)| (s, f))
                .collect(),
            efficacy,
            forcing_scale,
            baseline_concentration,
            baseline_emissions,
        })
    }
}

/// Scratch space for one run, reused between members.
#[derive(Debug, Clone)]
pub(crate) struct Workspace {
    concentration: Vec<f64>,
    airborne: Vec<f64>,
    forcing: Vec<f64>,
    boxes: Vec<[f64; N_GAS_BOXES]>,
    alpha: Vec<f64>,
    scratch: Vec<f64>,
    cleaned: Vec<f64>,
    terms: Vec<f64>,
    state: Vec<f64>,
    next: Vec<f64>,
    normals: Vec<f64>,
    noise: Vec<f64>,
}

impl Workspace {
    pub(crate) fn new(layout: &Layout, n_state: usize) -> Self {
        let n = layout.n;
        Self {
            concentration: vec![0.0; n],
            airborne: vec![0.0; n],
            forcing: vec![0.0; n],
            boxes: vec![[0.0; N_GAS_BOXES]; layout.gases.len()],
            alpha: vec![0.0; layout.gases.len()],
            scratch: vec![0.0; n],
            cleaned: vec![0.0; n],
            terms: vec![0.0; layout.ari_terms.len().max(layout.chem_emis.len())],
            state: vec![0.0; n_state],
            next: vec![0.0; n_state],
            normals: vec![0.0; n_state],
            noise: vec![0.0; n_state],
        }
    }
}

/// Where the noise of a stochastic run comes from, for one member.
pub(crate) enum MemberNoise<'a> {
    /// A deterministic run.
    Off,
    /// `factor · z` with `z` drawn from the crate's generator.
    Seeded { seed: u64, factor: &'a [f64] },
    /// Noise supplied by the caller, `[timebound * n_state + component]`.
    Provided(&'a [f64]),
}

/// A prescribed forcing: `coefficient · series[timebound]`, added to a
/// species. Terms for one species must be adjacent.
pub(crate) struct PrescribedSeries<'a> {
    pub species: usize,
    pub coefficient: f64,
    pub series: &'a [f64],
}

/// Output buffers for one member; empty slices are skipped.
pub(crate) struct MemberSink<'a> {
    pub temperature: &'a mut [f64],
    pub forcing_sum: &'a mut [f64],
    pub toa_imbalance: &'a mut [f64],
    pub ocean_heat_content_change: &'a mut [f64],
    pub stochastic_forcing: &'a mut [f64],
    pub species_forcing: (&'a [usize], &'a mut [f64]),
    pub concentration: (&'a [usize], &'a mut [f64]),
    pub airborne_emissions: (&'a [usize], &'a mut [f64]),
    pub airborne_fraction: (&'a [usize], &'a mut [f64]),
}

#[inline]
fn record(list: &[usize], out: &mut [f64], t: usize, values: &[f64]) {
    if !out.is_empty() {
        let k = list.len();
        for (slot, &s) in out[t * k..(t + 1) * k].iter_mut().zip(list) {
            *slot = values[s];
        }
    }
}

/// Run one member through one scenario.
///
/// Returns the first timebound at which the run left the model's domain, if
/// it did; see [`crate::Outputs::nonphysical_from`]. Nothing is changed in
/// that case: the arithmetic goes on as in the reference.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_member(
    layout: &Layout,
    c: &Compiled,
    climate: &ClimateConfig,
    ebm: &EnergyBalance,
    scenario: &Scenario,
    fixed: &FixedTrajectories,
    prescribed: &[PrescribedSeries],
    noise: MemberNoise,
    reference: Reference,
    w: &mut Workspace,
    sink: &mut MemberSink,
) -> Option<usize> {
    let n = layout.n;
    let n_state = ebm.n_state();
    let n_layers = n_state - 1;
    let n_timepoints = scenario.n_timepoints();
    let emissions = scenario.emissions();
    let cumulative = scenario.cumulative_emissions();

    // initial condition: pre-industrial concentrations, nothing airborne, no
    // forcing and no warming
    w.concentration.copy_from_slice(&c.baseline_concentration);
    w.airborne.fill(0.0);
    w.forcing.fill(0.0);
    w.state.fill(0.0);
    for boxes in w.boxes.iter_mut() {
        *boxes = [0.0; N_GAS_BOXES];
    }

    // heat diagnostics
    let kappa = &climate.ocean_heat_transfer;
    let capacity = &climate.ocean_heat_capacity;
    let to_zettajoule_units =
        |x: f64| x * (EARTH_RADIUS * EARTH_RADIUS) * 4.0 * std::f64::consts::PI * SECONDS_PER_YEAR;
    let heat_content = |state: &[f64]| {
        let mut heat = 0.0;
        for l in 0..n_layers {
            heat += state[1 + l] * capacity[l];
        }
        heat
    };
    let imbalance_v22 = |forcing_sum: f64, state: &[f64]| {
        forcing_sum - kappa[0] * state[1]
            + (1.0 - climate.deep_ocean_efficacy)
                * kappa[n_layers - 1]
                * (state[n_state - 2] - state[n_state - 1])
    };
    let heat_0 = heat_content(&w.state);
    let toa_0 = imbalance_v22(0.0, &w.state);
    let mut toa_running = toa_0;
    let mut heat_change_previous = 0.0;
    let mut nonphysical_from: Option<usize> = None;

    // outputs at the first timebound
    if !sink.temperature.is_empty() {
        sink.temperature[..n_layers].copy_from_slice(&w.state[1..]);
    }
    for out in [
        &mut *sink.forcing_sum,
        &mut *sink.stochastic_forcing,
        &mut *sink.ocean_heat_content_change,
    ] {
        if !out.is_empty() {
            out[0] = 0.0;
        }
    }
    if !sink.toa_imbalance.is_empty() {
        sink.toa_imbalance[0] = match reference {
            Reference::V2_2 => toa_0,
            Reference::V2_3 => 0.0,
        };
    }
    record(
        sink.species_forcing.0,
        sink.species_forcing.1,
        0,
        &w.forcing,
    );
    record(
        sink.concentration.0,
        sink.concentration.1,
        0,
        &w.concentration,
    );
    record(
        sink.airborne_emissions.0,
        sink.airborne_emissions.1,
        0,
        &w.airborne,
    );
    if !sink.airborne_fraction.1.is_empty() {
        for (slot, &s) in sink
            .airborne_fraction
            .1
            .iter_mut()
            .zip(sink.airborne_fraction.0)
        {
            *slot = w.airborne[s] / cumulative[s];
        }
    }

    // From here on a species' forcing is undefined unless a step sets it.
    w.forcing.fill(f64::NAN);
    let n_fixed = fixed.species.len();
    // The shared trajectories are copied into the member's state only where
    // something other than the gases' own forcing will read them.
    let wants_fixed = |list: &[usize]| list.iter().any(|s| fixed.species.contains(s));
    let need_airborne =
        wants_fixed(sink.airborne_emissions.0) || wants_fixed(sink.airborne_fraction.0);
    let copy_fixed = wants_fixed(sink.concentration.0)
        || c.fixed_feeds_chemistry
        || (layout.eesc.is_some() && fixed.eesc.is_none());
    for t in 0..n_timepoints {
        let e = &emissions[t * n..(t + 1) * n];
        let cumulative_old = &cumulative[t * n..(t + 1) * n];
        let cumulative_new = &cumulative[(t + 1) * n..(t + 2) * n];
        let temperature = w.state[1];

        // 1. lifetime scaling, from the state at the start of the year
        for &g in &c.dynamic {
            let gas = &c.gases[g];
            w.alpha[g] = if gas.scaling == Scaling::Methane {
                let sens = &c.methane_sensitivity;
                // The reference sums these over a list of species picked out
                // by index, which NumPy adds left to right. A zero
                // sensitivity contributes ln 1 = 0 exactly and is skipped.
                let mut from_emissions = 0.0;
                for &s in &layout.chem_emis {
                    if sens[s] != 0.0 {
                        from_emissions += methane_log_term(e[s] - c.baseline_emissions[s], sens[s]);
                    }
                }
                let mut from_concentration = 0.0;
                for &s in &layout.chem_conc {
                    if sens[s] != 0.0 {
                        from_concentration += methane_log_term(
                            w.concentration[s] - c.baseline_concentration[s],
                            sens[s],
                        );
                    }
                }
                alpha_methane(
                    from_emissions + from_concentration,
                    temperature,
                    c.methane_temperature_sensitivity,
                )
            } else {
                alpha_scaling(
                    w.airborne[gas.s],
                    cumulative_old[gas.s],
                    temperature,
                    gas.g0,
                    gas.g1,
                    gas.iirf_0,
                    gas.iirf_airborne,
                    gas.iirf_temperature,
                    gas.iirf_uptake,
                )
            };
        }

        // 2. gas cycle: concentrations at the end of the year. Gases with a
        //    fixed lifetime were stepped once for the whole ensemble.
        let row = (t + 1) * n_fixed..(t + 2) * n_fixed;
        let fixed_row = &fixed.concentration[row.clone()];
        if copy_fixed {
            for (&value, &s) in fixed_row.iter().zip(&fixed.species) {
                w.concentration[s] = value;
            }
        }
        if need_airborne {
            for (&value, &s) in fixed.airborne[row].iter().zip(&fixed.species) {
                w.airborne[s] = value;
            }
        }
        for &g in &c.dynamic {
            let gas = &c.gases[g];
            let excess = e[gas.s] - gas.baseline_emissions;
            let airborne = step_gas_boxes(
                excess,
                w.alpha[g],
                &gas.pf,
                &gas.lifetime,
                &mut w.boxes[g],
                reference,
            );
            w.airborne[gas.s] = airborne;
            w.concentration[gas.s] =
                gas.baseline_concentration + gas.concentration_per_emission * airborne;
        }

        // Forcing at the end of the year. Species without a forcing of their
        // own keep the NaN they were given before the loop.
        let f = &mut w.forcing;
        let mut previous = usize::MAX;
        for series in prescribed {
            let value = series.coefficient * series.series[t + 1];
            if series.species == previous {
                f[series.species] += value;
            } else {
                f[series.species] = value;
            }
            previous = series.species;
        }
        let conc = &mut w.concentration;

        // Whether the forcings with a logarithm or a square root are defined
        // this year, and no halogenated gas is used up. An undefined forcing
        // would be counted as zero in the total.
        let mut defined = true;

        // 3. greenhouse gas forcing
        if let (Some(co2), Some(ch4), Some(n2o)) = (layout.co2, layout.ch4, layout.n2o) {
            let [r0, r1, r2] = c.reference_concentration;
            let (f0, f1, f2) = ghg_forcing(conc[co2], conc[ch4], conc[n2o], r0, r1, r2);
            f[co2] = f0 * c.forcing_scale[co2] - c.ghg_offset[co2];
            f[ch4] = f1 * c.forcing_scale[ch4] - c.ghg_offset[ch4];
            f[n2o] = f2 * c.forcing_scale[n2o] - c.ghg_offset[n2o];
            defined &= f[co2].is_finite() && f[ch4].is_finite() && f[n2o].is_finite();
            // halogenated gases: linear in concentration (ppt to ppb is the 0.001)
            for minor in &c.minor_fixed {
                f[minor.s] = minor.forcing(fixed_row[minor.column]);
            }
            for minor in &c.minor_dynamic {
                f[minor.s] = minor.forcing(conc[minor.s]);
                defined &= conc[minor.s] >= MINOR_GAS_USED_UP;
            }
        }

        // 4. aerosol–radiation interactions: linear in the emissions of
        //    aerosols and their precursors and in the concentrations of CH4
        //    and N2O
        if let Some(ari) = layout.ari {
            for (slot, &(s, from_emissions)) in w.terms.iter_mut().zip(&layout.ari_terms) {
                let excess = if from_emissions {
                    e[s] - c.baseline_emissions[s]
                } else {
                    conc[s] - c.baseline_concentration[s]
                };
                let term = excess * c.ari_efficiency[s] * c.ari_scale;
                *slot = if term.is_nan() { 0.0 } else { term };
            }
            f[ari] = layout.ari_sum.sum(&w.terms);
        }

        // 5. aerosol–cloud interactions (Smith et al. 2021):
        //    F = β ln(1 + Σ sᵢ Eᵢ) − the same at pre-industrial emissions
        if let Some(aci) = layout.aci {
            for (slot, &s) in w.terms.iter_mut().zip(&layout.chem_emis) {
                let term = c.aci_shape[s] * e[s];
                *slot = if term.is_nan() { 0.0 } else { term };
            }
            let from_emissions = layout.aci_sum.sum(&w.terms);
            let from_concentration = if c.aci_from_concentration {
                w.scratch.fill(0.0);
                for &s in &layout.chem_conc {
                    if Some(s) != layout.eesc {
                        w.scratch[s] = c.aci_shape[s] * conc[s];
                    }
                }
                nan_sum(&w.scratch, &mut w.cleaned)
            } else {
                0.0
            };
            let effect = c.aci_scale * (1.0 + from_emissions + from_concentration).ln();
            f[aci] = (effect - c.aci_baseline) * c.aci_forcing_scale;
            defined &= f[aci].is_finite();
        }

        // 6. equivalent effective stratospheric chlorine
        if let Some(eesc) = layout.eesc {
            conc[eesc] = match &fixed.eesc {
                Some(series) => series[t + 1],
                None => {
                    // added left to right, as the reference does for this sum
                    let mut total = 0.0;
                    for &(s, cl, br, release) in &c.halogen {
                        let term = eesc_term(conc[s], cl, br, release, c.release_cfc11);
                        total += if term.is_nan() { 0.0 } else { term };
                    }
                    total
                }
            };
        }

        // 7. ozone (Thornhill et al. 2021): linear in CH4, N2O and
        //    stratospheric chlorine concentrations and in precursor emissions
        if let Some(ozone) = layout.ozone {
            let mut from_concentration = 0.0;
            for &s in &layout.chem_conc {
                from_concentration +=
                    (conc[s] - c.baseline_concentration[s]) * c.ozone_efficiency[s] * c.ozone_scale;
            }
            let mut from_emissions = 0.0;
            for &s in &layout.chem_emis {
                from_emissions +=
                    (e[s] - c.baseline_emissions[s]) * c.ozone_efficiency[s] * c.ozone_scale;
            }
            f[ozone] = from_concentration + from_emissions;
        }
        //    contrails, black carbon on snow, stratospheric water vapour
        //    from methane, and land use: each linear in one driver
        if layout.contrails.is_some() {
            f[c.contrails.target] = c.contrails.eval(e, &mut w.scratch, &mut w.cleaned);
        }
        if layout.lapsi.is_some() {
            f[c.lapsi.target] = c.lapsi.eval(e, &mut w.scratch, &mut w.cleaned);
        }
        if layout.h2o.is_some() {
            f[c.h2o.target] = c.h2o.eval(conc, &mut w.scratch, &mut w.cleaned);
        }
        if layout.land_use.is_some() {
            f[c.land_use.target] = c
                .land_use
                .eval(cumulative_new, &mut w.scratch, &mut w.cleaned);
        }

        // temperature feedback on forcing (ozone falls as the surface warms)
        for &(s, feedback) in &c.feedback {
            f[s] += temperature * feedback;
        }

        // 8. total forcing, plain and weighted by efficacy, counting an
        //    undefined forcing as zero; then the energy balance model
        let plain = &mut w.cleaned[..n];
        let weighted = &mut w.scratch[..n];
        for (((plain, weighted), &value), &efficacy) in plain
            .iter_mut()
            .zip(weighted.iter_mut())
            .zip(&f[..n])
            .zip(&c.efficacy[..n])
        {
            *plain = if value.is_nan() { 0.0 } else { value };
            *weighted = *plain * efficacy;
        }
        let forcing_sum = pairwise_sum(plain);
        let effective = pairwise_sum(weighted);
        let step_noise = match &noise {
            MemberNoise::Off => None,
            MemberNoise::Provided(all) => Some(&all[(t + 1) * n_state..(t + 2) * n_state]),
            MemberNoise::Seeded { seed, factor } => {
                crate::rng::standard_normals(*seed, t as u64 + 1, &mut w.normals);
                for i in 0..n_state {
                    let mut value = 0.0;
                    for j in 0..=i {
                        value += factor[i * n_state + j] * w.normals[j];
                    }
                    w.noise[i] = value;
                }
                Some(&w.noise[..])
            }
        };
        ebm.step(&w.state, effective, step_noise, &mut w.next);
        std::mem::swap(&mut w.state, &mut w.next);

        // outputs at the end of the year
        let tb = t + 1;
        defined &= forcing_sum.is_finite() && w.state[1].is_finite();
        if nonphysical_from.is_none() && !defined {
            nonphysical_from = Some(tb);
        }
        if !sink.temperature.is_empty() {
            sink.temperature[tb * n_layers..(tb + 1) * n_layers].copy_from_slice(&w.state[1..]);
        }
        if !sink.forcing_sum.is_empty() {
            sink.forcing_sum[tb] = forcing_sum;
        }
        if !sink.stochastic_forcing.is_empty() {
            sink.stochastic_forcing[tb] = w.state[0];
        }
        if !sink.toa_imbalance.is_empty() || !sink.ocean_heat_content_change.is_empty() {
            let (toa, heat) = match reference {
                Reference::V2_2 => {
                    // N = F − κ₁T₁ + (1 − ε) κₙ (Tₙ₋₁ − Tₙ), integrated in time
                    let toa = imbalance_v22(forcing_sum, &w.state);
                    toa_running += toa;
                    (toa, to_zettajoule_units((toa_running - toa_0) * TIMESTEP))
                }
                Reference::V2_3 => {
                    // heat stored is Σ Cᵢ Tᵢ; the imbalance is its rate of change
                    let change = heat_content(&w.state) - heat_0;
                    let toa = (change - heat_change_previous) / TIMESTEP;
                    heat_change_previous = change;
                    (toa, to_zettajoule_units(change))
                }
            };
            if !sink.toa_imbalance.is_empty() {
                sink.toa_imbalance[tb] = toa;
            }
            if !sink.ocean_heat_content_change.is_empty() {
                sink.ocean_heat_content_change[tb] = heat;
            }
        }
        record(
            sink.species_forcing.0,
            sink.species_forcing.1,
            tb,
            &w.forcing,
        );
        record(
            sink.concentration.0,
            sink.concentration.1,
            tb,
            &w.concentration,
        );
        record(
            sink.airborne_emissions.0,
            sink.airborne_emissions.1,
            tb,
            &w.airborne,
        );
        if !sink.airborne_fraction.1.is_empty() {
            let k = sink.airborne_fraction.0.len();
            for (slot, &s) in sink.airborne_fraction.1[tb * k..]
                .iter_mut()
                .zip(sink.airborne_fraction.0)
            {
                *slot = w.airborne[s] / cumulative_new[s];
            }
        }
    }
    match (nonphysical_from, fixed.used_up_from) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}
