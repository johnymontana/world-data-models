#!/usr/bin/env python3
"""Build packs/emissions-by-gas/: national emissions of CO2, CH4, N2O and the
fluorinated gases, 1750-2025, from PRIMAP-hist 2.8, for the gas section of /kaya.

    python3 -I pipeline/build_gases_pack.py --cache DIR           # write the pack
    python3 -I pipeline/build_gases_pack.py --cache DIR --check   # rebuild, compare bytes, write nothing

Needs Python 3.10 or newer and `pdftotext` (poppler-utils), no packages.
Downloads go to --cache and are reused from there, about 90 MB. Zenodo often
answers 429 (too many requests): the script waits and tries again. Every source
is pinned by SHA-256.

  emissions.csv   one row per country and year
  context.json    the global warming potentials and the uncertainty of each gas

The pack is under PRIMAP-hist's licence, CC BY-NC-SA 4.0. Keep it apart from
packs/emissions-history, which is under open terms.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RETRIEVED = "2027-01-01"
RECORD = "https://zenodo.org/api/records/22876287/files"
DATA = "Guetschow_et_al_2026-PRIMAP-hist_v2.8_final_22-Sep-2026.csv"
DESCRIPTION = "PRIMAP-hist_v2.8_data-description.pdf"
IPCC = "IPCC_AR6_WGI_Chapter07_SM.pdf"
MINX = "essd-13-5213-2021.pdf"
PAPER_PDF = "essd-8-571-2016.pdf"

SOURCES = {
    DATA: (f"{RECORD}/{DATA}/content", "e9e48cf9977ca034507e5fb163e47c7f8b4dc14980df43a6fe1c28ad16bded7f"),
    DESCRIPTION: (f"{RECORD}/{DESCRIPTION}/content", "2c3cba229f30068aee2e50f6af861a38dbb75406dcee805c62e9940b5a1da85c"),
    IPCC: (f"https://www.ipcc.ch/report/ar6/wg1/downloads/report/{IPCC}", "4290518ef9418a4157ddb9481e589131eeb110614c3aa7b62641d3241d39ce58"),
    MINX: (f"https://essd.copernicus.org/articles/13/5213/2021/{MINX}", "f7e6d5addfdc7a0e7424bf74396b7dbea07072842283ca62dc4e53e94a9286d3"),
    PAPER_PDF: (f"https://essd.copernicus.org/articles/8/571/2016/{PAPER_PDF}", "5ebec20dd4f96b169b526adf56eabffc22dc8fda425e1e156fc8ede15f433ebd"),
}

# What the choices below and the numbers in context.json rest on, as pdftotext gives it with spaces collapsed.
SENTENCES = {
    DESCRIPTION: [
        "numerical extrapolation of all time series to 2025 and three significant digits",
        "The TP scenario is no longer actively maintained",
        "Emissions from international aviation and shipping are not included in the dataset.",
        "does not include emissions from Land Use, Land-Use Change, and Forestry (LULUCF) in the main file",
        "uses a linear extrapolation based on the last 5 years",
    ],
    MINX: [
        "for CO2 FFI (±8 %) to intermediate values for CH4 and F-gases (±30 %) to higher values for N2 O (±60 %)",
        "national anthropogenic emissions of about ±32 % for the 24 member countries of OECD and up to ±57 % for other countries",
        "±42 % for 24 OECD90 countries and at ±93 % for other countries for a 95 % confidence interval",
        "the Creative Commons Attribution 4.0 License",
    ],
    PAPER_PDF: [
        "present an indicative uncertainty range for individual gases and sectors based on literature values",
        "using average global emissions gas shares of the period 1990–2014",
        "CC Attribution 3.0 License",
    ],
}

SCENARIO = "HISTCR"
CATEGORY = "M.0.EL"
METRIC = "AR6GWP100"
GWP = {"CH4": Decimal("27.9"), "N2O": Decimal(273)}
# The dataset's codes for the two aggregates the Kaya page also has, under that page's codes.
RENAMED = {"EARTH": "WLD", "EU27BX": "EU27"}
# Other groups of countries, and Antarctica, which has no CH4 or N2O in the dataset.
LEFT_OUT = {"ANNEXI", "NONANNEXI", "AOSIS", "BASIC", "LDC", "UMBRELLA", "ATA"}
YEARS = [str(y) for y in range(1750, 2026)]

CO2E = "CO2 * gigagram / yr"
# Column of the source, its unit there, and the column here. A gigagram is a kilotonne.
PUBLISHED = [
    ("CO2", CO2E, "co2_kt"),
    ("CH4", "CH4 * gigagram / yr", "ch4_kt"),
    ("N2O", "N2O * gigagram / yr", "n2o_kt"),
    (f"HFCS ({METRIC})", CO2E, "hfcs_kt_co2e"),
    (f"PFCS ({METRIC})", CO2E, "pfcs_kt_co2e"),
    ("SF6", "SF6 * gigagram / yr", "sf6_kt"),
    ("NF3", "NF3 * gigagram / yr", "nf3_kt"),
    (f"FGASES ({METRIC})", CO2E, "fgases_kt_co2e"),
    (f"KYOTOGHG ({METRIC})", CO2E, "total_kt_co2e"),
]
COMPUTED = {"CH4": "ch4_kt_co2e", "N2O": "n2o_kt_co2e"}


def need(condition: bool, message: str) -> None:
    if not condition:
        sys.exit(message)


def fetch(cache: Path, name: str) -> Path:
    url, pin = SOURCES[name]
    path = cache / name
    for wait in (30, 60, 120, 300, 0):
        if path.exists():
            break
        print(f"fetching {url}")
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "curl/8"}), timeout=300) as response:
                path.write_bytes(response.read())
        except urllib.error.HTTPError as err:
            if err.code != 429 or not wait:
                raise
            print(f"  429, waiting {wait} s")
            time.sleep(wait)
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


def methane_and_nitrous_oxide(cache: Path) -> dict[str, tuple[str, str]]:
    """GWP-20 and GWP-100 from Table 7.SM.7, by formula."""
    text = pdf_text(fetch(cache, IPCC), "-layout")
    out = {}
    for name, formula in (("Methane1", "CH4"), ("Nitrous oxide", "N2O")):
        cells = next(line for line in text.splitlines() if re.match(rf"\s*{name}\s+{formula}\s", line)).split(formula)[1].split()
        # lifetime, radiative efficiency, AGWP-20, GWP-20, AGWP-100, GWP-100
        out[formula] = (cells[3], cells[5])
    return out


def own_ranges(cache: Path) -> dict[str, list[float]]:
    """Table 10 of the dataset's paper, row 0EL (national total without land use): lowest and highest, plus or minus percent."""
    text = pdf_text(fetch(cache, PAPER_PDF), "-layout")
    row = next(line for line in text[text.index("Table 10. Uncertainties") :].splitlines() if re.match(r"\s*0EL\s", line))
    # A cell is "45 %e –55 %e" or "20 %b": the letters are notes on the origin of a number.
    cells = re.findall(r"([\d.]+) %[a-g](?: –([\d.]+) %[a-g])?", row)
    need(len(cells) == 5, f"Table 10 has another row 0EL: {row}")
    return {gas: [float(low), float(high or low)] for gas, (low, high) in zip(("co2", "ch4", "n2o", "fgases", "total"), cells)}


