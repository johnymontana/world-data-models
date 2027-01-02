#!/usr/bin/env python3
"""Build packs/stock-turnover/: lifetimes, numbers in use and emissions for the
stock-turnover page, for the world's cars and its coal power plants.

    uv venv .venv && uv pip install --python .venv/bin/python pyarrow==27.0.0
    .venv/bin/python -I pipeline/build_turnover_pack.py --cache DIR

Needs Python 3.10 or newer, pyarrow (for one Parquet file) and `pdftotext`
(poppler-utils). Downloads go to --cache and are reused from there, about 8 MB.

  cases.json            the defaults of each case, each with its source
  car-lifetimes.csv     Held et al. (2021), Table 1: Weibull fits for 31 countries
  coal-retirements.csv  US coal units retired in 2002-2025: opening, retirement, size

Numbers taken from a paper's text are typed in below. The script fetches the
paper and refuses to write the pack if the sentence is not in it. Every source
is pinned by SHA-256.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RETRIEVED = "2027-01-01"
CC_BY = {"spdx": "CC-BY-4.0", "url": "https://creativecommons.org/licenses/by/4.0/"}

SOURCES = {
    "held.pdf": ("https://link.springer.com/content/pdf/10.1186/s12544-020-00464-0.pdf", "79891101b916e63d1cfcceb56dcfac7ae89a20f86f9b2b9e7f064beb12035aa7"),
    "yan.pdf": ("https://essd.copernicus.org/articles/16/4497/2024/essd-16-4497-2024.pdf", "9d2205b39f1a6e997e6ddb186cc0dabc89293139c6b72eff0ac7cf11f93f6813"),
    "cui.pdf": ("https://www.nature.com/articles/s41467-019-12618-3.pdf", "2d4358d0d7d0fefb0e2174544860b9b87b073fdc57129071a8a20e1535442415"),
    "cui-source-data.xlsx": ("https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-019-12618-3/MediaObjects/41467_2019_12618_MOESM2_ESM.xlsx", "932e6a6f5986b80c8b8e25b291b6252c3c7821ebabeac84a3ed0cf72737b11ed"),
    "eia860m.parquet": ("https://s3.us-west-2.amazonaws.com/pudl.catalyst.coop/v2026.12.0/core_eia860m__changelog_generators.parquet", "138677b571df32873cf5d76e571199dc71047bc6ef40390d31487a8d915dfa77"),
}

# Sentences the numbers are read from, as pdftotext gives them with spaces collapsed.
SENTENCES = {
    "held.pdf": ["the Weibull average lifespan shows a mean of 21.8 years", "licensed under a Creative Commons Attribution 4.0 International License"],
    "yan.pdf": [
        "to 2.3 billion in 2020",
        "tions of PLDVs and MCs in the global vehicle stock were 50 % and 32 %, respectively, and their CO2 emissions were 2.6 and 0.3 Gt, respectively",
        "the Creative Commons Attribution 4.0 License",
    ],
    "cui.pdf": ["have retired at an average lifetime of 46 years globally", "320 GW or 16% of global installed"],
}


def need(condition: bool, message: str) -> None:
    if not condition:
        sys.exit(message)


def fetch(cache: Path, name: str) -> Path:
    url, pin = SOURCES[name]
    path = cache / name
    if not path.exists():
        print(f"fetching {url}")
        request = urllib.request.Request(url, headers={"User-Agent": "curl/8"})
        with urllib.request.urlopen(request, timeout=300) as response:
            path.write_bytes(response.read())
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    need(digest == pin, f"{name}: the source has changed (sha256 {digest}, pinned {pin})")
    return path


def pdf_text(path: Path, *flags: str) -> str:
    return subprocess.run(["pdftotext", *flags, str(path), "-"], check=True, capture_output=True, text=True).stdout


def check_sentences(cache: Path) -> None:
    for name, sentences in SENTENCES.items():
        text = re.sub(r"\s+", " ", pdf_text(fetch(cache, name)))
        for sentence in sentences:
            need(sentence in text, f'{name} does not say "{sentence}"')


def car_lifetimes(cache: Path) -> list[tuple[str, str, str]]:
    """Country, mean lifetime (years) and shape of the Weibull fit, as printed."""
    text = pdf_text(fetch(cache, "held.pdf"), "-layout")
    table = text[text.index("Table 1 Cumulative Survival Probability") : text.index("Legend: Weibull average lifetime")]
    rows = re.findall(r"^([A-Z]{3})\s+(\d+\.\d)\s+(\d\.\d)\s", table, re.M)
    need(len(rows) == 31, f"{len(rows)} countries in Table 1 instead of 31")
    return rows


def weibull_sd(mean: float, shape: float) -> float:
    return mean * math.sqrt(math.gamma(1 + 2 / shape) / math.gamma(1 + 1 / shape) ** 2 - 1)


def coal_retirements(cache: Path) -> list[tuple[str, str, float]]:
    """Every US coal unit's latest record, kept if it retired in 2002-2025."""
    import pyarrow.parquet as pq

    columns = ["report_date", "plant_id_eia", "generator_id", "technology_description", "operational_status", "generator_operating_date", "generator_retirement_date", "capacity_mw"]
    latest: dict[tuple, dict] = {}
    for row in pq.read_table(fetch(cache, "eia860m.parquet"), columns=columns).to_pylist():
        if row["technology_description"] not in ("Conventional Steam Coal", "Coal Integrated Gasification Combined Cycle"):
            continue
        key = (row["plant_id_eia"], row["generator_id"])
        if key not in latest or row["report_date"] > latest[key]["report_date"]:
            latest[key] = row
    out = []
    for row in latest.values():
        opened, retired = row["generator_operating_date"], row["generator_retirement_date"]
        if row["operational_status"] == "retired" and opened and retired and row["capacity_mw"] and 2002 <= retired.year <= 2025:
            out.append((f"{opened:%Y-%m}", f"{retired:%Y-%m}", row["capacity_mw"]))
    return sorted(out)


