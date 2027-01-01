#!/usr/bin/env python3
"""Build packs/ar6-budgets/ and packs/emissions-history/.

    python3 -I pipeline/build_budget_packs.py --cache DIR

Needs Python 3.10 or newer, nothing from PyPI, and `pdftotext` (poppler-utils).
Downloads go to --cache and are reused from there. About 40 MB.

ar6-budgets: remaining carbon budgets and the TCRE, transcribed by hand below
from the reports that assess them. The script fetches each report and refuses
to write the pack if a transcribed row is not in it.

emissions-history: trimmed tables, and one assessed value.
  global.csv     world CO2 from fossil fuels and land use, 1850-2025, with the
                 projection for 2026 marked as one
  warming.csv    human-induced warming, 1850-2025, by three attribution methods
                 and their mean
  warming-headline.json  the single value the same authors give for 2025, with
                 its range and definition
  countries.csv  the Kaya inputs, 1980-2025, by ISO 3166-1 alpha-3 code
  coal.csv       CO2 per unit of heat for each type of coal and for coke, the
                 yardstick for CO2 per energy that the energy data do not explain

Energy comes straight from the U.S. EIA, not from the Our World in Data table
that has the other columns: that column is largely the Energy Institute's, whose
terms could not be read (HTTP 403) and so cannot be recorded as redistributable.

Every source is pinned by SHA-256. EIA and Our World in Data replace theirs when
they update, so a later rebuild stops with a message; check the new data, then
update the pin.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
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
    "spm.pdf": ("https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_SPM.pdf", "37c9fa760757524c8d69630a89cecab9ebcacb66786970a3439da0619875e446"),
    # The report's imprint page. The SPM's own PDF has no copyright notice.
    "frontmatter.pdf": ("https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_FrontMatter.pdf", "e564ba9b82f9661a955e30108be2b66f19e2b2d2bcafe541147f3aa3016809e6"),
    "igcc-table8.xlsx": ("https://essd.copernicus.org/articles/18/3889/2026/essd-18-3889-2026-t08.xlsx", "4046cb9953b6e76be6147178438f361b84d59901860a8573ed6687c89a2fd5f9"),
    "igcc-table6.xlsx": ("https://essd.copernicus.org/articles/18/3889/2026/essd-18-3889-2026-t06.xlsx", "7cdf3f33428c40e654003e5cf6e38bf88d120d986a6bdd1ed3c84e111e8623d4"),
    "gcb2026.pdf": ("https://essd.copernicus.org/preprints/essd-2026-895/essd-2026-895.pdf", "7c031e2616d5e9e0884c1364320cbaa7cb480a2bf15a07e0124b4f7dd9b9f76e"),
    "igcc-data.zip": ("https://zenodo.org/api/records/20499280/files/ClimateIndicator/data-v2026.06.02.zip/content", "395f155c5bbb8bbdd0fc0efca0780ffde9a4616b5e75457a2a9e28faae46eb71"),
    "owid-co2-data.csv": ("https://raw.githubusercontent.com/owid/co2-data/master/owid-co2-data.csv", "300fb68fe6b0d514ed7f5cf773df77d7e24a495438d84b76e2f39eba1584a0f7"),
    "eia-intl.zip": ("https://www.eia.gov/opendata/bulk/INTL.zip", "cad34382f994e332b1d9ee49c0a64c014ddf794ed43b9ff78260e7267095595a"),
    "eia-coefficients.html": ("https://www.eia.gov/environment/emissions/co2_vol_mass.php", "088e4ab740a45c83b533b64ee60bbd6fb5dce4a238fa25a92343019e6ba263a2"),
    # Names the sources of the population column and their licences.
    "owid-population.json": ("https://api.ourworldindata.org/v1/indicators/953899.metadata.json", "5bb96b71605f63f3225f69e34f504a0e7705f2e84c24f06d9a02db7d91484cac"),
}

IPCC_CITATION = (
    "IPCC, 2021: Summary for Policymakers. In: Climate Change 2021: The Physical Science Basis. Contribution of Working "
    "Group I to the Sixth Assessment Report of the Intergovernmental Panel on Climate Change [Masson-Delmotte, V., et al. "
    "(eds.)]. Cambridge University Press, pp. 3-32, https://doi.org/10.1017/9781009157896.001"
)
IGCC_CITATION = "Forster, P. M., et al. (2026): Indicators of Global Climate Change 2025. Earth Syst. Sci. Data, 18, 3889, https://essd.copernicus.org/articles/18/3889/2026/"
UN_CITATION = "United Nations, Department of Economic and Social Affairs, Population Division (2024). World Population Prospects 2024, Online Edition."
IPCC_NOTICE = "© 2021 Intergovernmental Panel on Climate Change. Electronic copies of this report are available from the IPCC website www.ipcc.ch"
GCB_CITATION = "Friedlingstein, P., et al. (2026): Global Carbon Budget 2026. Earth Syst. Sci. Data Discuss. [preprint], https://doi.org/10.5194/essd-2026-895"

# ---- transcriptions -------------------------------------------------------

LIKELIHOODS = [17, 33, 50, 67, 83]
BUDGETS = {
    "units": {"budget": "GtCO2", "limit": "degC above 1850-1900", "tcre": "degC per 1000 GtCO2"},
    "likelihoods": LIKELIHOODS,
    "assessments": [
        {
            "id": "ar6",
            "label": "IPCC AR6",
            "from": 2020,
            "table": "AR6 WGI Table SPM.2",
            "budgets": {"1.5": [900, 650, 500, 400, 300], "1.7": [1450, 1050, 850, 700, 550], "2.0": [2300, 1700, 1350, 1150, 900]},
            "source": "ipcc-ar6-wg1-spm",
        },
        {
            "id": "igcc2025",
            "label": "Indicators of Global Climate Change 2025",
            "from": 2026,
            "table": "Forster et al. (2026) Table 8",
            "budgets": {"1.5": [340, 210, 130, 80, 30], "1.7": [930, 650, 500, 390, 300], "2.0": [1800, 1310, 1050, 860, 690]},
            "source": "igcc-2025",
        },
    ],
    # 50 % only: the GCB report's own carry-forward of both assessments, and their mean.
    "global_carbon_budget_2026": {
        "from": 2027,
        "likelihood": 50,
        "ar6_carried_forward": {"1.5": 210, "1.7": 560, "2.0": 1060},
        "igcc_carried_forward": {"1.5": 85, "1.7": 455, "2.0": 1005},
        "average": {"1.5": 150, "1.7": 510, "2.0": 1035},
        "source": "gcb-2026",
    },
    # Table SPM.2 notes b and c, in GtCO2, plus or minus.
    "ar6_uncertainties": {
        "non_co2_mitigation": 220,
        "non_co2_forcing_and_response": 220,
        "historical_warming": 550,
        "recent_emissions": 20,
        "zero_emissions_commitment": 420,
    },
    # SPM D.1.1: best estimate and likely range.
    "tcre": {"best": 0.45, "likely": [0.27, 0.63], "source": "ipcc-ar6-wg1-spm"},
    "historical_co2_1850_2019": {"best": 2390, "likely_plus_minus": 240, "source": "ipcc-ar6-wg1-spm"},
}
# Global Carbon Budget 2026, executive summary, GtCO2. Fossil is net of uptake by cement.
PROJECTION = {"year": 2026, "fossil": 38.2, "land_use": 5.1, "total": 43.3}

EU27 = "AUT BEL BGR HRV CYP CZE DNK EST FIN FRA DEU GRC HUN IRL ITA LVA LTU LUX MLT NLD POL PRT ROU SVK SVN ESP SWE".split()


def fetch(cache: Path, name: str) -> Path:
    url, pin = SOURCES[name]
    path = cache / name
    if not path.exists():
        print(f"fetching {url}")
        request = urllib.request.Request(url, headers={"User-Agent": "curl/8"})
        with urllib.request.urlopen(request, timeout=300) as response:
            path.write_bytes(response.read())
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != pin:
        sys.exit(f"{name}: the source has changed (sha256 {digest}, pinned {pin})")
    return path


def need(condition: bool, message: str) -> None:
    if not condition:
        sys.exit(message)


def pdf_text(path: Path, line_numbers: bool = False) -> str:
    text = subprocess.run(["pdftotext", "-layout", str(path), "-"], check=True, capture_output=True, text=True).stdout
    if line_numbers:
        text = re.sub(r"^\s*\d{1,4}\s", "", text, flags=re.M)
    return re.sub(r"\s+", " ", text)


def xlsx_rows(path: Path) -> list[list[str]]:
    with zipfile.ZipFile(path) as book:
        strip = lambda s: re.sub("<[^>]+>", "", s)
        strings = [strip(s) for s in re.findall(r"<si>(.*?)</si>", book.read("xl/sharedStrings.xml").decode(), re.S)]
        sheet = book.read(next(n for n in book.namelist() if "worksheets/sheet" in n)).decode()
    cells = re.compile(r"<c([^>]*)>.*?<v>(.*?)</v>", re.S)
    return [[strings[int(v)] if 't="s"' in a else v for a, v in cells.findall(row)] for row in re.findall(r"<row.*?</row>", sheet, re.S)]


def check_transcriptions(cache: Path) -> None:
    spm = pdf_text(fetch(cache, "spm.pdf"))
    ar6, igcc = (a["budgets"] for a in BUDGETS["assessments"])
    # Row: limit, warming still to come since 2010-2019, five budgets. The text of the last column may cut in.
    for limit, more in (("1.5", "0.43"), ("1.7", "0.63"), ("2.0", "0.93")):
        need(f"{limit} {more} {' '.join(map(str, ar6[limit]))}" in spm, f"AR6 Table SPM.2: the {limit} row does not match")
    for phrase in (
        "17% 33% 50% 67% 83%",
        "2390 (± 240; likely range)",
        "increase or decrease the values on",
        "historical warming (±550 GtCO2)",
        "non-CO2 forcing and response (±220 GtCO2)",
        "(±20 GtCO2) and the climate response after net zero CO2 emissions are reached (±420 GtCO2)",
    ):
        need(phrase in spm, f"AR6 SPM: not found: {phrase}")
    need(bool(re.search(r"0\.27°C.{0,40}0\.63°C.{0,120}0\.45°C", spm)), "AR6 SPM D.1.1: TCRE does not match")

    need("Intergovernmental Panel on Climate Change. Electronic copies" not in spm, "AR6 SPM: it now has a copyright notice of its own; cite that one")
    need(IPCC_NOTICE in pdf_text(fetch(cache, "frontmatter.pdf")), "AR6 front matter: the copyright notice is not the one quoted")

    table = xlsx_rows(fetch(cache, "igcc-table8.xlsx"))
    head = next(r for r in table if r and r[0].startswith("Avoidance probability"))
    columns = [next(i for i, c in enumerate(head) if re.fullmatch(rf"{p}\W*%", c)) for p in LIKELIHOODS]
    for limit, values in igcc.items():
        row = next(r for r in table if r and re.fullmatch(r"[\d.]+", r[0]) and float(r[0]) == float(limit) and len(r) > 2)
        need([int(row[c]) for c in columns] == values, f"IGCC Table 8: the {limit} row does not match")

    gcb = pdf_text(fetch(cache, "gcb2026.pdf"), line_numbers=True)
    for phrase in ("(210, 560, 1060 GtCO2)", "(85, 455, 1005 GtCO2)", "(150, 510, 1035 GtCO2)", "38.2 GtCO2 yr-1"):
        need(phrase in gcb, f"Global Carbon Budget 2026: not found: {phrase}")
    need(bool(re.search(r"5\.1 GtCO2", gcb)) and bool(re.search(r"43\.3", gcb)), "Global Carbon Budget 2026: the 2026 projection does not match")


def check_population_licence(cache: Path) -> None:
    """The population column is the UN's from 1950 on, under the licence the manifest records."""
    about = json.loads(fetch(cache, "owid-population.json").read_text(encoding="utf-8"))
    for phrase in ("1950–2023: population records from the United Nations World Population Prospects (2024 revision)", "2024-2100: Projections based on medium variant"):
        need(phrase in about["descriptionProcessing"], f"population: not found: {phrase}")
    un = [o for o in about["origins"] if o["producer"] == "United Nations"]
    need(bool(un) and all(o["license"]["name"] == "CC BY 3.0 IGO" and o["citationFull"] == UN_CITATION for o in un), "population: the UN licence or citation has changed")


