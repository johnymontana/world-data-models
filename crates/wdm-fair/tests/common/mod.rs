//! Shared helpers for the reference comparisons: a small JSON reader for the
//! golden index, loading of the scenario pack, and error bookkeeping.
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use wdm_fair::{Ensemble, OutputSpec, Scenario, SpeciesTable};

/// A JSON value. Only what the golden index needs.
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Json>),
    Object(BTreeMap<String, Json>),
}

impl Json {
    pub fn parse(text: &str) -> Json {
        let bytes = text.as_bytes();
        let mut pos = 0;
        let value = parse_value(bytes, &mut pos);
        skip_space(bytes, &mut pos);
        assert_eq!(pos, bytes.len(), "trailing characters in JSON");
        value
    }

    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Object(map) => map.get(key),
            _ => None,
        }
    }

    pub fn str(&self) -> &str {
        match self {
            Json::String(s) => s,
            other => panic!("expected a string, found {other:?}"),
        }
    }

    pub fn num(&self) -> f64 {
        match self {
            Json::Number(n) => *n,
            other => panic!("expected a number, found {other:?}"),
        }
    }

    pub fn array(&self) -> &[Json] {
        match self {
            Json::Array(a) => a,
            other => panic!("expected an array, found {other:?}"),
        }
    }

    pub fn usizes(&self) -> Vec<usize> {
        self.array().iter().map(|v| v.num() as usize).collect()
    }

    pub fn strings(&self) -> Vec<String> {
        self.array().iter().map(|v| v.str().to_string()).collect()
    }
}

fn skip_space(b: &[u8], pos: &mut usize) {
    while *pos < b.len() && b[*pos].is_ascii_whitespace() {
        *pos += 1;
    }
}

fn parse_value(b: &[u8], pos: &mut usize) -> Json {
    skip_space(b, pos);
    match b[*pos] {
        b'{' => {
            *pos += 1;
            let mut map = BTreeMap::new();
            loop {
                skip_space(b, pos);
                if b[*pos] == b'}' {
                    *pos += 1;
                    return Json::Object(map);
                }
                let Json::String(key) = parse_value(b, pos) else {
                    panic!("object key must be a string")
                };
                skip_space(b, pos);
                assert_eq!(b[*pos], b':');
                *pos += 1;
                map.insert(key, parse_value(b, pos));
                skip_space(b, pos);
                if b[*pos] == b',' {
                    *pos += 1;
                }
            }
        }
        b'[' => {
            *pos += 1;
            let mut items = Vec::new();
            loop {
                skip_space(b, pos);
                if b[*pos] == b']' {
                    *pos += 1;
                    return Json::Array(items);
                }
                items.push(parse_value(b, pos));
                skip_space(b, pos);
                if b[*pos] == b',' {
                    *pos += 1;
                }
            }
        }
        b'"' => {
            *pos += 1;
            let mut out = Vec::new();
            while b[*pos] != b'"' {
                if b[*pos] == b'\\' {
                    *pos += 1;
                    out.push(match b[*pos] {
                        b'n' => b'\n',
                        b't' => b'\t',
                        other => other,
                    });
                } else {
                    out.push(b[*pos]);
                }
                *pos += 1;
            }
            *pos += 1;
            Json::String(String::from_utf8(out).unwrap())
        }
        b't' => {
            *pos += 4;
            Json::Bool(true)
        }
        b'f' => {
            *pos += 5;
            Json::Bool(false)
        }
        b'n' => {
            *pos += 4;
            Json::Null
        }
        _ => {
            let start = *pos;
            while *pos < b.len()
                && matches!(b[*pos], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')
            {
                *pos += 1;
            }
            Json::Number(
                std::str::from_utf8(&b[start..*pos])
                    .unwrap()
                    .parse()
                    .unwrap(),
            )
        }
    }
}

/// The repository root.
pub fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
}

/// The text of a file of the scenario pack.
pub fn pack_text(name: &str) -> String {
    read(&repo().join("packs/scenarios").join(name))
}