def spread_by_capacity(rows: list[tuple[str, str, float]]) -> tuple[float, float]:
    """Mean and standard deviation of the age at retirement, years, weighted by capacity."""
    months = lambda at: int(at[:4]) * 12 + int(at[5:])
    ages = [((months(retired) - months(opened)) / 12, mw) for opened, retired, mw in rows]
    total = sum(mw for _, mw in ages)
    mean = sum(a * mw for a, mw in ages) / total
    return mean, math.sqrt(sum(mw * (a - mean) ** 2 for a, mw in ages) / total)


def sheet(path: Path, title: str) -> dict[str, str]:
    """Cell values of one sheet of an xlsx file, by address."""
    with zipfile.ZipFile(path) as book:
        strip = lambda s: re.sub("<[^>]+>", "", s)
        strings = [strip(s) for s in re.findall(r"<si>(.*?)</si>", book.read("xl/sharedStrings.xml").decode(), re.S)]
        rel = re.search(rf'<sheet [^>]*name="{title}"[^>]*r:id="(\w+)"', book.read("xl/workbook.xml").decode()).group(1)
        rels = book.read("xl/_rels/workbook.xml.rels").decode()
        target = next(re.search(r'Target="([^"]+)"', r).group(1) for r in re.findall(r"<Relationship [^>]+>", rels) if f'Id="{rel}"' in r)
        xml = book.read(f"xl/{target}").decode()
    cells = re.findall(r'<c r="([A-Z]+\d+)"([^>]*)>(?:<f.*?(?:</f>|/>))?<v>(.*?)</v>', xml, re.S)
    return {at: strings[int(v)] if 't="s"' in a else v for at, a, v in cells}


def coal_today(cache: Path) -> tuple[float, float]:
    """World coal power: Mt CO2e in 2017 (Figure 2a) and GW in use (Supplementary Figure 2)."""
    path = fetch(cache, "cui-source-data.xlsx")
    a = sheet(path, "Figure 2a")
    column = next(re.sub(r"\d", "", at) for at, v in a.items() if v == "2017")
    row = next(re.sub(r"\D", "", at) for at, v in a.items() if v == "Existing")
    b = sheet(path, "Supplementary Figure 2")
    beside = lambda label: float(b["B" + next(at[1:] for at, v in b.items() if v == label)])
    return float(a[column + row]) * 1000, beside("Existing") + beside("Estimated Retirement by 2030")