# ---- emissions history ----------------------------------------------------


def number(value: str, digits: int = 6) -> str:
    """Six significant digits, without an exponent or trailing zeros; empty stays empty."""
    if value in ("", "--", None):
        return ""
    text = f"{float(f'{float(value):.{digits}g}'):.6f}".rstrip("0").rstrip(".")
    return text


def table(header: list[str], rows: list[list]) -> bytes:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(rows)
    return out.getvalue().encode()


def eia_energy(cache: Path) -> dict[str, dict[int, float]]:
    """Total energy consumption in TJ by ISO3 code; WORL is the world."""
    energy: dict[str, dict[int, float]] = {}
    with zipfile.ZipFile(fetch(cache, "eia-intl.zip")) as archive, archive.open("INTL.txt") as lines:
        for line in lines:
            match = re.match(rb'\{"series_id":"INTL\.44-2-([A-Z]{3,4})-TJ\.A"', line)
            if match:
                data = json.loads(line)["data"]
                # "--" is not available; a zero is a country that did not exist yet.
                energy[match[1].decode()] = {int(y): float(v) for y, v in data if not isinstance(v, str) and v > 0}
    return energy


def coal_factors(cache: Path) -> list[list]:
    """EIA's CO2 coefficients for coal and coke: kg per million Btu as published, and g per MJ (1 Btu = 1055.05585262 J)."""
    page = fetch(cache, "eia-coefficients.html").read_text(encoding="utf-8", errors="replace")
    need(bool(re.search(r"Kilograms\s+CO.{0,200}Per Million Btu", re.sub(r"<[^>]+>|\s+", " ", page))), "EIA coefficients: unexpected columns")
    rows = []
    for coal in ("Anthracite", "Bituminous", "Subbituminous", "Lignite", "Coke"):
        cells = re.search(rf"<td>{coal}</td>(.*?)</tr>", page, re.S)
        need(cells is not None, f"EIA coefficients: no row for {coal}")
        pounds, kilograms = map(float, re.findall(r"<td>([\d.]+)</td>", cells[1])[-2:])
        need(abs(pounds * 0.45359237 - kilograms) < 0.01, f"EIA coefficients: the {coal} row does not agree with itself")
        rows.append([coal.lower(), f"{kilograms:.2f}", f"{kilograms * 1000 / 1055.05585262:.1f}"])
    # The page calls coke the highest of the whole table, not only of the rows kept here. Last column: kg per million Btu.
    numbers = [re.findall(r"<td>([\d.,]+)[^<]*</td>", row) for row in re.findall(r"<tr.*?</tr>", page, re.S)]
    highest = max(float(cells[-1]) for cells in numbers if len(cells) >= 2)
    need(rows[-1][0] == "coke" and float(rows[-1][1]) == highest, "EIA coefficients: coke is not the highest of the table")
    return rows


