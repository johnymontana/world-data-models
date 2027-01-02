//! Many parameter sets, one scenario: the calibrated ensemble.
//!
//! FaIR is cheap enough to run hundreds of times, and its published
//! calibrations are ensembles: each *member* is one set of parameters drawn
//! from a prior and kept because it reproduces the observed warming, ocean
//! heat uptake, CO₂ concentration and other constraints. The spread of the
//! members is the uncertainty of a projection.
//!
//! An [`Ensemble`] is a species table shared by all members plus, for each
//! [`Member`], its climate parameters and the handful of species properties
//! it overrides. [`Ensemble::run`] steps each member through a
//! [`Scenario`] in turn and writes the requested outputs into flat arrays,
//! one block per member.

use std::ops::Range;

use crate::energy_balance::{ClimateConfig, EnergyBalance};
use crate::model::{
    run_member, Ch4Method, Compiled, FixedTrajectories, Layout, MemberNoise, MemberSink,
};
use crate::model::{PrescribedSeries, Reference, Workspace};
use crate::scenario::Scenario;
use crate::species::{InputMode, Property, SpeciesKind, SpeciesTable};
use crate::table::{number, Table};
use crate::Error;

/// One term of a prescribed forcing: `coefficient × series`, where `series`
/// names a forcing series of the [`Scenario`].
#[derive(Debug, Clone, PartialEq)]
pub struct PrescribedTerm {
    /// The species that receives the forcing.
    pub species: usize,
    /// Position of the series name in [`Ensemble::forcing_series`].
    pub series: usize,
    /// The member's multiplier.
    pub coefficient: f64,
}

/// One member of an ensemble.
#[derive(Debug, Clone, PartialEq)]
pub struct Member {
    /// A label, such as the member's number in the calibration.
    pub label: String,
    /// Energy balance parameters.
    pub climate: ClimateConfig,
    /// Species properties that differ from the species table's defaults.
    pub overrides: Vec<(Property, usize, f64)>,
    /// Prescribed (solar, volcanic) forcing as multiples of scenario series.
    pub prescribed: Vec<PrescribedTerm>,
}

/// The columns a fair-calibrate 1.4.x posterior must have besides the
/// numbered `clim_c` and `clim_kappa` ones, where the species table has the
/// species they apply to. Leaving one out would silently run the species
/// table's default, or a constant, in its place.
const CALIBRATION_COLUMNS: [&str; 40] = [
    "clim_gamma",
    "clim_epsilon",
    "clim_sigma_eta",
    "clim_sigma_xi",
    "clim_F_4xCO2",
    "cc_r0",
    "cc_rU",
    "cc_rT",
    "cc_rA",
    "cc_co2_concentration_1750",
    "ari_BC",
    "ari_OC",
    "ari_Sulfur",
    "ari_NOx",
    "ari_VOC",
    "ari_NH3",
    "ari_CH4",
    "ari_N2O",
    "ari_Equivalent effective stratospheric chlorine",
    "aci_shape_so2",
    "aci_shape_bc",
    "aci_shape_oc",
    "aci_beta",
    "o3_CH4",
    "o3_N2O",
    "o3_Equivalent effective stratospheric chlorine",
    "o3_CO",
    "o3_VOC",
    "o3_NOx",
    "fscale_CH4",
    "fscale_N2O",
    "fscale_minorGHG",
    "fscale_Stratospheric water vapour",
    "fscale_Land use",
    "fscale_Volcanic",
    "fscale_solar_amplitude",
    "fscale_solar_trend",
    "fscale_Light absorbing particles on snow and ice",
    "fscale_CO2",
    "seed",
];

/// A set of members sharing a species table.
#[derive(Debug, Clone)]
pub struct Ensemble {
    species: SpeciesTable,
    layout: Layout,
    members: Vec<Member>,
    forcing_series: Vec<String>,
}

/// Where the internal variability of a run comes from.
#[derive(Debug, Clone, Copy, Default)]
pub enum Noise<'a> {
    /// No internal variability: the forced response only.
    #[default]
    Off,
    /// Draw noise from the crate's own generator, seeded with each member's
    /// `seed`. Reproducible, but not the draws NumPy would make; see
    /// [`crate::rng`].
    Seeded,
    /// Use noise supplied by the caller, laid out
    /// `[member][timebound][component]` for the members being run, with
    /// `n_layers + 1` components (forcing first). The row for the first
    /// timebound is not used.
    Provided(&'a [f64]),
}

