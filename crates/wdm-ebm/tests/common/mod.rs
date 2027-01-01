//! Reading the reference files in `validation/`.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::PathBuf;

pub fn validation(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../validation")
        .join(path)
}

/// Lines of a name, a tab and numbers; `#` starts a comment.
pub struct Golden(HashMap<String, Vec<f64>>);

impl Golden {
    pub fn load(name: &str) -> Golden {
        let path = validation("ebm/golden").join(name);
        let text =
            std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        Golden(
            text.lines()
                .filter(|l| !l.starts_with('#'))
                .map(|l| {
                    let (name, values) = l.split_once('\t').expect("a name and a tab");
                    let values = values.split(' ').map(|v| v.parse().unwrap()).collect();
                    (name.to_string(), values)
                })
                .collect(),
        )
    }

    pub fn get(&self, name: &str) -> &[f64] {
        self.0
            .get(name)
            .unwrap_or_else(|| panic!("no {name} in the golden file"))
    }

    /// Names of the cases that have a value called `key`, sorted.
    pub fn cases(&self, key: &str) -> Vec<&str> {
        let suffix = format!("/{key}");
        let mut names: Vec<&str> = self
            .0
            .keys()
            .filter_map(|n| n.strip_suffix(&suffix))
            .collect();
        names.sort_unstable();
        names
    }
}

pub fn largest_difference(a: &[f64], b: &[f64]) -> f64 {
    assert_eq!(a.len(), b.len());
    assert!(!a.is_empty());
    a.iter()
        .zip(b)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0, |m, d| {
            assert!(!d.is_nan());
            m.max(d)
        })
}