def warming_headline(cache: Path) -> dict:
    """The assessed single-year value, from the data release, compared with Table 6 of the paper."""
    with zipfile.ZipFile(fetch(cache, "igcc-data.zip")) as archive:
        name = next(n for n in archive.namelist() if n.endswith("/Assessment-Update-2025_GMST_headlines.csv"))
        rows = list(csv.DictReader(io.StringIO(archive.read(name).decode("utf-8-sig"))))
    found = [r for r in rows if (r["timebound_lower"], r["timebound_upper"], r["notes"]) == ("2025", "2026", "SR15 definition")]
    need(len(found) == 1, "warming headline: no single row for 2025 by the SR1.5 definition")
    best, low, high = (found[0][f"anthropogenic_{p}"] for p in ("p50", "p05", "p95"))

    table6 = xlsx_rows(fetch(cache, "igcc-table6.xlsx"))
    period, row = (next(r for r in table6 if r and r[0] == head) for head in ("Period →", "Anthropogenic"))
    need(period[-1] == "(iii) 2025" and row[-1] == f"{best} [{low} to {high}]", "IGCC Table 6: the value for 2025 does not match")
    return {
        "year": 2025,
        "best": float(best),
        "likely": [float(low), float(high)],
        "unit": "degC above 1850-1900",
        # The words the observations pack uses for the same row.
        "definition": "single year, SR1.5 definition: the trend's present value",
        "table": "Forster et al. (2026) Table 6",
    }


