//! What the model tracks: greenhouse gases, short-lived forcers, and the
//! forcing categories derived from them.
//!
//! FaIR calls each of these a *specie*. Some are emitted (CH₄, sulfur),
//! some are computed from others (CO₂ is the sum of two emitted species;
//! equivalent effective stratospheric chlorine is computed from the
//! halogenated gases), some are forcings with no substance behind them
//! (aerosol–cloud interactions, land use) and two are prescribed from outside
//! (solar and volcanic forcing). The table of species and their properties is
//! data, read from `species_configs_properties.csv` in the scenario pack.

use crate::table::{number, Table};
use crate::Error;

/// The role a species plays in the model.
///
/// The names in the table's `type` column are those of FaIR's
/// `fair.structure.species`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SpeciesKind {
    /// CO₂ emitted from fossil fuels and industry.
    Co2Ffi,
    /// CO₂ emitted from agriculture, forestry and other land use.
    Co2Afolu,
    /// Atmospheric CO₂, fed by the two emitted CO₂ species.
    Co2,
    /// Methane.
    Ch4,
    /// Nitrous oxide.
    N2o,
    /// CFC-11, the reference gas for stratospheric chlorine.
    Cfc11,
    /// Any other chlorine- or bromine-carrying gas.
    OtherHalogen,
    /// Fluorinated gases with no ozone effect.
    FGas,
    /// Sulfur dioxide.
    Sulfur,
    /// Black carbon.
    BlackCarbon,
    /// Organic carbon.
    OrganicCarbon,
    /// Other short-lived forcers: NH₃, NOx, VOC, CO.
    OtherSlcf,
    /// NOx from aviation (only used for contrails).
    NoxAviation,
    /// Equivalent effective stratospheric chlorine.
    Eesc,
    /// Ozone forcing.
    Ozone,
    /// Aerosol–radiation interactions.
    Ari,
    /// Aerosol–cloud interactions.
    Aci,
    /// Contrails and contrail cirrus.
    Contrails,
    /// Light-absorbing particles on snow and ice.
    Lapsi,
    /// Stratospheric water vapour from methane oxidation.
    StratosphericWaterVapour,
    /// Land use change (surface albedo).
    LandUse,
    /// Volcanic forcing.
    Volcanic,
    /// Solar forcing.
    Solar,
    /// Anything else; takes no part in the model.
    Unspecified,
}

impl SpeciesKind {
    fn parse(text: &str) -> Result<Self, Error> {
        Ok(match text {
            "co2 ffi" => Self::Co2Ffi,
            "co2 afolu" => Self::Co2Afolu,
            "co2" => Self::Co2,
            "ch4" => Self::Ch4,
            "n2o" => Self::N2o,
            "cfc-11" => Self::Cfc11,
            "other halogen" => Self::OtherHalogen,
            "f-gas" => Self::FGas,
            "sulfur" => Self::Sulfur,
            "black carbon" => Self::BlackCarbon,
            "organic carbon" => Self::OrganicCarbon,
            "other slcf" => Self::OtherSlcf,
            "nox aviation" => Self::NoxAviation,
            "eesc" => Self::Eesc,
            "ozone" => Self::Ozone,
            "ari" => Self::Ari,
            "aci" => Self::Aci,
            "contrails" => Self::Contrails,
            "lapsi" => Self::Lapsi,
            "h2o stratospheric" => Self::StratosphericWaterVapour,
            "land use" => Self::LandUse,
            "volcanic" => Self::Volcanic,
            "solar" => Self::Solar,
            "unspecified" => Self::Unspecified,
            other => return Err(Error::new(format!("unknown species type {other:?}"))),
        })
    }

    /// Whether this is a halogenated or fluorinated gas (a "minor" greenhouse gas).
    pub fn is_minor_greenhouse_gas(self) -> bool {
        matches!(self, Self::Cfc11 | Self::OtherHalogen | Self::FGas)
    }
}

/// How a species is driven.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputMode {
    /// Emissions are given and the model works out the rest.
    Emissions,
    /// Concentrations are given (not supported by this port).
    Concentration,
    /// The forcing time series is given.
    Forcing,
    /// Everything is computed from other species.
    Calculated,
}

