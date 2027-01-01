//! What drives a run: emissions of every species and the prescribed
//! natural forcings.

use crate::species::{InputMode, SpeciesKind, SpeciesTable};
use crate::table::{number, Table};
use crate::Error;

/// Emissions and prescribed forcing for one scenario.
///
/// Time is divided into *timepoints* (the middle of each year, where
/// emissions are given as annual rates) and *timebounds* (the start and end
/// of each year, where concentrations, forcing and temperature are
/// reported). `n` timepoints have `n + 1` timebounds.
#[derive(Debug, Clone)]
pub struct Scenario {
    /// Names of the species, in the order of the emissions columns.
    species: Vec<String>,
    n_timepoints: usize,
    start_year: f64,
    co2: Option<(usize, usize, usize)>,
    /// `emissions[t * n_species + s]`; NaN where a species is not emitted.
    emissions: Vec<f64>,
    /// `cumulative[t * n_species + s]` at timebound `t`.
    cumulative: Vec<f64>,
    bases: Vec<(String, Vec<f64>)>,
}

impl Scenario {
    /// A scenario with no emissions data yet (all NaN) and no forcing series.
    ///
    /// `start_year` is the first timebound, e.g. 1750.0. Fill the emissions
    /// through [`Scenario::emissions_mut`] and call [`Scenario::refresh`].
    pub fn new(species: &SpeciesTable, n_timepoints: usize, start_year: f64) -> Self {
        let n = species.len();
        let co2 = match (
            species.first_of(SpeciesKind::Co2),
            species.first_of(SpeciesKind::Co2Ffi),
            species.first_of(SpeciesKind::Co2Afolu),
        ) {
            (Some(a), Some(b), Some(c)) => Some((a, b, c)),
            _ => None,
        };
        let mut scenario = Self {
            species: species.names().to_vec(),
            n_timepoints,
            start_year,
            co2,
            emissions: vec![f64::NAN; n * n_timepoints],
            cumulative: vec![0.0; n * (n_timepoints + 1)],
            bases: Vec::new(),
        };
        scenario.refresh();
        scenario
    }

    /// Read a scenario from the scenario pack's CSV files.
    ///
    /// `emissions_parts` are tables with a `year` column (mid-year values
    /// such as 1750.5) and one column per emitted species; they are joined
    /// end to end, so the shared history and a scenario's future can be kept
    /// in separate files. Units are those of the species table: Gt CO₂ yr⁻¹
    /// for CO₂, Mt yr⁻¹ for CH₄, N₂O (as N₂O) and the short-lived forcers,
    /// kt yr⁻¹ for halogenated gases.
    ///
    /// `forcing` is a table with a `year` column on timebounds and one
    /// column per forcing series (for example `solar_erf`, `volcanic_erf`),
    /// in W m⁻². Its years must be consecutive, one per timebound.
    ///
    /// A repeated column, a missing or repeated year, and an empty or
    /// non-finite forcing value are errors. Python FaIR also refuses a NaN in
    /// a prescribed forcing; it takes forcing by position and does not see
    /// the years.
    pub fn from_csv(
        species: &SpeciesTable,
        emissions_parts: &[&str],
        forcing: &str,
    ) -> Result<Self, Error> {
        let mut years: Vec<f64> = Vec::new();
        let mut columns: Vec<Vec<f64>> = vec![Vec::new(); species.len()];
        let mut present = vec![true; species.len()];
        for (part_number, part) in emissions_parts.iter().enumerate() {
            let table = Table::parse(part)?;
            let year = table
                .column("year")
                .ok_or_else(|| Error::new("emissions table has no year column"))?;
            let mut map = vec![None; species.len()];
            for (c, name) in table.header.iter().enumerate() {
                if c == year {
                    continue;
                }
                let s = species.index(name).ok_or_else(|| {
                    Error::new(format!("emissions column {name:?} is not a known species"))
                })?;
                map[s] = Some(c);
            }
            for (s, column) in map.iter().enumerate() {
                if part_number > 0 && column.is_some() != present[s] {
                    return Err(Error::new(format!(
                        "emissions tables disagree on whether {:?} is emitted",
                        species.names()[s]
                    )));
                }
                present[s] = column.is_some();
            }
            for row in &table.rows {
                years.push(number(&row[year])?);
                for (s, column) in map.iter().enumerate() {
                    columns[s].push(match column {
                        Some(c) => number(&row[*c])?,
                        None => f64::NAN,
                    });
                }
            }
        }
        let n_timepoints = years.len();
        if n_timepoints == 0 {
            return Err(Error::new("no emissions rows"));
        }
        for pair in years.windows(2) {
            if pair[1] - pair[0] != 1.0 {
                return Err(Error::new(format!(
                    "emissions must be annual and in order, found {} after {}",
                    pair[1], pair[0]
                )));
            }
        }
        let mut scenario = Self::new(species, n_timepoints, years[0] - 0.5);
        for (s, column) in columns.iter().enumerate() {
            for (t, &value) in column.iter().enumerate() {
                scenario.emissions[t * species.len() + s] = value;
            }
        }
        scenario.refresh();

        let table = Table::parse(forcing)?;
        let year = table
            .column("year")
            .ok_or_else(|| Error::new("forcing table has no year column"))?;
        if table.rows.len() != n_timepoints + 1 {
            return Err(Error::new(format!(
                "forcing table has {} rows, expected one per timebound ({})",
                table.rows.len(),
                n_timepoints + 1
            )));
        }
        for (t, row) in table.rows.iter().enumerate() {
            let (found, expected) = (number(&row[year])?, scenario.start_year + t as f64);
            if found != expected {
                return Err(Error::new(format!(
                    "forcing must be given for every timebound in order, found year {found} \
                     where {expected} was expected"
                )));
            }
        }
        for (c, name) in table.header.iter().enumerate() {
            if c == year {
                continue;
            }
            let values = table
                .rows
                .iter()
                .map(|row| number(&row[c]))
                .collect::<Result<Vec<_>, _>>()?;
            scenario.set_forcing_series(name, values)?;
        }
        Ok(scenario)
    }