/// The calibrated ensemble from the scenario pack.
pub fn load_ensemble() -> Ensemble {
    let pack = repo().join("packs/scenarios");
    let species =
        SpeciesTable::from_csv(&read(&pack.join("species_configs_properties.csv"))).unwrap();
    Ensemble::from_fair_calibrate_csv(
        species,
        &read(&pack.join("calibrated_constrained_parameters.csv")),
    )
    .unwrap()
}

/// A scenario from the scenario pack, by name (for example `ssp245`).
pub fn load_scenario(ensemble: &Ensemble, name: &str) -> Scenario {
    let pack = repo().join("packs/scenarios");
    Scenario::from_csv(
        ensemble.species(),
        &[
            &read(&pack.join("emissions_historical.csv")),
            &read(&pack.join(format!("emissions_{name}.csv"))),
        ],
        &read(&pack.join("forcing_solar_volcanic.csv")),
    )
    .unwrap()
}

/// An RCMIP experiment from `validation/fair/rcmip`, by its name in the protocol.
///
/// Its natural forcing is the pack's, for the years of the experiment, or zero
/// where the manifest says so.
pub fn load_rcmip_scenario(ensemble: &Ensemble, name: &str) -> Scenario {
    let dir = repo().join("validation/fair/rcmip");
    let manifest = Json::parse(&read(&dir.join("manifest.json")));
    let entry = manifest
        .get("files")
        .unwrap()
        .array()
        .iter()
        .find(|file| file.get("experiment").unwrap().str() == name)
        .unwrap_or_else(|| panic!("no experiment {name}"));
    let natural = entry.get("natural_forcing") == Some(&Json::Bool(true));
    let emissions = read(&dir.join(entry.get("path").unwrap().str()));
    // emissions are on mid-year points, forcing on the year boundaries around them
    let year = |line: &str| line.split(',').next().unwrap().parse::<f64>().unwrap();
    let (first, last) = (
        year(emissions.lines().nth(1).unwrap()) - 0.5,
        year(emissions.lines().last().unwrap()) + 0.5,
    );
    let pack = pack_text("forcing_solar_volcanic.csv");
    let (header, rows) = pack.split_once('\n').unwrap();
    let mut forcing = format!("{header}\n");
    for row in rows
        .lines()
        .filter(|row| (first..=last).contains(&year(row)))
    {
        if natural {
            forcing.push_str(row);
        } else {
            forcing.push_str(&year(row).to_string());
            forcing.push_str(&",0".repeat(row.matches(',').count()));
        }
        forcing.push('\n');
    }
    Scenario::from_csv(ensemble.species(), &[&emissions], &forcing).unwrap()
}

/// One array of a reference dump.
#[derive(Debug, Clone)]
pub struct Array {
    pub name: String,
    pub run: String,
    pub shape: Vec<usize>,
    pub members: Vec<usize>,
    pub scenarios: Vec<String>,
    pub species: Vec<String>,
    pub years: Vec<usize>,
    /// The first timebound, where a set holds runs that start in different years.
    pub start_year: Option<usize>,
    pub data: Vec<f64>,
}

/// A reference dump: `index.json` plus raw little-endian f64 files.
pub struct Golden {
    pub index: Json,
    pub arrays: Vec<Array>,
}

impl Golden {
    pub fn load(dir: &Path) -> Golden {
        let index = Json::parse(&read(&dir.join("index.json")));
        let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut arrays = Vec::new();
        for entry in index.get("arrays").unwrap().array() {
            let file = entry.get("file").unwrap().str().to_string();
            let bytes = files.entry(file.clone()).or_insert_with(|| {
                std::fs::read(dir.join(&file)).unwrap_or_else(|e| panic!("{file}: {e}"))
            });
            let shape = entry.get("shape").unwrap().usizes();
            let offset = entry.get("offset").unwrap().num() as usize;
            let len: usize = shape.iter().product();
            let data = bytes[offset * 8..(offset + len) * 8]
                .as_chunks::<8>()
                .0
                .iter()
                .map(|c| f64::from_le_bytes(*c))
                .collect();
            arrays.push(Array {
                name: entry.get("name").unwrap().str().to_string(),
                run: entry
                    .get("run")
                    .map_or(String::new(), |r| r.str().to_string()),
                shape,
                // a full dump says "all" instead of listing every member
                members: match entry.get("members") {
                    Some(list @ Json::Array(_)) => list.usizes(),
                    _ => Vec::new(),
                },
                scenarios: entry.get("scenarios").map_or(Vec::new(), Json::strings),
                species: entry.get("species").map_or(Vec::new(), Json::strings),
                years: entry.get("years").map_or(Vec::new(), Json::usizes),
                start_year: entry.get("start_year").map(|y| y.num() as usize),
                data,
            });
        }
        Golden { index, arrays }
    }