def source(name: str, **extra) -> dict:
    url, pin = SOURCES[name]
    return {"url": url, "retrieved": RETRIEVED, "upstream_sha256": pin, **extra}


HELD = "Held, M., Rosat, N., Georges, G., Pengg, H., Boulouchos, K. (2021): Lifespans of passenger cars in Europe: empirical modelling of fleet turnover dynamics. European Transport Research Review 13, 9, https://doi.org/10.1186/s12544-020-00464-0"
YAN = "Yan, L., et al. (2024): Modeling fuel-, vehicle-type-, and age-specific CO2 emissions from global on-road vehicles in 1970-2020. Earth System Science Data 16, 4497-4509, https://doi.org/10.5194/essd-16-4497-2024"
CUI = "Cui, R. Y., et al. (2019): Quantifying operational lifetimes for coal power plants under the Paris goals. Nature Communications 10, 4759, https://doi.org/10.1038/s41467-019-12618-3"
# The DOI of the data release used. The PUDL software has another one, and another licence (MIT).
PUDL_DOI = "10.5281/zenodo.25027267"
PUDL = f"Catalyst Cooperative (2026): The Public Utility Data Liberation (PUDL) Project, version 2026.12.0, https://doi.org/{PUDL_DOI}, from U.S. Energy Information Administration, Form EIA-860M"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "packs" / "stock-turnover")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    args.out.mkdir(parents=True, exist_ok=True)

    check_sentences(args.cache)
    cars = car_lifetimes(args.cache)
    car_mean = sum(float(m) for _, m, _ in cars) / len(cars)
    need(round(car_mean, 1) == 21.8, f"Table 1 averages {car_mean}, not the 21.8 years in the text")
    car_spread = sum(weibull_sd(float(m), float(k)) for _, m, k in cars) / len(cars)
    low = sum(float(shape) == 2 for _, _, shape in cars)
    high = sum(float(shape) == 6 for _, _, shape in cars)
    retired = coal_retirements(args.cache)
    us_mean, us_spread = spread_by_capacity(retired)
    print(f"cars {car_mean:.3f} ± {car_spread:.3f} years; US coal {us_mean:.3f} ± {us_spread:.3f} years, {len(retired)} units")
    coal_mt, coal_gw = coal_today(args.cache)
    print(f"coal {coal_mt} Mt CO2e, {coal_gw} GW")
    need(round(0.16 * coal_gw, -1) in (320, 330), f"{coal_gw} GW does not fit '320 GW or 16%'")

    number = lambda value, src, note: {"value": value, "source": src, "note": note}
    cases = {
        "cases": [
            {
                "id": "cars",
                "label": "Cars",
                "thing": "cars",
                "unit": "million cars",
                "intensity_unit": "t CO₂ a year per car",
                "mean_lifetime": number(round(car_mean, 1), "held-2021", "Mean over 31 European countries of the average lifetime in Table 1; 21.8 years is also in the text. It counts a car that is exported as gone."),
                "spread": number(round(car_spread, 1), "held-2021", (
                    f"We averaged the standard deviations of the {len(cars)} national Weibull fits in Table 1. "
                    f"The shape parameter was limited to 2–6. Of {len(cars)} fits, {low + high} reached a limit "
                    f"({low} at 2 and {high} at 6), so the limits affect the spread."
                )),
                "stock": number(1150, "yan-2024", "50 % of 2.3 billion road vehicles in the world in 2020 were passenger cars. About 10 million of them were electric, counted here as fossil."),
                "intensity": number(round(2600 / 1150, 2), "yan-2024", "2.6 Gt CO₂ from passenger cars in 2020, divided by the number of cars. Tailpipe CO₂ only. Traffic was low in 2020."),
            },
            {
                "id": "coal",
                "label": "Coal power plants",
                "thing": "coal power",
                "unit": "GW",
                "intensity_unit": "Mt CO₂ a year per GW",
                "mean_lifetime": number(46, "cui-2019", "Average lifetime of retired coal units in the world, in the text."),
                "spread": number(round(us_spread, 1), "pudl-eia860m", f"Our calculation, for the United States only: the standard deviation of the age at retirement of {len(retired)} coal units retired in 2002–2025, weighted by capacity. No openly licensed table of retirements for the world was found."),
                "stock": number(round(coal_gw), "cui-2019", "World coal power in use when the paper was written: source data of Supplementary Figure 2, the units staying to 2030 and those retiring before."),
                "intensity": number(round(coal_mt / coal_gw, 2), "cui-2019", "10.2 Gt CO₂-equivalent from coal power in 2017 (source data of Figure 2a, modelled by the authors), divided by the capacity in use, and treated here as CO₂."),
            },
        ],
        "starting_choices": {
            "note": "Where the controls start. These are not data and not a forecast: they are there to be changed.",
            "clean_by": 2035,
            "shape": "s-curve",
            "growth": 0,
            "retire_at": 30,
        },
    }

    csv = lambda head, rows: (head + "\n" + "".join(",".join(str(c) for c in row) + "\n" for row in rows)).encode()
    files = {
        "cases.json": (
            (json.dumps(cases, indent=1, ensure_ascii=False) + "\n").encode(),
            {
                "title": "Lifetimes, numbers in use and emissions of cars and coal power plants",
                "description": "Each number names the `sources` entry it comes from and says how. `starting_choices` are positions of the page's controls, not data.",
                "sources": {
                    "held-2021": source("held.pdf", title="Held et al. (2021)", doi="10.1186/s12544-020-00464-0", where="section 3.1 and Table 1", licence=CC_BY, attribution=HELD),
                    "yan-2024": source("yan.pdf", title="Yan et al. (2024)", doi="10.5194/essd-16-4497-2024", where="sections 3.1 and 3.2", licence=CC_BY, attribution=YAN),
                    "cui-2019": source("cui-source-data.xlsx", title="Cui et al. (2019)", doi="10.1038/s41467-019-12618-3", where="section 'Lifetime limits for coal power plants', and the source data of Figures 2a and S2", paper_sha256=SOURCES["cui.pdf"][1], licence=CC_BY, attribution=CUI),
                    "pudl-eia860m": source("eia860m.parquet", title="PUDL, from Form EIA-860M", doi=PUDL_DOI, version="v2026.12.0", where="coal-retirements.csv in this pack", licence=CC_BY, attribution=PUDL),
                },
                "licence": CC_BY,
                "attribution": f"{HELD}; {YAN}; {CUI}; {PUDL}",
                "modified": True,
            },
        ),
        "car-lifetimes.csv": (
            csv("country,mean_years,shape", cars),
            {
                "title": "Weibull fits of car lifetimes in 31 European countries, 2016",
                "description": "Held et al. (2021), Table 1, as printed: ISO 3166-1 alpha-3 code, average lifetime (years) and shape of the Weibull curve. The fits limited the shape to 2-6. The second, Gaussian part that the paper fits for countries importing used cars is left out.",
                "source": source("held.pdf", doi="10.1186/s12544-020-00464-0", where="Table 1"),
                "licence": CC_BY,
                "attribution": HELD,
                "modified": True,
            },
        ),
        "coal-retirements.csv": (
            csv("opened,retired,capacity_mw", retired),
            {
                "title": "Coal units retired in the United States, 2002-2025",
                "description": "Month a generating unit opened, month it retired, and its nameplate capacity in MW. Each unit's latest record with status 'retired' and a coal technology.",
                "source": source("eia860m.parquet", doi=PUDL_DOI, version="v2026.12.0"),
                "sources": {
                    "eia": {
                        "title": "Form EIA-860M, the survey behind the table",
                        "url": "https://www.eia.gov/electricity/data/eia860m/",
                        "licence": {"spdx": "LicenseRef-US-public-domain", "url": "https://www.eia.gov/about/copyrights_reuse.php"},
                        "attribution": "Source: U.S. Energy Information Administration",
                    }
                },
                "licence": CC_BY,
                "attribution": PUDL,
                "modified": True,
            },
        ),
    }
    entries = []
    for name, (data, about) in files.items():
        (args.out / name).write_bytes(data)
        entries.append({"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), **about})
    manifest = {
        "pack": "stock-turnover",
        "format": 1,
        "description": "How long cars and coal power plants last, how many are in use and what they emit: the starting numbers of the stock-turnover page.",
        "built_by": "pipeline/build_turnover_pack.py",
        "files": entries,
    }
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