    /// Number of timepoints (years of emissions).
    pub fn n_timepoints(&self) -> usize {
        self.n_timepoints
    }

    /// Number of timebounds: one more than the number of timepoints.
    pub fn n_timebounds(&self) -> usize {
        self.n_timepoints + 1
    }

    /// Number of species per timepoint in [`Scenario::emissions`].
    pub fn n_species(&self) -> usize {
        self.species.len()
    }

    /// The year of the first timebound.
    pub fn start_year(&self) -> f64 {
        self.start_year
    }

    /// Emissions, `[timepoint * n_species + species]`.
    pub fn emissions(&self) -> &[f64] {
        &self.emissions
    }

    /// Mutable emissions. Call [`Scenario::refresh`] after editing.
    ///
    /// Any finite numbers are accepted, but not all of them make sense: see
    /// [`crate::Outputs::nonphysical_from`] for how a run reports emissions
    /// that remove more of a gas than there is.
    pub fn emissions_mut(&mut self) -> &mut [f64] {
        &mut self.emissions
    }

    /// Cumulative emissions at each timebound, `[timebound * n_species + species]`.
    pub fn cumulative_emissions(&self) -> &[f64] {
        &self.cumulative
    }

    /// Recompute what is derived from the emissions: total CO₂ emissions
    /// (fossil plus land use) and cumulative emissions of every species.
    pub fn refresh(&mut self) {
        let n = self.n_species();
        if let Some((co2, ffi, afolu)) = self.co2 {
            for t in 0..self.n_timepoints {
                self.emissions[t * n + co2] =
                    self.emissions[t * n + ffi] + self.emissions[t * n + afolu];
            }
        }
        self.cumulative[..n].fill(0.0);
        for t in 0..self.n_timepoints {
            for s in 0..n {
                // a running sum of the emissions alone, as numpy.cumsum
                let previous = if t == 0 {
                    0.0
                } else {
                    self.cumulative[t * n + s]
                };
                self.cumulative[(t + 1) * n + s] = if t == 0 {
                    self.emissions[s]
                } else {
                    previous + self.emissions[t * n + s]
                };
            }
        }
    }

    /// Add or replace a prescribed forcing series: one finite value per
    /// timebound.
    pub fn set_forcing_series(&mut self, name: &str, values: Vec<f64>) -> Result<(), Error> {
        if values.len() != self.n_timebounds() {
            return Err(Error::new("a forcing series needs one value per timebound"));
        }
        if let Some(t) = values.iter().position(|v| !v.is_finite()) {
            return Err(Error::new(format!(
                "forcing series {name:?} has no finite value for year {}",
                self.start_year + t as f64
            )));
        }
        match self.bases.iter_mut().find(|(n, _)| n == name) {
            Some(entry) => entry.1 = values,
            None => self.bases.push((name.to_string(), values)),
        }
        Ok(())
    }

    /// A prescribed forcing series by name.
    pub fn forcing_series(&self, name: &str) -> Option<&[f64]> {
        self.bases
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_slice())
    }

    /// A copy, or an error if there is no memory for it.
    pub(crate) fn try_clone(&self) -> Result<Self, Error> {
        let copy = |values: &[f64]| -> Result<Vec<f64>, Error> {
            let mut out = crate::try_filled(values.len(), 0.0)?;
            out.copy_from_slice(values);
            Ok(out)
        };
        Ok(Self {
            species: self.species.clone(),
            n_timepoints: self.n_timepoints,
            start_year: self.start_year,
            co2: self.co2,
            emissions: copy(&self.emissions)?,
            cumulative: copy(&self.cumulative)?,
            bases: self
                .bases
                .iter()
                .map(|(name, values)| Ok((name.clone(), copy(values)?)))
                .collect::<Result<_, Error>>()?,
        })
    }

    /// Check that the scenario was made for this species table and that every
    /// species the model needs emissions for has them.
    pub(crate) fn check(&self, species: &SpeciesTable) -> Result<(), Error> {
        if species.names() != self.species {
            return Err(Error::new(
                "the scenario was made for a different species table: \
                 the species or their order differ",
            ));
        }
        let n = self.n_species();
        for s in 0..n {
            let needed = match species.input_modes()[s] {
                InputMode::Emissions => {
                    species.greenhouse_gas()[s] || species.chemistry_from_emissions()[s]
                }
                InputMode::Calculated => species.kinds()[s] == SpeciesKind::Co2,
                _ => false,
            };
            if needed && (0..self.n_timepoints).any(|t| !self.emissions[t * n + s].is_finite()) {
                return Err(Error::new(format!(
                    "scenario has missing emissions for {:?}",
                    species.names()[s]
                )));
            }
        }
        Ok(())
    }
}