def emissions_history(cache: Path) -> dict[str, bytes]:
    with fetch(cache, "owid-co2-data.csv").open(newline="") as f:
        owid = list(csv.DictReader(f))
    energy = eia_energy(cache)

    world = {int(r["year"]): r for r in owid if r["country"] == "World" and int(r["year"]) >= 1850}
    global_rows = [
        [y, f"{float(r['co2']) / 1000:.3f}", f"{float(r['land_use_change_co2']) / 1000:.3f}", "estimate"] for y, r in sorted(world.items())
    ]
    need(global_rows[0][0] == 1850 and global_rows[-1][0] == PROJECTION["year"] - 1 and len(global_rows) == 176, "world series: unexpected years")
    global_rows.append([PROJECTION["year"], PROJECTION["fossil"], PROJECTION["land_use"], "projection"])

    with zipfile.ZipFile(fetch(cache, "igcc-data.zip")) as archive:
        methods = []
        for method in ("Gillett", "Ribes", "Walsh"):
            name = next(n for n in archive.namelist() if n.endswith(f"/{method}_GMST_timeseries.csv"))
            rows = csv.DictReader(io.StringIO(archive.read(name).decode("utf-8-sig")))
            methods.append({int(r["timebound_lower"]): float(r["anthropogenic_p50"]) for r in rows})
    years = sorted(set.intersection(*(set(m) for m in methods)))
    need(years == list(range(1850, 2026)), "warming series: unexpected years")
    warming_rows = [[y, *(f"{m[y]:.3f}" for m in methods), f"{sum(m[y] for m in methods) / 3:.3f}"] for y in years]

    kaya = ("population", "gdp", "co2")
    by_code: dict[str, dict[int, dict]] = {}
    names = {}
    for r in owid:
        code = "WLD" if r["country"] == "World" else r["iso_code"]
        if not code or int(r["year"]) < 1980:
            continue
        eia = energy.get("WORL" if code == "WLD" else code, {})
        row = {k: float(r[k]) if r[k] else None for k in (*kaya, "consumption_co2")}
        row["energy"] = eia.get(int(r["year"]))
        by_code.setdefault(code, {})[int(r["year"])] = row
        names[code] = r["country"]

    # The EU is the sum of its 27 members, in the years all of them have every factor.
    names["EU27"] = "European Union (27)"
    by_code["EU27"] = {}
    for y in range(1980, 2026):
        members = [by_code[c].get(y, {}) for c in EU27]
        total = {k: sum(m[k] for m in members) if all(m.get(k) is not None for m in members) else None for k in (*kaya, "energy", "consumption_co2")}
        by_code["EU27"][y] = total
        owid_eu = next(r for r in owid if r["country"] == "European Union (27)" and int(r["year"]) == y)
        if total["co2"] is not None:
            need(abs(total["co2"] - float(owid_eu["co2"])) < 0.1, f"EU27 {y}: the members' CO2 does not add up to the source's own total")

    full = lambda r: all(r[k] for k in (*kaya, "energy"))
    # A country needs ten years with all four quantities to be worth a chart.
    codes = sorted((c for c, rows in by_code.items() if sum(map(full, rows.values())) >= 10), key=lambda c: (c != "WLD", c != "EU27", names[c]))
    country_rows = []
    for c in codes:
        for y, r in sorted(by_code[c].items()):
            if not r["co2"] or r["population"] is None:
                continue
            # Before the last complete year keep only complete years; after it, the emissions alone are still useful.
            last = max(year for year, row in by_code[c].items() if full(row))
            # The world keeps every year: its GDP is given for only some before 2015.
            if not full(r) and y < last and c != "WLD":
                continue
            country_rows.append([c, y, int(r["population"]), number(r["gdp"] / 1e6 if r["gdp"] else ""), number(r["energy"] or ""), number(r["co2"]), number(r["consumption_co2"] or "")])
    return {
        "global.csv": table(["year", "fossil_gtco2", "land_use_gtco2", "status"], global_rows),
        "warming.csv": table(["year", "gillett_degc", "ribes_degc", "walsh_degc", "mean_degc"], warming_rows),
        "warming-headline.json": (json.dumps(warming_headline(cache), indent=2) + "\n").encode(),
        "countries.csv": table(["code", "year", "population", "gdp_million", "energy_tj", "co2_mt", "consumption_co2_mt"], country_rows),
        "names.csv": table(["code", "name"], [[c, names[c]] for c in codes]),
        "coal.csv": table(["coal", "kg_co2_per_mmbtu", "g_co2_per_mj"], coal_factors(cache)),
    }