def plain(value: Decimal) -> str:
    return format(value.normalize(), "f") if value else "0"


def published(cell: str) -> Decimal:
    """A cell of the source, in its three significant digits: one has lost them in floating point (9.740000000000001e-21)."""
    need(cell != "", "an empty cell in the source")
    return Decimal(f"{Decimal(cell):.2e}")


def half_step(value: Decimal) -> Decimal:
    """Half a unit in the third significant digit: how far rounding can have moved a value."""
    return Decimal(5).scaleb(value.adjusted() - 3) if value else Decimal(0)


def emissions(path: Path) -> tuple[bytes, int]:
    units = {entity: unit for entity, unit, _ in PUBLISHED}
    rows: dict[str, dict[str, list[Decimal]]] = {}
    with path.open(encoding="utf-8", newline="") as file:
        reader = csv.reader(file)
        head = next(reader)
        need(head == ["source", "scenario (PRIMAP-hist)", "provenance", "area (ISO3)", "entity", "unit", "category (IPCC2006_PRIMAP)", *YEARS], "the source has other columns")
        for _, scenario, _, area, entity, unit, category, *cells in reader:
            if scenario != SCENARIO or category != CATEGORY or entity not in units or area in LEFT_OUT:
                continue
            need(unit == units[entity], f"{entity} is in {unit}")
            series = rows.setdefault(RENAMED.get(area, area), {})
            need(entity not in series, f"{area} has {entity} twice")
            series[entity] = [published(cell) for cell in cells]

    columns = ["code", "year", *(c for _, _, c in PUBLISHED[:-2]), *COMPUTED.values(), *(c for _, _, c in PUBLISHED[-2:])]
    lines = [",".join(columns)]
    for code, series in sorted(rows.items()):
        for entity in ("CO2", "CH4", "N2O", PUBLISHED[-1][0]):
            need(entity in series, f"{code} has no {entity}")
        for i, year in enumerate(YEARS):
            at = {column: series[entity][i] for entity, _, column in PUBLISHED if entity in series}
            at |= {column: series[gas][i] * GWP[gas] for gas, column in COMPUTED.items()}
            total = sum(at.get(c, Decimal(0)) for c in ("co2_kt", "ch4_kt_co2e", "n2o_kt_co2e", "fgases_kt_co2e"))
            slack = half_step(at["co2_kt"]) + GWP["CH4"] * half_step(at["ch4_kt"]) + GWP["N2O"] * half_step(at["n2o_kt"]) + half_step(at.get("fgases_kt_co2e", Decimal(0))) + half_step(at["total_kt_co2e"])
            need(abs(total - at["total_kt_co2e"]) <= slack, f"{code} {year}: the gases add up to {total}, the dataset's total is {at['total_kt_co2e']}")
            lines.append(",".join([code, year, *(plain(at[c]) if c in at else "" for c in columns[2:])]))
    return ("\n".join(lines) + "\n").encode(), len(rows)