/// Which outputs a run should keep.
///
/// Per-species outputs are kept for the listed species only, in the order
/// listed.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OutputSpec {
    /// Temperature of every layer.
    pub temperature: bool,
    /// Total effective radiative forcing.
    pub forcing_sum: bool,
    /// Top-of-atmosphere energy imbalance.
    pub toa_imbalance: bool,
    /// Change in ocean heat content.
    pub ocean_heat_content_change: bool,
    /// The stochastic forcing `ζ` of the energy balance model.
    pub stochastic_forcing: bool,
    /// Species to keep the forcing of.
    pub species_forcing: Vec<usize>,
    /// Species to keep the concentration of.
    pub concentration: Vec<usize>,
    /// Species to keep the airborne emissions of.
    pub airborne_emissions: Vec<usize>,
    /// Species to keep the airborne fraction of.
    pub airborne_fraction: Vec<usize>,
}

impl OutputSpec {
    /// Temperature, total forcing, energy imbalance and ocean heat content.
    pub fn climate() -> Self {
        Self {
            temperature: true,
            forcing_sum: true,
            toa_imbalance: true,
            ocean_heat_content_change: true,
            ..Self::default()
        }
    }
}

/// Options of a run.
#[derive(Debug, Clone, Default)]
pub struct RunOptions<'a> {
    /// Which release of FaIR to follow where they differ.
    pub reference: Reference,
    /// How the methane lifetime is computed.
    pub ch4_method: Ch4Method,
    /// Internal variability.
    pub noise: Noise<'a>,
    /// What to keep.
    pub outputs: OutputSpec,
}

/// Results of a run, as flat arrays with one block per member.
///
/// Time series are reported on *timebounds*: element 0 is the initial state
/// and element `t` the state `t` years later. A series of one number per
/// timebound is laid out `[member * n_timebounds + timebound]`; outputs
/// with several values per timebound (layers or species) add an innermost
/// index. Arrays that were not requested are empty.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Outputs {
    /// Number of members run.
    pub n_members: usize,
    /// Number of timebounds.
    pub n_timebounds: usize,
    /// Number of ocean layers.
    pub n_layers: usize,
    /// Temperature anomaly of each layer, K: `[member][timebound][layer]`.
    /// Layer 0 is the surface.
    pub temperature: Vec<f64>,
    /// Total effective radiative forcing, W m⁻².
    pub forcing_sum: Vec<f64>,
    /// Top-of-atmosphere energy imbalance, W m⁻².
    pub toa_imbalance: Vec<f64>,
    /// Ocean heat content change since the start, J.
    pub ocean_heat_content_change: Vec<f64>,
    /// Stochastic forcing `ζ`, W m⁻².
    pub stochastic_forcing: Vec<f64>,
    /// Effective radiative forcing by species, W m⁻²:
    /// `[member][timebound][listed species]`. NaN for a species that has no
    /// forcing of its own.
    pub species_forcing: Vec<f64>,
    /// Concentrations: ppm for CO₂, ppb for CH₄ and N₂O, ppt otherwise.
    pub concentration: Vec<f64>,
    /// Emissions still in the atmosphere, in emission units.
    pub airborne_emissions: Vec<f64>,
    /// Airborne emissions divided by cumulative emissions.
    pub airborne_fraction: Vec<f64>,
    /// Equilibrium climate sensitivity of each member, K.
    pub ecs: Vec<f64>,
    /// Transient climate response of each member, K.
    pub tcr: Vec<f64>,
    /// The year from which each member's results mean nothing, or +∞ if the
    /// run stayed within the model's domain throughout.
    ///
    /// It is the first timebound at which the forcing of CO₂, CH₄, N₂O or
    /// aerosol–cloud interactions is undefined, a halogenated gas is used up,
    /// or the total forcing or the surface temperature is not finite. Those
    /// four forcings take a logarithm or square root, so this is where the
    /// concentration of CO₂, CH₄ or N₂O falls below zero or strongly negative
    /// aerosol emissions turn the logarithm's argument negative. Emissions
    /// edited far enough below zero get there.
    ///
    /// The forcing of the halogenated gases is linear and defined everywhere,
    /// so their concentration is checked instead. It counts as used up below
    /// −0.001 ppt rather than below zero, because traces just below zero
    /// (−1.6e-5 ppt at most) occur in the published scenarios.
    ///
    /// The numbers themselves are those of Python FaIR, which goes on with an
    /// undefined forcing counted as zero and gives no error. They can look
    /// plausible, which is why they are flagged.
    pub nonphysical_from: Vec<f64>,
}

