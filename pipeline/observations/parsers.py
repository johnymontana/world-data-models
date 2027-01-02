"""Turn each publisher's file into tidy annual rows.

Every parser takes the downloaded files of one dataset, by name, and returns
rows in order of year. It raises ValueError rather than guess: the caller then
keeps the file it already has. Nothing here touches the network.
"""

from __future__ import annotations

import csv
import math
import re
from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import date, timedelta


@dataclass(frozen=True)
class Row:
    year: int
    value: float
    lower: float | None = None
    upper: float | None = None
    # How many months of the year the value covers; None if the publisher does not say.
    months: int | None = None
    # False while the year, or the one month that the value is about, was still running.
    complete: bool = True

    @property
    def status(self) -> str:
        return "complete" if self.complete else "partial"


@dataclass(frozen=True)
class Download:
    url: str
    data: bytes

    @property
    def text(self) -> str:
        return self.data.decode("utf-8-sig", errors="replace")


Files = dict[str, Download]


def _csv(text: str, comment: str = "#") -> list[dict[str, str]]:
    lines = [line for line in text.splitlines() if line.strip() and not line.startswith(comment)]
    return list(csv.DictReader(lines, skipinitialspace=True))


def _columns(rows: list[dict[str, str]], *names: str) -> None:
    if not rows:
        raise ValueError("the file has no rows")
    missing = [n for n in names if n not in rows[0]]
    if missing:
        raise ValueError(f"the file has no column {', '.join(missing)}; it has {', '.join(map(str, rows[0]))}")
    for row in rows:
        if any(row[n] is None for n in names):
            raise ValueError(f"a row is cut short: {[v for v in row.values() if v is not None]}")


# ---- surface temperature -------------------------------------------------


def hadcrut5(files: Files) -> list[Row]:
    """Annual means with 95% limits. The running year is in the file too, so the monthly file says how far it goes."""
    rows = _csv(files["annual"].text)
    lower, upper = "Lower confidence limit (2.5%)", "Upper confidence limit (97.5%)"
    _columns(rows, "Time", "Anomaly (deg C)", lower, upper)
    months: dict[int, int] = defaultdict(int)
    monthly = _csv(files["monthly"].text)
    _columns(monthly, "Time")
    for row in monthly:
        months[int(row["Time"][:4])] += 1
    return [
        Row(year := int(r["Time"]), float(r["Anomaly (deg C)"]), float(r[lower]), float(r[upper]), months=months[year], complete=months[year] == 12)
        for r in rows
    ]