# ---- manifests ------------------------------------------------------------


def source(name: str, **extra) -> dict:
    return {"url": SOURCES[name][0], "retrieved": RETRIEVED, "upstream_sha256": SOURCES[name][1], **extra}


def write_pack(out: Path, manifest: dict, files: dict[str, tuple[bytes, dict]]) -> None:
    out.mkdir(parents=True, exist_ok=True)
    entries = []
    for path, (data, about) in files.items():
        (out / path).write_bytes(data)
        entries.append({"path": path, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), **about})
    manifest = {**manifest, "built_by": "pipeline/build_budget_packs.py", "files": entries}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{out}: " + ", ".join(f"{e['path']} {e['bytes']} bytes" for e in entries))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", type=Path, required=True, help="directory for the downloads")
    parser.add_argument("--out", type=Path, default=ROOT / "packs", help="default: packs/ in this repository")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    check_transcriptions(args.cache)
    budgets = (json.dumps(BUDGETS, indent=2) + "\n").encode()
    write_pack(
        args.out / "ar6-budgets",
        {"pack": "ar6-budgets", "format": 1, "description": "Remaining carbon budgets assessed by IPCC AR6 and two 2026 updates, and the AR6 TCRE. Transcribed, and checked against the reports when built."},
        {
            "budgets.json": (
                budgets,
                {
                    "title": "Remaining carbon budgets for 1.5, 1.7 and 2.0 degC, and the TCRE",
                    "description": "Each assessment names the `sources` entry it was transcribed from.",
                    "source": {"url": SOURCES["spm.pdf"][0], "doi": "10.1017/9781009157896.001"},
                    "sources": {
                        "ipcc-ar6-wg1-spm": {
                            **source("spm.pdf", doi="10.1017/9781009157896.001", version="May 2022 PDF"),
                            "where": "Table SPM.2 with its notes, and paragraph D.1.1",
                            "licence": {
                                "spdx": "LicenseRef-IPCC",
                                "text_found": IPCC_NOTICE,
                                "text_found_in": {**source("frontmatter.pdf"), "where": "Front Matter of the full report, imprint page"},
                                "note": "The PDF the numbers come from has no copyright notice; the one quoted is the full report's. No open licence is stated in either. The IPCC's copyright page could not be read when this was built (it asks for a browser check). The pack holds only numbers, as facts, with their citation: no text, table layout or figure is copied.",
                            },
                            "attribution": IPCC_CITATION,
                        },
                        "igcc-2025": {**source("igcc-table8.xlsx"), "where": "Table 8", "licence": CC_BY, "attribution": IGCC_CITATION},
                        "gcb-2026": {**source("gcb2026.pdf", doi="10.5194/essd-2026-895", version="preprint, 10 November 2026"), "where": "Executive summary, and the section on the remaining carbon budget (lines 2098-2120)", "licence": CC_BY, "attribution": GCB_CITATION},
                    },
                    "licence": {"spdx": "LicenseRef-IPCC AND CC-BY-4.0", "note": "By source; see `sources`."},
                    "attribution": " ; ".join((IPCC_CITATION, IGCC_CITATION, GCB_CITATION)),
                    "modified": True,
                },
            )
        },
    )

    check_population_licence(args.cache)
    data = emissions_history(args.cache)
    owid = source("owid-co2-data.csv", version="last updated 10 November 2026 (the repository is archived)")
    owid_licence = {
        **CC_BY,
        "text_found": "All visualizations, data, and code produced by Our World in Data are completely open access under the Creative Commons BY license. [...] The data produced by third parties and made available by Our World in Data is subject to the license terms from the original third-party authors.",
    }
    gcb_terms = "Global Carbon Budget 2026: the paper is CC BY 4.0; the data page says the data 'are freely available' and asks for the citation"
    owid_attribution = f"{GCB_CITATION} – with major processing by Our World in Data, https://github.com/owid/co2-data"
    eia = source("eia-intl.zip", version="INTL.44-2-*-TJ.A, total energy consumption, last updated 2026-03-11")
    eia_licence = {
        "spdx": "LicenseRef-US-public-domain",
        "url": "https://www.eia.gov/about/copyrights_reuse.php",
        "text_found": "U.S. government publications are in the public domain and are not subject to copyright protection. You may use and/or distribute any of our data, files, databases, reports, graphs, charts, and other information products that are on our website",
    }
    write_pack(
        args.out / "emissions-history",
        {"pack": "emissions-history", "format": 1, "description": "World CO2 emissions and human-induced warming since 1850, and the inputs of the Kaya identity by country since 1980."},
        {
            "global.csv": (
                data["global.csv"],
                {
                    "title": "World CO2 emissions, 1850-2026",
                    "description": "GtCO2 a year. Fossil fuels and industry (OWID column co2) and land-use change (land_use_change_co2), divided by 1000. 2026 is the Global Carbon Budget's projection, which also takes off the CO2 absorbed by cement (about 0.7 GtCO2 a year); the earlier years do not.",
                    "source": owid,
                    "sources": {"projection": {**source("gcb2026.pdf", doi="10.5194/essd-2026-895"), "licence": CC_BY}},
                    "licence": {**owid_licence, "third_parties": {"co2, land_use_change_co2": gcb_terms}},
                    "attribution": owid_attribution,
                    "modified": True,
                },
            ),
            "warming.csv": (
                data["warming.csv"],
                {
                    "title": "Human-induced warming, 1850-2025, by three attribution methods and their mean",
                    "description": "degC above 1850-1900, global mean surface temperature, annual. The median of each of the three attribution methods for each calendar year, and their mean, which is computed here. Not the authors' headline for 2025, which has another definition: see warming-headline.json.",
                    "source": source("igcc-data.zip", doi="10.5281/zenodo.20499280", version="v2026.06.02"),
                    "licence": CC_BY,
                    "attribution": "Smith, C., et al. (2026): Indicators of Global Climate Change 2025 [data set]. Zenodo. https://doi.org/10.5281/zenodo.20499280",
                    "modified": True,
                },
            ),
            "warming-headline.json": (
                data["warming-headline.json"],
                {
                    "title": "Human-induced warming in 2025, as assessed",
                    "description": "degC above 1850-1900, global mean surface temperature: the best estimate and likely range of the Indicators of Global Climate Change 2025, for a single year by the definition of the IPCC's SR1.5 (a 30-year mean centred on the year, or the trend's present value).",
                    "source": {
                        **source("igcc-data.zip", doi="10.5281/zenodo.20499280", version="v2026.06.02"),
                        "where": "data/anthropogenic_warming/Assessment-Update-2025_GMST_headlines.csv, the row for 2025 with the note 'SR15 definition': anthropogenic_p50, and anthropogenic_p05 to anthropogenic_p95, which the paper calls the likely range",
                    },
                    "sources": {"paper": {**source("igcc-table6.xlsx", doi="10.5194/essd-18-3889-2026"), "where": "Table 6, anthropogenic, column (b)(iii); also section 8.1, page 3906. Compared when built.", "licence": CC_BY, "attribution": IGCC_CITATION}},
                    "licence": CC_BY,
                    "attribution": f"Smith, C., et al. (2026): Indicators of Global Climate Change 2025 [data set]. Zenodo. https://doi.org/10.5281/zenodo.20499280 ; {IGCC_CITATION}",
                    "modified": True,
                },
            ),
            "countries.csv": (
                data["countries.csv"],
                {
                    "title": "Population, GDP, energy and CO2 by country, 1980-2025",
                    "description": "Keyed by ISO 3166-1 alpha-3; WLD is the world and EU27 the sum of the 27 members. population: people; 2024 and 2025 are UN projections (medium variant). gdp_million: million international-$ at 2011 prices (OWID column gdp; ends in 2022). energy_tj: total energy consumption in terajoules (EIA). co2_mt: territorial fossil and industrial CO2 in Mt, without land use (OWID column co2); only WLD includes international aviation and shipping. consumption_co2_mt: the same adjusted for trade. Six significant digits. Empty is not available.",
                    "source": owid,
                    "sources": {
                        "population": {
                            "title": "World Population Prospects 2024, by way of Our World in Data (OWID column population)",
                            "url": "https://population.un.org/wpp/downloads/",
                            "licence": {
                                "spdx": "CC-BY-3.0-IGO",
                                "url": "https://creativecommons.org/licenses/by/3.0/igo/",
                                "text_found": "CC BY 3.0 IGO",
                                "text_found_in": {**source("owid-population.json"), "where": "origins[].license, for every origin whose producer is United Nations"},
                                "note": "The same file says the column is the UN's from 1950 on; this pack starts in 1980. The licence was read there and not on the UN's own page, which shows no text without a browser.",
                            },
                            "attribution": UN_CITATION,
                        },
                        "gdp_million": {
                            "title": "Maddison Project Database 2023, by way of Our World in Data (OWID column gdp)",
                            "url": "https://doi.org/10.34894/INZBF2",
                            "doi": "10.34894/INZBF2",
                            "licence": {**CC_BY, "note": "As stated on DataverseNL."},
                            "attribution": "Bolt and van Zanden, Maddison Project Database 2023",
                        },
                        "energy_tj": {
                            **eia,
                            "licence": eia_licence,
                            "attribution": "Source: U.S. Energy Information Administration (March 2026)",
                        }
                    },
                    "licence": {
                        **owid_licence,
                        "spdx": "CC-BY-4.0 AND CC-BY-3.0-IGO AND LicenseRef-US-public-domain",
                        "note": "By column. population is CC BY 3.0 IGO and energy_tj public domain: see `sources`. The rest is CC BY 4.0.",
                        "third_parties": {"co2, consumption_co2": gcb_terms},
                    },
                    "attribution": f"{owid_attribution}; {UN_CITATION.rstrip(chr(46))}; Bolt and van Zanden, Maddison Project Database 2023; U.S. Energy Information Administration (March 2026)",
                    "modified": True,
                },
            ),
            "names.csv": (
                data["names.csv"],
                {"title": "Names of the countries in countries.csv", "source": owid, "licence": owid_licence, "attribution": owid_attribution, "modified": True},
            ),
            "coal.csv": (
                data["coal.csv"],
                {
                    "title": "CO2 per unit of heat, by type of coal, and of coke",
                    "description": "kg_co2_per_mmbtu: kilograms of CO2 per million Btu, as published. g_co2_per_mj: the same in g per MJ, computed here with 1 Btu = 1055.05585262 J. Coke is made from coal; it has the highest value of every fuel in the source's table.",
                    "source": source("eia-coefficients.html", version="released 18 September 2024"),
                    "licence": eia_licence,
                    "attribution": "Source: U.S. Energy Information Administration, Carbon Dioxide Emissions Coefficients (September 2024), with factors from the U.S. Environmental Protection Agency",
                    "modified": True,
                },
            ),
        },
    )


if __name__ == "__main__":
    main()