    pub fn get(&self, run: &str, name: &str) -> &Array {
        self.arrays
            .iter()
            .find(|a| a.run == run && a.name == name)
            .unwrap_or_else(|| panic!("no array {run}/{name}"))
    }

    pub fn find(&self, run: &str, name: &str) -> Option<&Array> {
        self.arrays.iter().find(|a| a.run == run && a.name == name)
    }

    /// The inputs a scenario of this dump was run with.
    pub fn load_scenario(&self, ensemble: &Ensemble, name: &str) -> Scenario {
        match self.index.get("inputs") {
            None => load_scenario(ensemble, name),
            Some(inputs) => {
                assert_eq!(inputs.str(), "rcmip");
                load_rcmip_scenario(ensemble, name)
            }
        }
    }

    pub fn fair_version(&self) -> String {
        self.index
            .get("reference")
            .unwrap()
            .get("fair")
            .unwrap()
            .str()
            .to_string()
    }
}

/// The largest errors seen, by variable.
///
/// Two measures are kept. The *relative error* of a pair of values is
/// `|a − b| / max(|a|, |b|)`. The *scaled error* is `|a − b|` divided by the
/// largest magnitude in the reference array being compared, which stays
/// meaningful where a series passes through zero.
#[derive(Default)]
pub struct Errors {
    pub worst: BTreeMap<String, Worst>,
}

#[derive(Default)]
pub struct Worst {
    pub relative: f64,
    pub scaled: f64,
    pub at: String,
}

impl Errors {
    /// Compare two slices element by element. Two NaNs agree, and so do equal
    /// infinities; otherwise a NaN or an infinity on either side is an
    /// infinite error.
    pub fn compare(&mut self, variable: &str, context: &str, got: &[f64], want: &[f64]) {
        assert_eq!(got.len(), want.len(), "{variable}: length");
        let entry = self.worst.entry(variable.to_string()).or_default();
        let scale = want
            .iter()
            .filter(|v| v.is_finite())
            .fold(0.0_f64, |m, v| m.max(v.abs()));
        for (i, (&a, &b)) in got.iter().zip(want).enumerate() {
            if a == b || (a.is_nan() && b.is_nan()) {
                continue;
            }
            let (relative, scaled) = if !a.is_finite() || !b.is_finite() {
                (f64::INFINITY, f64::INFINITY)
            } else {
                let difference = (a - b).abs();
                (difference / a.abs().max(b.abs()), difference / scale)
            };
            if relative > entry.relative {
                entry.relative = relative;
                entry.at = format!("{context} [{i}]: got {a:e}, want {b:e}");
            }
            entry.scaled = entry.scaled.max(scaled);
        }
    }

    pub fn report(&self, title: &str) -> String {
        let mut out = format!("{title}\n");
        for (variable, worst) in &self.worst {
            out.push_str(&format!(
                "  {variable:<28} max rel err {:9.2e}   scaled {:9.2e}   {}\n",
                worst.relative, worst.scaled, worst.at
            ));
        }
        out
    }

    fn check(&self, title: &str, limits: &[(&str, f64)], measure: fn(&Worst) -> f64) {
        let report = self.report(title);
        for (variable, limit) in limits {
            let worst = self
                .worst
                .get(*variable)
                .unwrap_or_else(|| panic!("{variable} was not compared\n{report}"));
            assert!(
                measure(worst) < *limit,
                "{variable} exceeds {limit:e}\n{report}"
            );
        }
    }