def _month_days(year: int, month: int) -> int:
    following = date(year + month // 12, month % 12 + 1, 1)
    return (following - timedelta(days=1)).day


def era5_daily(files: Files) -> list[Row]:
    """Annual means of daily anomalies, from complete months with final values only."""
    rows = _csv(files["daily"].text)
    _columns(rows, "date", "ano_91-20", "status")
    by_month: dict[tuple[int, int], list[float]] = defaultdict(list)
    for row in rows:
        if row["status"] == "FINAL":
            day = date.fromisoformat(row["date"])
            by_month[day.year, day.month].append(float(row["ano_91-20"]))
    days: dict[int, list[float]] = defaultdict(list)
    months: dict[int, int] = defaultdict(int)
    for (year, month), values in sorted(by_month.items()):
        if len(values) == _month_days(year, month):
            days[year] += values
            months[year] += 1
    return [Row(year, sum(v) / len(v), months=months[year], complete=months[year] == 12) for year, v in sorted(days.items())]


def jma_temperature(files: Files) -> list[Row]:
    """A value with an asterisk is JMA's preliminary one for the running year; the file does not say which months it has."""
    rows = _csv(files["annual"].text)
    _columns(rows, "Year", "Global")
    return [
        Row(int(r["Year"]), float(r["Global"].rstrip("*")), months=None if "*" in r["Global"] else 12, complete="*" not in r["Global"])
        for r in rows
    ]


def berkeley_earth(files: Files) -> list[Row]:
    """BEST-HR global land and ocean. Use the annual columns, not the centred five-year series."""
    lines = [line.strip() for line in files["annual"].text.splitlines() if line.strip()]
    header = "% Year, Annual Anomaly, Annual Unc., Five-year Anomaly, Five-year Unc."
    if "% Land + Ocean temperature anomaly" not in lines or header not in lines:
        raise ValueError("expected Berkeley Earth land and ocean annual columns")
    rows = []
    for line in lines[lines.index(header) + 1:]:
        year, anomaly, uncertainty, _, _ = line.split()
        value, radius = float(anomaly), float(uncertainty)
        if not math.isfinite(radius) or radius < 0:
            raise ValueError(f"{year}: invalid Berkeley Earth uncertainty")
        rows.append(Row(int(year), value, value - radius, value + radius, months=12))
    return rows


def gistemp(files: Files) -> list[Row]:
    """GISTEMP's J-D is the calendar year. A running year has only the monthly values to date."""
    table = csv.reader(files["annual"].text.splitlines())
    columns = "Year Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec J-D D-N DJF MAM JJA SON".split()
    if next(table, None) != ["Land-Ocean: Global Means"] or next(table, None) != columns:
        raise ValueError("expected GISTEMP land-ocean global columns")
    rows = []
    for cells in table:
        if len(cells) != len(columns):
            raise ValueError("wrong number of GISTEMP columns")
        year, months, annual = int(cells[0]), cells[1:13], cells[13]
        count = months.index("***") if "***" in months else 12
        if not count or months[count:] != ["***"] * (12 - count) or (annual == "***") != (count < 12):
            raise ValueError(f"{year}: inconsistent GISTEMP months and J-D")
        values = [float(m) for m in months[:count]]
        if not all(math.isfinite(m) for m in values):
            raise ValueError(f"{year}: invalid GISTEMP month")
        value = float(annual) if count == 12 else sum(values) / count
        rows.append(Row(year, value, months=count, complete=count == 12))
    return rows


# Page takes the newest link by number. Only the issue month may vary.
_NOAA_GLOBAL_ANNUAL = r"aravg\.ann\.land_ocean\.90S\.90N\.v6\.1\.0\.[0-9]{4}(?:0[1-9]|1[0-2])\.asc"
NOAA_GLOBAL_ANNUAL_LINK = rf'\bhref="({_NOAA_GLOBAL_ANNUAL})"'


def noaa_global_temp(files: Files) -> list[Row]:
    """NOAAGlobalTemp v6.1.0 has no header. The final mean covers January through the file's YYYYMM."""
    annual = files["annual"]
    name = annual.url.rsplit("/", 1)[-1]
    if not re.fullmatch(_NOAA_GLOBAL_ANNUAL, name):
        raise ValueError("expected NOAAGlobalTemp v6.1.0 global land-ocean annual file")
    issue = name.split(".")[-2]
    last, month = int(issue[:4]), int(issue[4:])
    rows = []
    for line in annual.text.splitlines():
        year, anomaly, *unused = line.split()
        if unused != ["-999.000000"] * 4 or float(anomaly) == -999:
            raise ValueError(f"{year}: unexpected NOAAGlobalTemp columns or missing anomaly")
        months = month if int(year) == last else 12
        rows.append(Row(int(year), float(anomaly), months=months, complete=months == 12))
    if not rows or rows[-1].year != last:
        raise ValueError(f"NOAAGlobalTemp does not end in {last}")
    return rows


# ---- greenhouse gases ----------------------------------------------------


def noaa_gml(files: Files) -> list[Row]:
    """NOAA publishes annual means of finished years only. `unc` is one standard deviation."""
    rows = _csv(files["annual"].text)
    _columns(rows, "year", "mean", "unc")
    return [Row(int(r["year"]), float(r["mean"]), float(r["mean"]) - float(r["unc"]), float(r["mean"]) + float(r["unc"]), months=12) for r in rows]


def scripps_co2(files: Files) -> list[Row]:
    """Means of the twelve monthly values in the gap-filled column (9), for years that have all twelve."""
    years: dict[int, list[float]] = defaultdict(list)
    for line in files["monthly"].text.splitlines():
        cells = [c.strip() for c in line.split(",")]
        if len(cells) == 11 and re.fullmatch(r"\d{4}", cells[0]) and float(cells[8]) > 0:
            years[int(cells[0])].append(float(cells[8]))
    return [Row(year, sum(v) / 12, months=12) for year, v in sorted(years.items()) if len(v) == 12]


# ---- Indicators of Global Climate Change ----------------------------------


def _igcc(text: str, *needed: str) -> list[dict[str, str]]:
    """Rows by year. One file has a last row with values but no year: such a row is dropped, not dated by guess."""
    rows = _csv(text)
    _columns(rows, "timebound_lower", "timebound_upper", *needed)
    return [r for r in rows if r["timebound_lower"]]


def igcc_concentration(gas: str):
    def parse(files: Files) -> list[Row]:
        # 1750 stands alone; the yearly series starts in 1850.
        return [Row(int(r["timebound_lower"]), float(r[gas])) for r in _igcc(files["annual"].text, gas)]

    return parse


def igcc_plus_minus(value: str, spread: str):
    def parse(files: Files) -> list[Row]:
        rows = _igcc(files["annual"].text, value, spread)
        return [
            Row(int(r["timebound_lower"]), v := float(r[value]), v - float(r[spread]), v + float(r[spread]))
            for r in rows
            if r[value]
        ]

    return parse


def igcc_temperature(files: Files) -> list[Row]:
    return [Row(int(r["timebound_lower"]), float(r["GMST"])) for r in _igcc(files["annual"].text, "GMST") if r["GMST"]]


def igcc_ocean_heat(files: Files) -> list[Row]:
    """0-2000 m as the sum of two layers. Their errors are published separately and may be correlated, so none is given."""
    upper, lower = "ocean_0-700m", "ocean_700-2000m"
    return [Row(int(r["timebound_lower"]), float(r[upper]) + float(r[lower])) for r in _igcc(files["annual"].text, upper, lower) if r[upper] and r[lower]]


# ---- sea level, ocean heat, ice --------------------------------------------


def noaa_altimetry(files: Files) -> list[Row]:
    """About every ten days, one column per mission. Monthly means over all missions, then the mean of twelve months."""
    months: dict[tuple[int, int], list[float]] = defaultdict(list)
    for line in files["series"].text.splitlines():
        cells = line.split(",")
        if not re.fullmatch(r"\d{4}\.\d+", cells[0]):
            continue
        year = int(float(cells[0]))
        month = min(11, int((float(cells[0]) - year) * 12))
        months[year, month] += [float(c) for c in cells[1:] if c.strip()]
    out = []
    for year in sorted({y for y, _ in months}):
        means = [sum(v) / len(v) for m in range(12) if (v := months.get((year, m)))]
        if len(means) == 12:
            out.append(Row(year, sum(means) / 12, months=12))
    return out


def jma_ocean_heat(files: Files) -> list[Row]:
    """0-2000 m, 10^22 J to ZJ (x10), with a 95% interval."""
    lines = [line for line in files["annual"].text.splitlines() if line.strip()]
    header = next((i for i, line in enumerate(lines) if line.split()[0] == "Year"), None)
    if header is None or lines[header].split() != ["Year", "A(0-700)", "A(700-2000)", "A(0-2000)", "E(0-2000)"]:
        raise ValueError("unexpected header")
    out = []
    for line in lines[header + 1 :]:
        cells = line.split()
        value, error = float(cells[3]) * 10, float(cells[4]) * 10
        out.append(Row(int(cells[0]), value, value - error, value + error))
    return out


def osisaf_extent(month: int):
    def parse(files: Files) -> list[Row]:
        """Monthly mean extent for one month of each year, km2 to million km2. A month still running is left out."""
        text = files["monthly"].text
        created = re.search(r"^# Creation date: (\d{4}-\d{2}-\d{2})", text, re.M)
        if not created:
            raise ValueError("no creation date")
        made = date.fromisoformat(created[1])
        out = []
        for line in text.splitlines():
            cells = line.split()
            if line.startswith("#") or len(cells) < 5 or int(cells[2]) != month or float(cells[4]) < 0:
                continue
            year = int(cells[1])
            if date(year, month, _month_days(year, month)) < made:
                out.append(Row(year, float(cells[4]) / 1e6, months=1))
        return out

    return parse


def wgms_cumulative(files: Files) -> list[Row]:
    """Cumulative mass change of the reference glaciers since 1970, mm to m water equivalent."""
    rows = _csv(files["annual"].text)
    _columns(rows, "Year", "REF_regionAVG_cum-rel-1970")
    return [Row(int(r["Year"]), float(r["REF_regionAVG_cum-rel-1970"]) / 1000) for r in rows]


# ---- assessed, not observed -----------------------------------------------


def igcc_human_induced(files: Files) -> list[dict[str, str]]:
    """The assessed human-induced warming of the newest decade and the newest single year (SR1.5 definition)."""
    rows = _igcc(files["headlines"].text, "anthropogenic_p05", "anthropogenic_p50", "anthropogenic_p95", "notes")
    spans = [(int(r["timebound_lower"]), int(r["timebound_upper"]) - 1, r) for r in rows]
    decade = max((s for s in spans if s[1] - s[0] == 9), key=lambda s: s[0])
    year = max((s for s in spans if s[0] == s[1] and "SR15" in s[2]["notes"]), key=lambda s: s[0])
    return [
        {"from": str(a), "to": str(b), "value": r["anthropogenic_p50"], "lower": r["anthropogenic_p05"], "upper": r["anthropogenic_p95"], "definition": text}
        for (a, b, r), text in ((decade, "decade mean"), (year, "single year, SR1.5 definition: the trend's present value"))
    ]


# ---- checks on any series ---------------------------------------------------


def check_series(rows: list[Row], *, first: int, minimum: float, maximum: float, baseline: tuple[int, int] | None, gaps: tuple[int, ...] = ()) -> None:
    """Refuse a series that cannot be what the source says it is."""
    if not rows:
        raise ValueError("no rows")
    years = [r.year for r in rows]
    if years[0] != first:
        raise ValueError(f"starts in {years[0]}, expected {first}")
    missing = sorted(set(range(first, years[-1] + 1)) - set(years) - set(gaps))
    if missing or len(set(years)) != len(years) or years != sorted(years):
        raise ValueError(f"years are not consecutive; missing {missing}")
    for r in rows:
        if not math.isfinite(r.value) or not minimum <= r.value <= maximum:
            raise ValueError(f"{r.year}: {r.value} is outside {minimum} to {maximum}")
        if r.lower is not None and not r.lower <= r.value <= r.upper:
            raise ValueError(f"{r.year}: the value is outside its own range")
        if r.status == "partial" and r is not rows[-1]:
            raise ValueError(f"{r.year} is incomplete but not the last year")
    if baseline:
        inside = [r.value for r in rows if baseline[0] <= r.year <= baseline[1]]
        if len(inside) != baseline[1] - baseline[0] + 1:
            raise ValueError(f"has {len(inside)} years of its baseline {baseline[0]}-{baseline[1]}; it ends in {years[-1]}")
        mean = sum(inside) / len(inside)
        if abs(mean) > 0.02:
            raise ValueError(f"the mean over its baseline {baseline[0]}-{baseline[1]} is {mean:.3f}, not 0")


def rounded(rows: list[Row], digits: int = 4) -> list[Row]:
    fix = lambda v: None if v is None else round(v, digits) + 0.0
    return [replace(r, value=fix(r.value), lower=fix(r.lower), upper=fix(r.upper)) for r in rows]
