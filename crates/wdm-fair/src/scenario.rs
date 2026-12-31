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
    n_species: usize,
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
            n_species: n,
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
    /// in W m⁻².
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
        if number(&table.rows[0][year])? != scenario.start_year {
            return Err(Error::new(
                "forcing table does not start at the first timebound",
            ));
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
            scenario.bases.push((name.clone(), values));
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
        self.n_species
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
        let n = self.n_species;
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

    /// Add or replace a prescribed forcing series, one value per timebound.
    pub fn set_forcing_series(&mut self, name: &str, values: Vec<f64>) -> Result<(), Error> {
        if values.len() != self.n_timebounds() {
            return Err(Error::new("a forcing series needs one value per timebound"));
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

    /// Check that every species the model needs emissions for has them.
    pub(crate) fn check(&self, species: &SpeciesTable) -> Result<(), Error> {
        if species.len() != self.n_species {
            return Err(Error::new("scenario and species table differ in size"));
        }
        let n = self.n_species;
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