    /// Print the report and assert that the relative error of every listed
    /// variable is within its tolerance.
    pub fn assert_within(&self, title: &str, limits: &[(&str, f64)]) {
        println!("{}", self.report(title));
        self.check(title, limits, |worst| worst.relative);
    }

    /// Assert that the scaled error of every listed variable is within its
    /// tolerance.
    pub fn assert_scaled_within(&self, title: &str, limits: &[(&str, f64)]) {
        self.check(title, limits, |worst| worst.scaled);
    }
}

/// The tolerance the port is held to on every model output.
pub const TOLERANCE: f64 = 1e-10;

pub const DETERMINISTIC_LIMITS: [(&str, f64); 6] = [
    ("temperature", TOLERANCE),
    ("forcing_sum", TOLERANCE),
    ("concentration", TOLERANCE),
    ("ocean_heat_content_change", TOLERANCE),
    ("toa_imbalance", TOLERANCE),
    ("airborne_fraction_co2", TOLERANCE),
];

/// Series that pass through zero.
pub const ZERO_CROSSING: [&str; 3] = ["forcing_sum", "toa_imbalance", "stochastic_forcing"];

/// Assert `limits` on the relative error of each variable.
///
/// Where the platform's `exp` is not the reference's, the variables in
/// [`ZERO_CROSSING`] are instead held to the same limit on their error
/// relative to the largest value of the series.
pub fn assert_limits(errors: &Errors, title: &str, golden: &Golden, limits: &[(&str, f64)]) {
    if exp_matches_reference(golden) {
        errors.assert_within(title, limits);
        return;
    }
    println!(
        "note: exp() on this platform differs from the one the reference was made \
         with; {ZERO_CROSSING:?} are compared relative to the largest value of each series"
    );
    let (scaled, strict): (Vec<_>, Vec<_>) = limits
        .iter()
        .partition(|(name, _)| ZERO_CROSSING.contains(name));
    errors.assert_within(title, &strict);
    errors.assert_scaled_within(title, &scaled);
}

/// Whether this platform's `exp` returns what the reference's did.
///
/// FaIR 2.2 computes `1 − exp(−x)` with `x` near 1e-9 for CO₂'s permanent
/// box, which turns a difference in the last bit of `exp` into a relative
/// difference of 1e-7 in that box's uptake. Python FaIR 2.2.5 itself differs
/// by up to 2e-6 in temperature between two builds of NumPy on one machine
/// for this reason. The golden set therefore records what `exp` returned
/// when it was made.
pub fn exp_matches_reference(golden: &Golden) -> bool {
    let probe = &golden.get("", "exp_probe").data;
    probe
        .as_chunks::<2>()
        .0
        .iter()
        .all(|pair| pair[0].exp() == pair[1])
}

/// What FaIR 2.2 is held to where `exp` is not the reference's: about ten
/// times the difference FaIR 2.2.5 shows against itself.
pub const V2_2_FOREIGN_EXP_TOLERANCE: f64 = 5e-5;

pub fn v2_2_tolerance() -> f64 {
    if exp_matches_reference(&golden("fair-2.2")) {
        TOLERANCE
    } else {
        println!(
            "note: exp() on this platform differs from the one the fair 2.2 reference \
             was made with; fair 2.2 results are compared to {V2_2_FOREIGN_EXP_TOLERANCE:e}"
        );
        V2_2_FOREIGN_EXP_TOLERANCE
    }
}

/// A committed reference set: `fair-2.3`, for example, or `rcmip-fair-2.3`.
pub fn golden(set: &str) -> Golden {
    Golden::load(&repo().join("validation/fair/golden").join(set))
}

/// The outputs the reference sets hold for every year.
pub fn climate_outputs(ensemble: &Ensemble) -> OutputSpec {
    let species = ensemble.species();
    let ghg: Vec<usize> = ["CO2", "CH4", "N2O"]
        .iter()
        .map(|n| species.index(n).unwrap())
        .collect();
    OutputSpec {
        stochastic_forcing: true,
        concentration: ghg.clone(),
        airborne_fraction: vec![ghg[0]],
        ..OutputSpec::climate()
    }
}