impl Ensemble {
    /// An ensemble with no members yet.
    ///
    /// `forcing_series` names the scenario forcing series that members'
    /// [`PrescribedTerm`]s refer to.
    pub fn new(species: SpeciesTable, forcing_series: Vec<String>) -> Result<Self, Error> {
        let layout = Layout::new(&species)?;
        Ok(Self {
            species,
            layout,
            members: Vec::new(),
            forcing_series,
        })
    }

    /// Add a member.
    pub fn push(&mut self, member: Member) -> Result<(), Error> {
        let n = self.species.len();
        if member.overrides.iter().any(|&(_, s, _)| s >= n)
            || member
                .prescribed
                .iter()
                .any(|t| t.species >= n || t.series >= self.forcing_series.len())
        {
            return Err(Error::new(
                "member refers to a species or forcing series out of range",
            ));
        }
        self.members.push(member);
        Ok(())
    }

    /// Read a constrained posterior in the layout of fair-calibrate 1.4.x
    /// (`calibrated_constrained_parameters.csv`): one row per member.
    ///
    /// The columns map onto the model as in fair-calibrate's own projection
    /// script:
    ///
    /// | column | meaning |
    /// |---|---|
    /// | `clim_c1..3`, `clim_kappa1..3`, `clim_epsilon`, `clim_gamma`, `clim_sigma_eta`, `clim_sigma_xi`, `clim_F_4xCO2` | energy balance model |
    /// | `cc_r0`, `cc_rU`, `cc_rT`, `cc_rA` | CO₂ airborne-fraction parameters |
    /// | `cc_co2_concentration_1750` | pre-industrial CO₂ |
    /// | `ari_<species>` | aerosol–radiation efficiency |
    /// | `aci_beta`, `aci_shape_so2/bc/oc` | aerosol–cloud scale and shapes |
    /// | `o3_<species>` | ozone efficiency |
    /// | `fscale_<species>` | forcing scale; `fscale_minorGHG` applies to all halogenated gases |
    /// | `fscale_Volcanic`, `fscale_solar_amplitude`, `fscale_solar_trend` | multipliers of the `volcanic_erf`, `solar_erf` and `solar_trend_shape` series |
    /// | `seed` | seed for internal variability |
    ///
    /// Every column of the published posterior is required (`<species>`
    /// standing for the species it has such a column for), with two
    /// exceptions: the first, unnamed one, which labels the members, and
    /// those for species that the species table does not have. Columns may
    /// come in any order, and the number of layers is the number of `clim_c`
    /// columns, numbered from 1. A missing, repeated or unrecognised column is an error, and so
    /// is a cell that is empty or not finite, or a seed that is not a whole
    /// number from 0 to 2⁵³.
    ///
    /// A species property that the model reads must have a finite value, from
    /// the calibration or from the species table. This loader checks the
    /// properties for [`Ch4Method::Thornhill2021`], the calibration's default.
    /// For [`Ch4Method::Leach2021`], use
    /// [`Self::from_fair_calibrate_csv_with_ch4_method`].
    ///
    /// This is stricter than Python FaIR set up as in fair-calibrate. That
    /// also stops at a missing column, and at an empty cell in `clim_c`,
    /// `clim_kappa`, `clim_epsilon`, `clim_gamma` and the solar and volcanic
    /// columns. It ignores repeated and unknown columns, takes any number as
    /// a seed, and runs with an empty cell anywhere else, with the term
    /// dropped or the lifetime left unscaled.
    pub fn from_fair_calibrate_csv(
        species: SpeciesTable,
        calibration: &str,
    ) -> Result<Self, Error> {
        Self::from_fair_calibrate_csv_with_ch4_method(species, calibration, Ch4Method::default())
    }

