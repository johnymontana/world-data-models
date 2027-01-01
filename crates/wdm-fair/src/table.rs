//! A minimal reader for comma-separated tables.
//!
//! The data packs are plain CSV with a header row, written by
//! `validation/fair/build_pack.py`. Numbers are written with the shortest
//! decimal string that round-trips, and Rust's `str::parse::<f64>` rounds
//! correctly, so values are read back bit for bit.

use crate::Error;

/// A parsed table: a header and rows of text cells.
#[derive(Debug, Clone)]
pub struct Table {
    /// Column names from the first line.
    pub header: Vec<String>,
    /// One entry per data line; each has as many cells as the header.
    pub rows: Vec<Vec<String>>,
}

impl Table {
    /// Parse CSV text. Fields may be wrapped in double quotes; blank lines
    /// are skipped. Every row must have as many fields as the header, and no
    /// two columns may have the same name.
    pub fn parse(text: &str) -> Result<Self, Error> {
        let mut lines = text
            .lines()
            .map(|l| l.trim_end_matches('\r'))
            .filter(|l| !l.is_empty());
        let header = split_line(lines.next().ok_or_else(|| Error::new("empty table"))?);
        for (c, name) in header.iter().enumerate() {
            if header[..c].contains(name) {
                return Err(Error::new(format!("duplicate column {name:?}")));
            }
        }
        let mut rows = Vec::new();
        for (number, line) in lines.enumerate() {
            let cells = split_line(line);
            if cells.len() != header.len() {
                return Err(Error::new(format!(
                    "row {} has {} fields, the header has {}",
                    number + 2,
                    cells.len(),
                    header.len()
                )));
            }
            rows.push(cells);
        }
        Ok(Self { header, rows })
    }

    /// The position of a named column.
    pub fn column(&self, name: &str) -> Option<usize> {
        self.header.iter().position(|h| h == name)
    }
}

/// Parse a cell as a number. An empty cell is NaN, as in pandas.
pub fn number(cell: &str) -> Result<f64, Error> {
    let cell = cell.trim();
    if cell.is_empty() {
        return Ok(f64::NAN);
    }
    cell.parse::<f64>()
        .map_err(|_| Error::new(format!("not a number: {cell:?}")))
}

fn split_line(line: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            '"' => quoted = !quoted,
            ',' if !quoted => cells.push(std::mem::take(&mut cell)),
            _ => cell.push(c),
        }
    }
    cells.push(cell);
    cells
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quotes_and_blanks() {
        let t = Table::parse("a,b,c\r\n1,\"x, y\",\n\n2,\"say \"\"hi\"\"\",3\n").unwrap();
        assert_eq!(t.header, ["a", "b", "c"]);
        assert_eq!(t.rows[0], ["1", "x, y", ""]);
        assert_eq!(t.rows[1], ["2", "say \"hi\"", "3"]);
        assert!(number(&t.rows[0][2]).unwrap().is_nan());
        assert_eq!(number("0.1").unwrap(), 0.1);
        assert!(Table::parse("a,b\n1\n").is_err());
        assert!(Table::parse("a,b,a\n1,2,3\n").is_err());
    }
}