def source(name: str, **extra) -> dict:
    url, pin = SOURCES[name]
    return {"url": url, "retrieved": RETRIEVED, "upstream_sha256": pin, **extra}


PRIMAP_LICENCE = {
    "spdx": "CC-BY-NC-SA-4.0",
    "url": "https://creativecommons.org/licenses/by-nc-sa/4.0/",
    "text_found": "PRIMAP-hist is published under a non-commercial license (CC BY-NC-SA)",
    "text_found_in": {"url": "https://doi.org/10.5281/zenodo.22876287", "retrieved": RETRIEVED, "where": "the record's description, section License, and its licence field"},
}
PRIMAP = "Gütschow, J.; Pflüger, M. (2026): The PRIMAP-hist national historical emissions time series v2.8 (1750-2025). Zenodo. https://doi.org/10.5281/zenodo.22876287"
PAPER = "Gütschow, J., et al. (2016): The PRIMAP-hist national historical emissions time series. Earth Syst. Sci. Data, 8, 571-603, https://doi.org/10.5194/essd-8-571-2016"
AR6 = "Smith, C., et al. (2021): The Earth's Energy Budget, Climate Feedbacks, and Climate Sensitivity Supplementary Material. In: Climate Change 2021: The Physical Science Basis. Contribution of Working Group I to the Sixth Assessment Report of the Intergovernmental Panel on Climate Change"
MINX_CITED = "Minx, J. C., et al. (2021): A comprehensive and synthetic dataset for global, regional, and national greenhouse gas emissions by sector 1970-2018 with an extension to 2019. Earth Syst. Sci. Data, 13, 5213-5252, https://doi.org/10.5194/essd-13-5213-2021"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "packs" / "emissions-by-gas")
    parser.add_argument("--check", action="store_true", help="compare a rebuild with the files in --out and write nothing")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    check_sentences(args.cache)
    gwp = methane_and_nitrous_oxide(args.cache)
    need({gas: Decimal(hundred) for gas, (_, hundred) in gwp.items()} == GWP, f"Table 7.SM.7 gives {gwp}")
    table, areas = emissions(fetch(args.cache, DATA))

    context = {
        "metric": {
            "id": METRIC,
            "label": "GWP100, IPCC AR6",
            "source": "ipcc-ar6-wg1-7sm",
            "gwp100": {gas: float(hundred) for gas, (_, hundred) in gwp.items()},
            "gwp20": {gas: float(twenty) for gas, (twenty, _) in gwp.items()},
        },
        "uncertainty": {
            "unit": "plus or minus percent",
            "dataset": {
                "source": "guetschow-2016",
                "note": "Lowest and highest, for world totals without land use. The dataset's authors call them indicative: put together from published values, with average shares of the gases in 1990-2014, for the first version of the dataset.",
                **own_ranges(args.cache),
            },
            "world": {"source": "minx-2021", "note": "Of other inventories. 90 % confidence interval", "co2": 8, "ch4": 30, "n2o": 60, "fgases": 30},
            "national": {
                "source": "minx-2021",
                "note": "For the EDGAR inventory, which fills gaps in PRIMAP-hist. 24 OECD countries, and up to this for the others. 95 % confidence interval for N2O; the paper does not name the interval for CH4.",
                "ch4": {"oecd": 32, "other": 57},
                "n2o": {"oecd": 42, "other": 93},
            },
        },
    }
    files = {
        "emissions.csv": (
            table,
            {
                "title": "Emissions of the Kyoto gases by country, 1750-2025",
                "description": "One row per country and year, 1750-2025. Codes are ISO 3166-1 alpha-3; WLD is the dataset's EARTH and EU27 its EU27BX. All columns are kilotonnes a year. co2_kt, ch4_kt, n2o_kt, sf6_kt and nf3_kt are the mass of each gas. Columns ending in _co2e are CO2 equivalents by GWP100 of the IPCC's AR6. HFCs and PFCs are baskets of gases, which the dataset gives only as CO2 equivalents. ch4_kt_co2e and n2o_kt_co2e are computed here (mass x 27.9 and x 273), not rounded; every other value is as published, in three significant digits. fgases_kt_co2e is the dataset's own sum of HFCs, PFCs, SF6 and NF3, and total_kt_co2e its own total. co2_kt, ch4_kt_co2e, n2o_kt_co2e and fgases_kt_co2e add up to it within that rounding. Empty: the dataset has no series.",
                "areas": areas,
                "choices": {
                    "file": "The main file: gaps filled and series extended to 2025 by the authors, three significant digits. They advise against reading more into the version with eleven.",
                    "source_priority": f"{SCENARIO}: what countries report first, third-party data in the gaps. The other priority ({SCENARIO[:-2]}TP) is no longer maintained by the authors, who ask not to use it without checks.",
                    "category": f"{CATEGORY}, national total excluding land use",
                    "land_use": "Left out. The authors give it only in another file, not harmonised, to be used with extra care.",
                    "metric": f"{METRIC}: global warming potential over 100 years, IPCC AR6. The dataset also has SAR, AR4 and AR5.",
                    "years": "All of them: the whole range is 3 MB. The page starts its chart in 1980, like the rest of /kaya.",
                    "areas_left_out": "Annex I, non-Annex I, AOSIS, BASIC, LDC and Umbrella Group, which are groups; and Antarctica, which has no CH4 or N2O.",
                },
                "source": source(DATA, doi="10.5281/zenodo.22876287", version="v2.8, published 2026-09-29", description_sha256=SOURCES[DESCRIPTION][1]),
                "licence": PRIMAP_LICENCE,
                "attribution": f"{PRIMAP}; {PAPER}",
                "modified": True,
            },
        ),
        "context.json": (
            (json.dumps(context, indent=1, ensure_ascii=False) + "\n").encode(),
            {
                "title": "Global warming potentials of CH4 and N2O, and the uncertainty of emissions by gas",
                "description": "Numbers the page quotes beside the emissions. Each part names the `sources` entry it comes from.",
                "sources": {
                    "ipcc-ar6-wg1-7sm": source(
                        IPCC,
                        where="Table 7.SM.7, methane and nitrous oxide, GWP-20 and GWP-100",
                        licence={
                            "spdx": "LicenseRef-IPCC",
                            "text_found": "© 2021 Intergovernmental Panel on Climate Change. Electronic copies of this report are available from the IPCC website www.ipcc.ch",
                            "text_found_in": {
                                "url": "https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_FrontMatter.pdf",
                                "retrieved": RETRIEVED,
                                "upstream_sha256": "e564ba9b82f9661a955e30108be2b66f19e2b2d2bcafe541147f3aa3016809e6",
                                "where": "Front Matter of the full report, imprint page",
                            },
                            "note": "As recorded in packs/ar6-budgets. The supplementary PDF states no licence. Four numbers are cited, as facts: no text, table layout or figure is copied.",
                        },
                        attribution=AR6,
                    ),
                    "minx-2021": source(MINX, doi="10.5194/essd-13-5213-2021", where="sections 3.1 to 3.5", licence={"spdx": "CC-BY-4.0", "url": "https://creativecommons.org/licenses/by/4.0/"}, attribution=MINX_CITED),
                    "guetschow-2016": source(PAPER_PDF, doi="10.5194/essd-8-571-2016", where="section 7 and Table 10, row 0EL", licence={"spdx": "CC-BY-3.0", "url": "https://creativecommons.org/licenses/by/3.0/"}, attribution=PAPER),
                },
                "licence": {"spdx": "LicenseRef-IPCC AND CC-BY-4.0 AND CC-BY-3.0", "note": "By source; see `sources`."},
                "attribution": f"{AR6}; {MINX_CITED}; {PAPER}",
                "modified": True,
            },
        ),
    }
    entries = [{"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), **about} for name, (data, about) in files.items()]
    manifest = {
        "pack": "emissions-by-gas",
        "format": 1,
        "description": "National emissions of CO2, CH4, N2O and the fluorinated gases, 1750-2025, without land use: the gas section of the Kaya page. Non-commercial and share-alike; never merge it into packs/emissions-history.",
        "built_by": "pipeline/build_gases_pack.py",
        "files": entries,
    }
    built = {name: data for name, (data, _) in files.items()}
    built["manifest.json"] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()
    if args.check:
        differ = [name for name, data in built.items() if not (args.out / name).is_file() or (args.out / name).read_bytes() != data]
        need(not differ, f"{args.out} differs from a rebuild in {', '.join(differ)}")
        print(f"{args.out} equals a rebuild, byte for byte")
        return
    args.out.mkdir(parents=True, exist_ok=True)
    for name, data in built.items():
        (args.out / name).write_bytes(data)
    print(f"wrote {args.out}: {areas} areas, {sum(map(len, built.values()))} bytes")


if __name__ == "__main__":
    main()