macro_rules! properties {
    ($($(#[$doc:meta])* $variant:ident => $column:literal,)*) => {
        /// A numeric property of a species: a column of the species table.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        #[repr(usize)]
        pub enum Property {
            $($(#[$doc])* $variant,)*
        }

        impl Property {
            /// Every property, in storage order.
            pub const ALL: &'static [Property] = &[$(Property::$variant,)*];

            /// The column name in the species table.
            pub fn column(self) -> &'static str {
                match self { $(Property::$variant => $column,)* }
            }
        }
    };
}

properties! {
    /// Share of emissions entering atmospheric box 0.
    PartitionFraction0 => "partition_fraction0",
    /// Share of emissions entering atmospheric box 1.
    PartitionFraction1 => "partition_fraction1",
    /// Share of emissions entering atmospheric box 2.
    PartitionFraction2 => "partition_fraction2",
    /// Share of emissions entering atmospheric box 3.
    PartitionFraction3 => "partition_fraction3",
    /// Lifetime of box 0 in the unperturbed atmosphere, years.
    UnperturbedLifetime0 => "unperturbed_lifetime0",
    /// Lifetime of box 1, years.
    UnperturbedLifetime1 => "unperturbed_lifetime1",
    /// Lifetime of box 2, years.
    UnperturbedLifetime2 => "unperturbed_lifetime2",
    /// Lifetime of box 3, years.
    UnperturbedLifetime3 => "unperturbed_lifetime3",
    /// Tropospheric adjustment: effective forcing is `(1 + this)` times the
    /// stratospherically adjusted forcing.
    TroposphericAdjustment => "tropospheric_adjustment",
    /// Efficacy of the forcing in warming the surface (1 for all but volcanic
    /// forcing in the standard calibration).
    ForcingEfficacy => "forcing_efficacy",
    /// Forcing feedback per kelvin of surface warming, W m⁻² K⁻¹.
    ForcingTemperatureFeedback => "forcing_temperature_feedback",
    /// Multiplier on the computed forcing.
    ForcingScale => "forcing_scale",
    /// Molecular weight, g mol⁻¹.
    MolecularWeight => "molecular_weight",
    /// Pre-industrial concentration (ppm for CO₂, ppb for CH₄ and N₂O, ppt otherwise).
    BaselineConcentration => "baseline_concentration",
    /// Concentration at which the greenhouse gas forcing formula is zero.
    ForcingReferenceConcentration => "forcing_reference_concentration",
    /// Reference emissions (unused by this port).
    ForcingReferenceEmissions => "forcing_reference_emissions",
    /// Pre-industrial 100-year time-integrated airborne fraction, years.
    Iirf0 => "iirf_0",
    /// Change of the time-integrated airborne fraction per unit airborne burden.
    IirfAirborne => "iirf_airborne",
    /// Change per unit cumulative uptake by land and ocean.
    IirfUptake => "iirf_uptake",
    /// Change per kelvin of warming.
    IirfTemperature => "iirf_temperature",
    /// Pre-industrial (natural or background) emissions.
    BaselineEmissions => "baseline_emissions",
    /// Constant `g1` of the lifetime scaling (Leach et al. 2021, defined below eq. 5).
    G1 => "g1",
    /// Constant `g0` of the lifetime scaling.
    G0 => "g0",
    /// Radiative efficiency of a minor greenhouse gas, W m⁻² ppb⁻¹.
    GreenhouseGasRadiativeEfficiency => "greenhouse_gas_radiative_efficiency",
    /// Contrail forcing per unit emission.
    ContrailsRadiativeEfficiency => "contrails_radiative_efficiency",
    /// Aerosol–radiation forcing per unit emission or concentration.
    ErfariRadiativeEfficiency => "erfari_radiative_efficiency",
    /// Stratospheric water vapour forcing per ppb of methane.
    H2oStratosphericFactor => "h2o_stratospheric_factor",
    /// Forcing of light-absorbing particles on snow per unit emission.
    LapsiRadiativeEfficiency => "lapsi_radiative_efficiency",
    /// Land use forcing per unit cumulative emission.
    LandUseCumulativeEmissionsToForcing => "land_use_cumulative_emissions_to_forcing",
    /// Ozone forcing per unit emission or concentration.
    OzoneRadiativeEfficiency => "ozone_radiative_efficiency",
    /// Chlorine atoms per molecule.
    ClAtoms => "cl_atoms",
    /// Bromine atoms per molecule.
    BrAtoms => "br_atoms",
    /// Fraction of the gas broken down in the stratosphere.
    FractionalRelease => "fractional_release",
    /// Scale `β` of the aerosol–cloud forcing (set on the ACI species).
    AciScale => "aci_scale",
    /// Shape `s` of the aerosol–cloud forcing for an emitted precursor.
    AciShape => "aci_shape",
    /// Sensitivity of the methane lifetime to this species.
    Ch4LifetimeChemicalSensitivity => "ch4_lifetime_chemical_sensitivity",
    /// Sensitivity of the methane lifetime to warming (set on CH₄), K⁻¹.
    LifetimeTemperatureSensitivity => "lifetime_temperature_sensitivity",
}

/// The species and their default properties.
#[derive(Debug, Clone)]
pub struct SpeciesTable {
    names: Vec<String>,
    kinds: Vec<SpeciesKind>,
    input_modes: Vec<InputMode>,
    greenhouse_gas: Vec<bool>,
    chemistry_from_emissions: Vec<bool>,
    chemistry_from_concentration: Vec<bool>,
    /// `values[property * n + species]`
    values: Vec<f64>,
}

impl SpeciesTable {
    /// Read a species table in the layout of FaIR's
    /// `species_configs_properties.csv`.
    ///
    /// A property that does not apply to a species is `nan` or empty. That is
    /// not checked here, because a calibration may supply the value: an
    /// [`crate::Ensemble`] refuses a species without a value the model reads.
    /// A flag must be given.
    pub fn from_csv(text: &str) -> Result<Self, Error> {
        let table = Table::parse(text)?;
        let n = table.rows.len();
        let col = |name: &str| {
            table
                .column(name)
                .ok_or_else(|| Error::new(format!("species table has no column {name:?}")))
        };
        let flag = |cell: &str| -> Result<bool, Error> {
            match cell.trim() {
                "1" | "True" | "true" | "1.0" => Ok(true),
                "0" | "False" | "false" | "0.0" => Ok(false),
                other => Err(Error::new(format!("not a flag: {other:?}"))),
            }
        };
        let (c_name, c_type, c_mode) = (col("name")?, col("type")?, col("input_mode")?);
        let (c_ghg, c_ace, c_acc) = (
            col("greenhouse_gas")?,
            col("aerosol_chemistry_from_emissions")?,
            col("aerosol_chemistry_from_concentration")?,
        );
        let mut out = Self {
            names: Vec::with_capacity(n),
            kinds: Vec::with_capacity(n),
            input_modes: Vec::with_capacity(n),
            greenhouse_gas: Vec::with_capacity(n),
            chemistry_from_emissions: Vec::with_capacity(n),
            chemistry_from_concentration: Vec::with_capacity(n),
            values: vec![f64::NAN; Property::ALL.len() * n],
        };
        for row in &table.rows {
            out.names.push(row[c_name].clone());
            out.kinds.push(SpeciesKind::parse(&row[c_type])?);
            out.input_modes.push(match row[c_mode].as_str() {
                "emissions" => InputMode::Emissions,
                "concentration" => InputMode::Concentration,
                "forcing" => InputMode::Forcing,
                "calculated" => InputMode::Calculated,
                other => return Err(Error::new(format!("unknown input mode {other:?}"))),
            });
            out.greenhouse_gas.push(flag(&row[c_ghg])?);
            out.chemistry_from_emissions.push(flag(&row[c_ace])?);
            out.chemistry_from_concentration.push(flag(&row[c_acc])?);
        }
        for &property in Property::ALL {
            let c = col(property.column())?;
            for (s, row) in table.rows.iter().enumerate() {
                out.values[property as usize * n + s] = number(&row[c])?;
            }
        }
        Ok(out)
    }

    /// Number of species.
    pub fn len(&self) -> usize {
        self.names.len()
    }

    /// Whether the table has no species.
    pub fn is_empty(&self) -> bool {
        self.names.is_empty()
    }

    /// Species names, in table order. All per-species arrays use this order.
    pub fn names(&self) -> &[String] {
        &self.names
    }

    /// The position of a species by name.
    pub fn index(&self, name: &str) -> Option<usize> {
        self.names.iter().position(|n| n == name)
    }

    /// The role of each species.
    pub fn kinds(&self) -> &[SpeciesKind] {
        &self.kinds
    }

    /// How each species is driven.
    pub fn input_modes(&self) -> &[InputMode] {
        &self.input_modes
    }

    /// Whether each species is a greenhouse gas with a gas cycle.
    pub fn greenhouse_gas(&self) -> &[bool] {
        &self.greenhouse_gas
    }

    /// Whether each species' emissions take part in aerosol and methane chemistry.
    pub fn chemistry_from_emissions(&self) -> &[bool] {
        &self.chemistry_from_emissions
    }

    /// Whether each species' concentration takes part in aerosol and methane chemistry.
    pub fn chemistry_from_concentration(&self) -> &[bool] {
        &self.chemistry_from_concentration
    }

    /// The default value of a property for one species.
    pub fn get(&self, property: Property, species: usize) -> f64 {
        self.values[property as usize * self.len() + species]
    }

    /// The default values of a property for all species.
    pub fn property(&self, property: Property) -> &[f64] {
        let n = self.len();
        &self.values[property as usize * n..(property as usize + 1) * n]
    }

    /// Change the default value of a property for one species.
    pub fn set(&mut self, property: Property, species: usize, value: f64) {
        let n = self.len();
        self.values[property as usize * n + species] = value;
    }

    /// The first species of a kind, if any.
    pub fn first_of(&self, kind: SpeciesKind) -> Option<usize> {
        self.kinds.iter().position(|&k| k == kind)
    }

    pub(crate) fn values(&self) -> &[f64] {
        &self.values
    }
}