    /// Read the same posterior as [`Self::from_fair_calibrate_csv`], checking
    /// species properties for the given methane lifetime method. Pass
    /// [`RunOptions::ch4_method`] here to check the inputs for the intended run.
    /// The ensemble does not store this choice.
    pub fn from_fair_calibrate_csv_with_ch4_method(
        species: SpeciesTable,
        calibration: &str,
        ch4_method: Ch4Method,
    ) -> Result<Self, Error> {
        let table = Table::parse(calibration)?;
        let series = ["solar_erf", "solar_trend_shape", "volcanic_erf"];
        let mut ensemble = Self::new(species, series.iter().map(|s| s.to_string()).collect())?;
        let species = &ensemble.species;
        let named = |name: &str| {
            species.index(name).ok_or_else(|| {
                Error::new(format!("calibration refers to unknown species {name:?}"))
            })
        };
        let of_kind = |kind: SpeciesKind, what: &str| {
            species
                .first_of(kind)
                .ok_or_else(|| Error::new(format!("calibration needs a {what} species")))
        };

        enum Target {
            Label,
            Capacity(usize),
            Transfer(usize),
            Epsilon,
            Gamma,
            SigmaEta,
            SigmaXi,
            F4x,
            Seed,
            Set(Property, Vec<usize>),
            Prescribed(usize, usize),
        }
        // what a column sets; an error if this species table has no place for it
        let target_of = |name: &str| -> Result<Target, Error> {
            Ok(match name {
                "clim_epsilon" => Target::Epsilon,
                "clim_gamma" => Target::Gamma,
                "clim_sigma_eta" => Target::SigmaEta,
                "clim_sigma_xi" => Target::SigmaXi,
                "clim_F_4xCO2" => Target::F4x,
                "seed" => Target::Seed,
                "cc_r0" => Target::Set(Property::Iirf0, vec![of_kind(SpeciesKind::Co2, "CO2")?]),
                "cc_rU" => Target::Set(
                    Property::IirfUptake,
                    vec![of_kind(SpeciesKind::Co2, "CO2")?],
                ),
                "cc_rT" => Target::Set(
                    Property::IirfTemperature,
                    vec![of_kind(SpeciesKind::Co2, "CO2")?],
                ),
                "cc_rA" => Target::Set(
                    Property::IirfAirborne,
                    vec![of_kind(SpeciesKind::Co2, "CO2")?],
                ),
                "cc_co2_concentration_1750" => Target::Set(
                    Property::BaselineConcentration,
                    vec![of_kind(SpeciesKind::Co2, "CO2")?],
                ),
                "aci_beta" => {
                    Target::Set(Property::AciScale, vec![of_kind(SpeciesKind::Aci, "ACI")?])
                }
                "aci_shape_so2" => Target::Set(
                    Property::AciShape,
                    vec![of_kind(SpeciesKind::Sulfur, "sulfur")?],
                ),
                "aci_shape_bc" => Target::Set(
                    Property::AciShape,
                    vec![of_kind(SpeciesKind::BlackCarbon, "black carbon")?],
                ),
                "aci_shape_oc" => Target::Set(
                    Property::AciShape,
                    vec![of_kind(SpeciesKind::OrganicCarbon, "organic carbon")?],
                ),
                "fscale_minorGHG" => Target::Set(
                    Property::ForcingScale,
                    (0..species.len())
                        .filter(|&s| species.kinds()[s].is_minor_greenhouse_gas())
                        .collect(),
                ),
                "fscale_Volcanic" => {
                    Target::Prescribed(of_kind(SpeciesKind::Volcanic, "volcanic")?, 2)
                }
                "fscale_solar_amplitude" => {
                    Target::Prescribed(of_kind(SpeciesKind::Solar, "solar")?, 0)
                }
                "fscale_solar_trend" => {
                    Target::Prescribed(of_kind(SpeciesKind::Solar, "solar")?, 1)
                }
                other => {
                    if let Some(name) = other.strip_prefix("ari_") {
                        Target::Set(Property::ErfariRadiativeEfficiency, vec![named(name)?])
                    } else if let Some(name) = other.strip_prefix("o3_") {
                        Target::Set(Property::OzoneRadiativeEfficiency, vec![named(name)?])
                    } else if let Some(name) = other.strip_prefix("fscale_") {
                        Target::Set(Property::ForcingScale, vec![named(name)?])
                    } else {
                        return Err(Error::new(format!(
                            "unrecognised calibration column {other:?}"
                        )));
                    }
                }
            })
        };
        let mut targets = Vec::with_capacity(table.header.len());
        let (mut capacities, mut transfers) = (Vec::new(), Vec::new());
        for (c, name) in table.header.iter().enumerate() {
            let layer = |prefix: &str| -> Option<usize> {
                name.strip_prefix(prefix)?
                    .parse::<usize>()
                    .ok()?
                    .checked_sub(1)
            };
            let target = if c == 0 && (name.is_empty() || name == "member") {
                Target::Label
            } else if let Some(l) = layer("clim_c") {
                capacities.push(l);
                Target::Capacity(l)
            } else if let Some(l) = layer("clim_kappa") {
                transfers.push(l);
                Target::Transfer(l)
            } else {
                target_of(name)?
            };
            targets.push(target);
        }
        // the layer numbers come from the header: check before sizing by them
        let n_layers = capacities.len();
        for list in [&mut capacities, &mut transfers] {
            list.sort_unstable();
            if n_layers < 2 || !list.iter().copied().eq(0..n_layers) {
                return Err(Error::new(
                    "calibration needs columns clim_c1, clim_c2, … and clim_kappa1, \
                     clim_kappa2, … without gaps: one of each per layer, and at least two layers",
                ));
            }
        }
        for name in CALIBRATION_COLUMNS {
            if table.column(name).is_some() {
                continue;
            }
            // a smaller species table may have no use for the column
            let feeds = match name.split_once('_') {
                Some(("ari", _)) => Some(SpeciesKind::Ari),
                Some(("aci", _)) => Some(SpeciesKind::Aci),
                Some(("o3", _)) => Some(SpeciesKind::Ozone),
                _ => None,
            };
            let used = match target_of(name) {
                Ok(Target::Set(_, list)) if list.is_empty() => false,
                Ok(_) => feeds.is_none_or(|kind| species.first_of(kind).is_some()),
                Err(_) => false,
            };
            if used {
                return Err(Error::new(format!("calibration has no column {name:?}")));
            }
        }

        let mut members = Vec::with_capacity(table.rows.len());
        for (r, row) in table.rows.iter().enumerate() {
            let mut member = Member {
                label: r.to_string(),
                climate: ClimateConfig {
                    ocean_heat_capacity: vec![f64::NAN; n_layers],
                    ocean_heat_transfer: vec![f64::NAN; n_layers],
                    deep_ocean_efficacy: 1.0,
                    gamma_autocorrelation: 2.0,
                    sigma_eta: 0.5,
                    sigma_xi: 0.5,
                    forcing_4co2: 8.0,
                    seed: r as u64,
                },
                overrides: Vec::new(),
                prescribed: Vec::new(),
            };
            for ((cell, target), name) in row.iter().zip(&targets).zip(&table.header) {
                if let Target::Label = target {
                    member.label = cell.clone();
                    continue;
                }
                let value = number(cell)?;
                if !value.is_finite() {
                    return Err(Error::new(format!(
                        "calibration member {:?} has no finite value for {name:?}",
                        member.label
                    )));
                }
                match target {
                    Target::Label => {}
                    Target::Capacity(l) => member.climate.ocean_heat_capacity[*l] = value,
                    Target::Transfer(l) => member.climate.ocean_heat_transfer[*l] = value,
                    Target::Epsilon => member.climate.deep_ocean_efficacy = value,
                    Target::Gamma => member.climate.gamma_autocorrelation = value,
                    Target::SigmaEta => member.climate.sigma_eta = value,
                    Target::SigmaXi => member.climate.sigma_xi = value,
                    Target::F4x => member.climate.forcing_4co2 = value,
                    Target::Seed => {
                        // above 2⁵³ an f64 no longer holds every whole number
                        if value.fract() != 0.0 || !(0.0..=9007199254740992.0).contains(&value) {
                            return Err(Error::new(format!(
                                "calibration member {:?}: seed {cell} is not a whole number \
                                 from 0 to 2^53",
                                member.label
                            )));
                        }
                        member.climate.seed = value as u64
                    }
                    Target::Set(property, list) => member
                        .overrides
                        .extend(list.iter().map(|&s| (*property, s, value))),
                    Target::Prescribed(s, series) => member.prescribed.push(PrescribedTerm {
                        species: *s,
                        series: *series,
                        coefficient: value,
                    }),
                }
            }
            // solar forcing is amplitude × series + trend × ramp, in that order
            member.prescribed.sort_by_key(|t| (t.species, t.series));
            members.push(member);
        }
        ensemble.members = members;
        // every member overrides the same properties, all with finite values
        if let Some(member) = ensemble.members.first() {
            let required = ensemble
                .layout
                .required_properties(&ensemble.species, ch4_method);
            let mut properties = vec![0.0; ensemble.species.values().len()];
            ensemble.fill_properties(member, &required, &mut properties)?;
        }
        Ok(ensemble)
    }

