#!/usr/bin/env python3
"""Mirror the observed indicators into packs/observations.

    python3 pipeline/observations/mirror.py                    refresh every dataset
    python3 pipeline/observations/mirror.py --only co2         ids or indicators containing "co2"
    python3 pipeline/observations/mirror.py --previous-pack DIR  also keep newer files from the open pull request
    python3 pipeline/observations/mirror.py --check            verify the pack, no network

Standard library only. Each dataset is fetched, parsed, checked and written on
its own: if one fails, the file it had before stays and the manifest says so
under `check`. A new file is refused if it starts later, or ends earlier, than
the one it would replace, or if its newest full year is too long ago. Nothing
is written before every dataset was tried. The exit status is 1 only if every dataset failed.

`retrieved` and `source` change only when the tidy file changes, so the pack's
checksums say whether the data moved. With --github-output the result is also
written to the file named by $GITHUB_OUTPUT, for .github/workflows/observations.yml.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import http.client
import io
import json
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import urljoin

import parsers
import sources
from sources import Page, Source

PACK = Path(__file__).resolve().parents[2] / "packs" / "observations"
AGENT = "world-data-models-pipeline"
COLUMNS = ["year", "value", "lower", "upper", "unit", "baseline", "status", "months"]
Get = Callable[[str], bytes]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fetch(url: str, attempts: int = 6) -> bytes:
    """GET with retries for dropped connections, cut-off bodies, timeouts and server errors. A refusal (4xx) is final."""
    for attempt in range(1, attempts + 1):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": AGENT})
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except urllib.error.HTTPError as err:
            if attempt == attempts or (err.code < 500 and err.code != 429):
                raise OSError(f"{url}: HTTP {err.code}") from err
        except (urllib.error.URLError, http.client.HTTPException, ConnectionError, socket.timeout, TimeoutError) as err:
            # A proxy's refusal arrives as "Tunnel connection failed: 403" and is final too.
            if attempt == attempts or "Tunnel connection failed: 4" in str(err):
                raise OSError(f"{url}: {getattr(err, 'reason', None) or repr(err)}") from err
        time.sleep(2 * attempt)
    raise AssertionError("unreachable")


def download(source: Source, get: Get) -> parsers.Files:
    files: parsers.Files = {}
    for name, where in source.files.items():
        url = where
        if isinstance(where, Page):
            links = set(re.findall(where.pattern, get(where.listing).decode("utf-8", errors="replace")))
            if not links:
                raise ValueError(f"{where.listing} has no link like {where.pattern}")
            # By number, so that release 5.10 is newer than 5.9.
            newest = max(links, key=lambda link: [int(n) for n in re.findall(r"\d+", link)])
            url = urljoin(where.listing, where.url.replace("{}", newest))
        files[name] = parsers.Download(url, get(url))
    return files


def release_of(source: Source, files: parsers.Files) -> str:
    """What tells this release from others; empty if the publisher gives nothing."""
    if not source.version_from:
        return ""
    name, pattern = source.version_from
    match = re.search(pattern, files[name].url) or re.search(pattern, files[name].text)
    if not match:
        raise ValueError(f"no version in {files[name].url}")
    return match[1].strip()


def citation_of(source: Source, release: str, retrieved: str, get: Get) -> str:
    """The citation for the release that was fetched. Fails if the publisher does not state its year."""
    known = {"retrieved": retrieved, "retrieved_year": retrieved[:4], "release": release}
    if source.cited:
        page = get(source.cited.page).decode("utf-8", errors="replace")
        # Without markup, so that a link around the DOI does not matter.
        match = re.search(source.cited.pattern.format(release=re.escape(release)), re.sub(r"<[^>]*>", "", page))
        if not match:
            raise ValueError(f"{source.cited.page} does not say how to cite release {release}")
        known["year"] = match[1]
    return source.citation.format(**known)


def number(value: float | None) -> str:
    return "" if value is None else repr(value).removesuffix(".0")


def write_csv(columns: list[str], rows: list[list[str]]) -> bytes:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(columns)
    writer.writerows(rows)
    return out.getvalue().encode()


def check_age(source: Source, newest: int, today: str) -> None:
    """Refuse a file that is still served but no longer updated, such as that of a superseded release."""
    if source.max_lag is not None and newest < int(today[:4]) - source.max_lag:
        raise ValueError(f"the newest full year is {newest}: the publisher no longer updates this file, or moved it")


def last_period(data: bytes) -> tuple[int, int | None]:
    last = list(csv.DictReader(io.StringIO(data.decode())))[-1]
    return int(last["year"]), int(last["months"]) if last["months"] else None


def shorter(year: int, months: int | None, previous: bytes) -> str | None:
    """Why this series would lose observations. An empty month count tells us nothing."""
    last_year, last_months = last_period(previous)
    if year < last_year:
        return f"ends in {year}, but the file already here goes to {last_year}"
    if year == last_year and months is not None and last_months is not None and months < last_months:
        return f"covers {months} months of {year}, but the file already here covers {last_months}"
    return None


def tidy(source: Source, files: parsers.Files, previous: bytes | None, today: str) -> tuple[bytes, dict]:
    """The file to ship and what the manifest says about its extent."""
    parsed = source.parse(files)
    if source is sources.HUMAN_INDUCED:
        for r in parsed:
            if not 0 < float(r["lower"]) <= float(r["value"]) <= float(r["upper"]) < 5:
                raise ValueError(f"implausible range {r}")
        check_age(source, max(int(r["to"]) for r in parsed), today)
        columns = ["from", "to", "value", "lower", "upper", "definition"]
        return write_csv(columns, [[r[c] for c in columns] for r in parsed]), {"rows": len(parsed)}
    parsers.check_series(parsed, **source.limits, baseline=source.baseline_years, gaps=source.limits_gaps)
    if previous is not None and (reason := shorter(parsed[-1].year, parsed[-1].months, previous)):
        raise ValueError(reason)
    rows = parsers.rounded(parsed, source.digits)
    complete = [r.year for r in rows if r.complete]
    if not complete:
        raise ValueError("no full year")
    check_age(source, complete[-1], today)
    data = write_csv(
        COLUMNS,
        [[str(r.year), number(r.value), number(r.lower), number(r.upper), source.unit, source.baseline, r.status, "" if r.months is None else str(r.months)] for r in rows],
    )
    return data, {"rows": len(rows), "first": rows[0].year, "last": rows[-1].year, "lastComplete": complete[-1]}


def entry_for(source: Source, files: parsers.Files, data: bytes, extent: dict, citation: str, today: str) -> dict:
    return {
        "path": f"data/{source.id}.csv",
        "bytes": len(data),
        "sha256": sha256(data),
        "id": source.id,
        "indicator": source.indicator,
        "title": source.title,
        "publisher": source.publisher,
        "homepage": source.homepage,
        "version": source.version.replace("{}", release_of(source, files)),
        "retrieved": today,
        **extent,
        "unit": source.unit,
        "baseline": source.baseline,
        "baselineYears": list(source.baseline_years) if source.baseline_years else None,
        "uncertainty": source.uncertainty,
        "source": [{"url": f.url, "sha256": sha256(f.data), "bytes": len(f.data)} for f in files.values()],
        "licence": {"checked": sources.CHECKED} | source.licence,
        "citation": citation,
        **({"attribution": citation} if source.licence["spdx"] in ("LicenseRef-US-Government-no-statement", "CC-BY-NC-4.0") else {}),
        "modified": True,
        "transformation": source.transformation,
        "note": source.note,
    }


def read_proposal(pack: Path, name: str) -> bytes:
    """Read only a regular file from the isolated pull request pack. The caller supplies a fixed name."""
    path = pack / name
    if any(p.is_symlink() for p in reversed(path.parents)) or path.is_symlink() or not path.is_file():
        raise ValueError(f"previous pack: expected a regular file at {name}")
    return path.read_bytes()


def proposed_entries(pack: Path) -> dict[str, dict]:
    manifest = json.loads(read_proposal(pack, "manifest.json"))
    if manifest["pack"] != "observations" or manifest["format"] != 1:
        raise ValueError("previous pack: expected the observations pack, format 1")
    entries = {e["id"]: e for e in manifest["files"]}
    if len(entries) != len(manifest["files"]):
        raise ValueError("previous pack: duplicate dataset id")
    return entries


def proposed_data(
    pack: Path, source: Source, entry: dict, current: dict | None, original: bytes | None, today: str,
) -> bytes | None:
    """Stop before writing if a newer retrieval cannot safely be carried forward."""
    retrieved = date.fromisoformat(entry["retrieved"])
    current_date = date.fromisoformat(current["retrieved"]) if current else None
    if current_date and retrieved < current_date:
        return None
    if current_date == retrieved and original is not None:
        if source is sources.HUMAN_INDUCED or entry["sha256"] == sha256(original):
            return None
    name = f"data/{source.id}.csv"
    if entry["path"] != name:
        raise ValueError(f"previous pack: expected {name} for {source.id}")
    if retrieved > date.fromisoformat(today):
        raise ValueError(f"previous pack: {name} has a future retrieval date")
    if entry["licence"] != ({"checked": sources.CHECKED} | source.licence) or entry["homepage"] != source.homepage:
        raise ValueError(f"previous pack: unexpected licence or publisher for {name}")
    for field in ("publisher", "indicator", "unit", "baseline"):
        if entry[field] != getattr(source, field):
            raise ValueError(f"previous pack: unexpected {field} for {name}")
    for file, where in zip(entry["source"], source.files.values(), strict=True):
        # A publisher's release link can change, but must still be on its own site.
        if isinstance(where, Page):
            matches = file["url"].startswith(urljoin(where.listing, "/"))
        else:
            matches = file["url"] == where
        if not matches:
            raise ValueError(f"previous pack: unexpected source for {name}")
    data = read_proposal(pack, name)
    if sha256(data) != entry["sha256"] or len(data) != entry["bytes"]:
        raise ValueError(f"previous pack: {name} does not match its checksum or size")
    if original is not None and source is not sources.HUMAN_INDUCED:
        # A retrieval date has no time. On the same day prefer the proposal
        # only when the CSV itself proves it covers more years or months.
        if retrieved == current_date and not shorter(*last_period(original), data):
            return None
        if shorter(*last_period(data), original):
            return None
    return data


def refresh(
    pack: Path, get: Get, today: str, only: list[str] | None = None, log: Callable[[str], None] = print,
    *, previous_pack: Path | None = None,
) -> dict:
    """Update the pack in place. Returns the ids that changed, failed, and were tried."""
    manifest_path = pack / "manifest.json"
    old = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"files": []}
    known = {f["id"]: f for f in old["files"]}
    proposed = proposed_entries(previous_pack) if previous_pack else {}
    entries, missing, changed, failed, tried = [], [], [], [], []
    written: dict[Path, bytes] = {}
    for source in [*sources.SOURCES, sources.HUMAN_INDUCED]:
        entry = known.get(source.id)
        if only and not any(word in source.id or word in source.indicator for word in only):
            if entry:
                entries.append(entry)
            continue
        tried.append(source.id)
        path = pack / "data" / f"{source.id}.csv"
        original = path.read_bytes() if entry and path.exists() else None
        previous = original
        candidate = proposed.get(source.id)
        # Compare even a successful download with the newest file. A publisher can
        # serve a truncated file that is still longer than the one on main.
        if previous_pack and candidate:
            data = proposed_data(previous_pack, source, candidate, entry, original, today)
            if data is not None:
                entry, previous = candidate, data
        try:
            files = download(source, get)
            data, extent = tidy(source, files, previous, today)
            # The same data is still the download described in the manifest.
            same = entry is not None and data == previous
            citation = citation_of(source, release_of(source, files), entry["retrieved"] if same else today, get)
            fresh = entry_for(source, files, data, extent, citation, today)
        # Whatever a bad download raises, it must not stop the other datasets.
        except Exception as err:
            error = f"{type(err).__name__}: {err}"
            failed.append(source.id)
            log(f"FAILED   {source.id}: {error}")
            if not entry or previous is None:
                missing.append({"id": source.id, "title": source.title, "date": today, "error": error})
                continue
            data = previous
            fresh = entry | {"check": {"state": "stale", "date": today, "error": error}}
        else:
            if same:
                log(f"same     {source.id}")
                # New wording in sources.py is taken; what describes the download stays as it was.
                # A new release with the same data keeps the old version, and so its citation.
                keys = ["version", "retrieved", "source"] + (["citation"] if fresh["version"] != entry["version"] else [])
                fresh = fresh | {k: entry[k] for k in keys}
                if "attribution" in fresh:
                    fresh["attribution"] = fresh["citation"]
            else:
                log(f"changed  {source.id}: {extent}")
            fresh["check"] = {"state": "current", "date": today}
        # The pull request and its summary describe the difference from main.
        if data != original:
            changed.append(source.id)
            written[path] = data
        entries.append(fresh)
    manifest = {
        "pack": "observations",
        "format": 1,
        "description": "Observed global climate indicators, several datasets each where their licences allow it, as annual series on the publishers' own baselines. Built by pipeline/observations/mirror.py.",
        "columns": {
            "year": "Calendar year. For sea ice, the year of the month the dataset is about; for glaciers, the year in which the balance year ends",
            "value": "In `unit`, relative to `baseline`",
            "lower, upper": "The published range, if any; `uncertainty` in this manifest says what it is",
            "status": "complete, or partial if the year (for sea ice, the month) was not finished when the file was retrieved",
            "months": "How many months of the year the value covers: 1 for sea ice, which is one month's mean; empty if the publisher does not say",
        },
        "files": entries,
        "missing": missing,
        "excluded": sources.EXCLUDED,
    }
    (pack / "data").mkdir(parents=True, exist_ok=True)
    for path, data in written.items():
        path.write_bytes(data)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    keep = {e["path"] for e in entries}
    for file in (pack / "data").glob("*.csv"):
        if f"data/{file.name}" not in keep:
            file.unlink()
    return {"changed": changed, "failed": failed, "tried": tried}


def verify(pack: Path) -> list[str]:
    """Problems with the pack as it is on disk."""
    manifest = json.loads((pack / "manifest.json").read_text())
    problems = []
    for entry in manifest["files"]:
        path = pack / entry["path"]
        if not path.exists():
            problems.append(f"{entry['path']}: missing")
        elif sha256(path.read_bytes()) != entry["sha256"]:
            problems.append(f"{entry['path']}: does not match its checksum")
        for key in ("version", "retrieved", "citation", "source", "transformation"):
            if not entry.get(key):
                problems.append(f"{entry['id']}: no {key}")
        if not entry["licence"].get("found"):
            problems.append(f"{entry['id']}: the licence text found is not recorded")
    listed = {e["path"] for e in manifest["files"]}
    problems += [f"data/{f.name}: not in the manifest" for f in (pack / "data").glob("*") if f"data/{f.name}" not in listed]
    return problems


def summary(result: dict, pack: Path) -> str:
    """The body of the refresh pull request."""
    entries = {e["id"]: e for e in json.loads((pack / "manifest.json").read_text())["files"]}
    lines = ["Refreshed by the scheduled mirror of `packs/observations`. Look at the numbers before merging: publishers revise past years too.", "", "## Changed", ""]
    for i in result["changed"]:
        e = entries[i]
        lines.append(f"- `{i}`: {e['version']}, {e['rows']} rows" + (f", to {e['last']} (last complete year {e['lastComplete']})" if "last" in e else ""))
    lines += ["", "## Not reached, or refused by a check", ""]
    for i in result["failed"]:
        lines.append(f"- `{i}`: " + ("the previous file was kept; see `check` in the manifest" if i in entries else "not in the pack; see `missing` in the manifest"))
    if not result["failed"]:
        lines.append("None.")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", nargs="+", metavar="WORD", help="datasets whose id or indicator contains one of these")
    parser.add_argument("--previous-pack", type=Path, metavar="DIR", help="observations pack from the open refresh pull request")
    parser.add_argument("--check", action="store_true", help="verify the pack and stop")
    parser.add_argument("--summary", type=Path, help="write a pull request description here")
    parser.add_argument("--github-output", action="store_true", help="append changed=true|false to $GITHUB_OUTPUT")
    args = parser.parse_args()
    if args.check:
        problems = verify(PACK)
        print("\n".join(problems) or "the pack matches its manifest")
        return 1 if problems else 0
    result = refresh(PACK, fetch, datetime.now(timezone.utc).date().isoformat(), args.only, previous_pack=args.previous_pack)
    print(f"{len(result['changed'])} changed, {len(result['failed'])} failed, of {len(result['tried'])}")
    if args.summary:
        args.summary.write_text(summary(result, PACK))
    if args.github_output:
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            out.write(f"changed={'true' if result['changed'] else 'false'}\n")
    return 1 if result["tried"] and len(result["failed"]) == len(result["tried"]) else 0


if __name__ == "__main__":
    sys.exit(main())