    /// Write a member's species properties to `properties`, laid out
    /// `[property * n + species]`: the table's, then the member's own.
    /// `required` are those that must have a finite value.
    fn fill_properties(
        &self,
        member: &Member,
        required: &[(Property, usize)],
        properties: &mut [f64],
    ) -> Result<(), Error> {
        let n = self.species.len();
        properties.copy_from_slice(self.species.values());
        for &(property, s, value) in &member.overrides {
            properties[property as usize * n + s] = value;
        }
        match required
            .iter()
            .find(|&&(property, s)| !properties[property as usize * n + s].is_finite())
        {
            Some(&(property, s)) => Err(Error::new(format!(
                "species {:?} has no finite {} (member {:?})",
                self.species.names()[s],
                property.column(),
                member.label
            ))),
            None => Ok(()),
        }
    }

    /// The species table.
    pub fn species(&self) -> &SpeciesTable {
        &self.species
    }

    /// The members.
    pub fn members(&self) -> &[Member] {
        &self.members
    }

    /// Mutable access to the members, for adjusting parameters.
    pub fn members_mut(&mut self) -> &mut [Member] {
        &mut self.members
    }

    /// Number of members.
    pub fn len(&self) -> usize {
        self.members.len()
    }

    /// Whether there are no members.
    pub fn is_empty(&self) -> bool {
        self.members.is_empty()
    }

    /// Names of the scenario forcing series that prescribed terms refer to.
    pub fn forcing_series(&self) -> &[String] {
        &self.forcing_series
    }

    /// The energy balance model of one member.
    pub fn energy_balance(&self, member: usize) -> Result<EnergyBalance, Error> {
        EnergyBalance::new(&self.members[member].climate)
    }

    /// Run every member through a scenario.
    ///
    /// Each run checks the species properties required by
    /// [`RunOptions::ch4_method`], even if the ensemble was loaded for another
    /// method. A missing value returns an error naming the species and property.
    pub fn run(&self, scenario: &Scenario, options: &RunOptions) -> Result<Outputs, Error> {
        self.run_members(scenario, 0..self.len(), options)
    }

    /// Run a contiguous range of members through a scenario.
    ///
    /// Members are independent, so ranges can be run on separate threads (or
    /// web workers) and their outputs concatenated.
    pub fn run_members(
        &self,
        scenario: &Scenario,
        members: Range<usize>,
        options: &RunOptions,
    ) -> Result<Outputs, Error> {
        if members.end > self.len() || members.start > members.end {
            return Err(Error::new("member range out of bounds"));
        }
        scenario.check(&self.species)?;
        let n = self.species.len();
        let spec = &options.outputs;
        for list in [
            &spec.species_forcing,
            &spec.concentration,
            &spec.airborne_emissions,
            &spec.airborne_fraction,
        ] {
            if list.iter().any(|&s| s >= n) {
                return Err(Error::new("output species out of range"));
            }
        }
        let count = members.len();
        let tb = scenario.n_timebounds();
        let n_layers = members
            .clone()
            .next()
            .map_or(0, |m| self.members[m].climate.ocean_heat_capacity.len());
        let n_state = n_layers + 1;
        if let Noise::Provided(noise) = options.noise {
            if noise.len() != count * tb * n_state {
                return Err(Error::new("provided noise has the wrong length"));
            }
        }
        // prescribed forcing needs its series, and nothing else may be prescribed
        let mut series = Vec::with_capacity(self.forcing_series.len());
        for name in &self.forcing_series {
            series.push(scenario.forcing_series(name));
        }
        for s in 0..n {
            if self.species.input_modes()[s] == InputMode::Forcing
                && members
                    .clone()
                    .any(|m| !self.members[m].prescribed.iter().any(|t| t.species == s))
            {
                return Err(Error::new(format!(
                    "no prescribed forcing given for {:?}",
                    self.species.names()[s]
                )));
            }
        }

        let sized = |on: bool, per: usize| -> Result<Vec<f64>, Error> {
            if !on {
                return Ok(Vec::new());
            }
            let len = count
                .checked_mul(tb)
                .and_then(|len| len.checked_mul(per))
                .ok_or_else(|| Error::new("the requested outputs are too large"))?;
            crate::try_filled(len, 0.0)
        };
        let mut out = Outputs {
            n_members: count,
            n_timebounds: tb,
            n_layers,
            temperature: sized(spec.temperature, n_layers)?,
            forcing_sum: sized(spec.forcing_sum, 1)?,
            toa_imbalance: sized(spec.toa_imbalance, 1)?,
            ocean_heat_content_change: sized(spec.ocean_heat_content_change, 1)?,
            stochastic_forcing: sized(spec.stochastic_forcing, 1)?,
            species_forcing: sized(true, spec.species_forcing.len())?,
            concentration: sized(true, spec.concentration.len())?,
            airborne_emissions: sized(true, spec.airborne_emissions.len())?,
            airborne_fraction: sized(true, spec.airborne_fraction.len())?,
            ecs: Vec::with_capacity(count),
            tcr: Vec::with_capacity(count),
            nonphysical_from: Vec::with_capacity(count),
        };

        let mut workspace = Workspace::new(&self.layout, n_state);
        let mut properties = vec![0.0; self.species.values().len()];
        let required = self
            .layout
            .required_properties(&self.species, options.ch4_method);
        let mut prescribed = Vec::new();
        let mut fixed: Option<FixedTrajectories> = None;
        fn block(buffer: &mut [f64], i: usize, count: usize) -> &mut [f64] {
            let len = buffer.len() / count.max(1);
            &mut buffer[i * len..(i + 1) * len]
        }
        for (i, m) in members.enumerate() {
            let member = &self.members[m];
            if member.climate.ocean_heat_capacity.len() != n_layers {
                return Err(Error::new("members differ in the number of ocean layers"));
            }
            self.fill_properties(member, &required, &mut properties)?;
            let compiled = Compiled::new(
                &self.layout,
                &properties,
                options.ch4_method,
                options.reference,
            )?;
            let ebm = EnergyBalance::new(&member.climate)
                .map_err(|e| Error::new(format!("member {}: {}", member.label, e)))?;
            // gases that follow the same path in every member are stepped once
            let fixed = match &mut fixed {
                Some(shared) if shared.matches(&compiled) => shared,
                slot => slot.insert(FixedTrajectories::new(&self.layout, &compiled, scenario)),
            };
            let (ecs, tcr) = ebm.sensitivity(&member.climate);
            out.ecs.push(ecs);
            out.tcr.push(tcr);

            prescribed.clear();
            for term in &member.prescribed {
                let Some(values) = series[term.series] else {
                    return Err(Error::new(format!(
                        "scenario has no forcing series {:?}",
                        self.forcing_series[term.series]
                    )));
                };
                prescribed.push(PrescribedSeries {
                    species: term.species,
                    coefficient: term.coefficient,
                    series: values,
                });
            }
            prescribed.sort_by_key(|term| term.species);
            let factor;
            let noise = match options.noise {
                Noise::Off => MemberNoise::Off,
                Noise::Seeded => {
                    factor = ebm.noise_factor(&member.climate)?;
                    MemberNoise::Seeded {
                        seed: member.climate.seed,
                        factor: &factor,
                    }
                }
                Noise::Provided(all) => {
                    MemberNoise::Provided(&all[i * tb * n_state..(i + 1) * tb * n_state])
                }
            };
            let mut sink = MemberSink {
                temperature: block(&mut out.temperature, i, count),
                forcing_sum: block(&mut out.forcing_sum, i, count),
                toa_imbalance: block(&mut out.toa_imbalance, i, count),
                ocean_heat_content_change: block(&mut out.ocean_heat_content_change, i, count),
                stochastic_forcing: block(&mut out.stochastic_forcing, i, count),
                species_forcing: (
                    &spec.species_forcing,
                    block(&mut out.species_forcing, i, count),
                ),
                concentration: (&spec.concentration, block(&mut out.concentration, i, count)),
                airborne_emissions: (
                    &spec.airborne_emissions,
                    block(&mut out.airborne_emissions, i, count),
                ),
                airborne_fraction: (
                    &spec.airborne_fraction,
                    block(&mut out.airborne_fraction, i, count),
                ),
            };
            let nonphysical = run_member(
                &self.layout,
                &compiled,
                &member.climate,
                &ebm,
                scenario,
                fixed,
                &prescribed,
                noise,
                options.reference,
                &mut workspace,
                &mut sink,
            );
            out.nonphysical_from
                .push(nonphysical.map_or(f64::INFINITY, |t| scenario.start_year() + t as f64));
        }
        Ok(out)
    }
}
