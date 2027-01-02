#!/usr/bin/env python3
"""Build app/static/bundles/coast-<place>.rl: streets with ground heights, and hospitals, for one coastal place.

    RELATE_BIN=/path/to/relate SPATIAL_CONFIG_HOME=/path/to/config SPATIAL_REPO=/path/to/spatially-relate \\
        python pipeline/build_coast_bundle.py charleston [--cache DIR] [--out FILE.rl]

Build the pack first (pipeline/build_coast_pack.py): the heights come from it. Needs

    uv pip install --python .venv/bin/python numpy duckdb

and the Relate CLI 1.7.0 with spatially-relate's `overture-to-graph`, built from the
checkout SPATIAL_REPO and installed in a private config directory as the header of
pipeline/build_atlas.sh describes:

    cargo build --release --locked -p overture-to-graph

What it does

  1. Cuts the place's box out of one Overture release, read without an account:
     street segments a car may use (STREETS in coast_extract.py: no service roads, driveways, paths or
     railways), their connectors, and the hospitals named in pipeline/places.json.
     A connector inside a segment is kept only if it joins two streets that are kept, so
     that a street is not cut at every driveway.
  2. Imports both with `overture-to-graph`: (:Junction)-[:SEGMENT]->(:Junction), the
     network spatially-relate's router reads, and (:Place), here also (:Hospital).
     Removes pieces under construction and any junctions they leave isolated.
  3. Gives every SEGMENT the ground under it, from the pack:
       sampleCells  the cells of the pack's grid that the street runs through, in order of
                    travel, each as row * nlon + column
       sampleCm     the height of each, whole centimetres in the elevation's datum
       unsampled    why some of the street, or all of it, has none: `bridge` or `tunnel`
                    (from the source's flags: not at ground level), `water` (the cell has
                    no ground height) or `outside` (beyond the grid)
  4. Republishes the store as one file with a JSON checkpoint, which the browser engine
     needs, and writes a build report beside it.

Overture keeps only its latest releases in the bucket. To rebuild an older one, pass the
--cache directory of an earlier build: the extract in it is checked against the pinned
content hash in pipeline/coast_inputs.json. Extracts are kept by what selects them
(pipeline/coast_extract.py): another box, street class or hospital is cut anew, and its
hashes have to be added with --pin. For Charleston use the reviewed extract without
hospital contact columns (packs/coast-charleston/README.md, issue #199). The old
places file has a different hash.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import duckdb
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from coast_extract import RELEASE, STREETS, extract_id  # noqa: E402

HERE = Path(__file__).resolve().parent
APP = HERE.parent / "app"
INPUTS = HERE / "coast_inputs.json"
RETRIEVED = "2027-01-01"
ENGINE = "1.7.0"
HOSPITAL_PROPERTIES = ["key", "name", "loc", "geom", "geomType", "bbox", "srid", "address", "locality", "region", "postcode", "country", "source"]


# --- the extract ------------------------------------------------------------


def extract(place: dict, directory: Path) -> dict[str, str]:
    """Write segment, connector and place files unless they are there, and return the hash of each file's rows."""
    db = duckdb.connect(config={"memory_limit": "3GB", "temp_directory": str(directory)})
    west, south, east, north = place["box"]
    touches = f"bbox.xmax >= {west} AND bbox.xmin <= {east} AND bbox.ymax >= {south} AND bbox.ymin <= {north}"
    files = {name: directory / f"{name}.parquet" for name in ("segment", "connector", "place")}
    if not all(path.exists() for path in files.values()):
        directory.mkdir(parents=True, exist_ok=True)
        # Leave a refusal or rate limit to the caller. Do not repeat the request.
        db.execute("INSTALL httpfs; LOAD httpfs; SET http_retries = 0")
        # No key: the bucket is public, and keys in the environment would be sent to it.
        db.execute("CREATE SECRET overture (TYPE s3, PROVIDER config, REGION 'us-west-2', KEY_ID '', SECRET '')")
        remote = lambda theme, kind: f"read_parquet('s3://overturemaps-us-west-2/release/{RELEASE}/theme={theme}/type={kind}/*.parquet')"  # noqa: E731
        db.execute(f"CREATE TABLE kept AS SELECT * FROM {remote('transportation', 'segment')} WHERE {touches} AND subtype = 'road' AND class IN ({', '.join(repr(c) for c in STREETS)})")
        db.execute(
            """CREATE TABLE cuts AS
            WITH every AS (SELECT id, unnest(connectors) AS c FROM kept),
                 uses AS (SELECT c.connector_id AS connector_id, count(*) AS n FROM every GROUP BY ALL),
                 ends AS (SELECT id, min(c."at") AS first, max(c."at") AS last FROM every GROUP BY ALL)
            SELECT id, list(c ORDER BY c."at", c.connector_id) AS connectors
            FROM every JOIN uses ON uses.connector_id = c.connector_id JOIN ends USING (id)
            WHERE n > 1 OR c."at" = first OR c."at" = last GROUP BY id"""
        )
        # As numbers, so that only the parts of the remote files that hold them are read.
        bounds = db.execute("SELECT min(bbox.xmin), min(bbox.ymin), max(bbox.xmax), max(bbox.ymax) FROM kept").fetchone()
        near = "bbox.xmax >= {} AND bbox.ymax >= {} AND bbox.xmin <= {} AND bbox.ymin <= {}".format(*bounds)
        ids = ", ".join(repr(h["key"]) for h in place["hospitals"])
        rows = {
            "segment": "SELECT kept.* REPLACE (cuts.connectors AS connectors) FROM kept JOIN cuts USING (id)",
            "connector": f"SELECT * FROM {remote('transportation', 'connector')} WHERE {near} AND id IN (SELECT c.connector_id FROM (SELECT unnest(connectors) AS c FROM cuts))",
            # Write only the fields the bundle keeps. Even a nested source or a new
            # contact column in the upstream schema must not enter the archive.
            "place": f"""SELECT id, geometry, {{'primary': names."primary"}} AS names,
                [{{'freeform': addresses[1].freeform, 'locality': addresses[1].locality,
                  'region': addresses[1].region, 'postcode': addresses[1].postcode,
                  'country': addresses[1].country}}] AS addresses,
                [{{'dataset': sources[1].dataset}}] AS sources
                FROM {remote('places', 'place')} WHERE {touches} AND id IN ({ids})""",
        }
        for name, select in rows.items():
            part = files[name].with_suffix(".part")
            db.execute(f"COPY ({select} ORDER BY id) TO '{part}' (FORMAT parquet)")
            part.rename(files[name])
    # Of the rows, not the bytes: how Parquet is written changes with the writer's version.
    row_hash = "SELECT sha256(string_agg(sha256(t::VARCHAR), '' ORDER BY id)) FROM read_parquet('{}') AS t"
    return {name: db.execute(row_hash.format(path)).fetchone()[0] for name, path in files.items()}


def check_pins(place: dict, hashes: dict[str, str], pin: bool) -> None:
    pins = json.loads(INPUTS.read_text("utf-8"))
    rows = pins.setdefault("row_sha256", {})
    for name, digest in hashes.items():
        key = f"{extract_id(place)}/{name}"
        if pin:
            rows.setdefault(key, digest)
        if rows.get(key) != digest:
            raise SystemExit(f"{key}: the rows hash to {digest}, pinned is {rows.get(key)}")
    if pin:
        pins["row_sha256"] = dict(sorted(rows.items()))
        INPUTS.write_text(json.dumps(pins, indent="\t") + "\n", "utf-8")


# --- heights ----------------------------------------------------------------


class Grid:
    def __init__(self, pack: Path):
        self.manifest = json.loads((pack / "manifest.json").read_text("utf-8"))
        shape = (self.manifest["grid"]["nlat"], self.manifest["grid"]["nlon"])
        self.centimetres = self.read(pack, "grid.zarr/elevation/c/0/0", "<i2").reshape(shape)
        self.no_ground = json.loads((pack / "grid.zarr/elevation/zarr.json").read_text("utf-8"))["fill_value"]
        self.west = round(self.read(pack, "grid.zarr/lon/c/0", "<f8")[0] * 3600)
        self.north = round(self.read(pack, "grid.zarr/lat/c/0", "<f8")[0] * 3600)

    def read(self, pack: Path, file: str, kind: str) -> np.ndarray:
        data = (pack / file).read_bytes()
        listed = next(f for f in self.manifest["files"] if f["file"] == file)
        if hashlib.sha256(data).hexdigest() != listed["sha256"]:
            raise SystemExit(f"{pack / file} does not match its manifest")
        return np.frombuffer(gzip.decompress(data), kind)

    def position(self, lon: float, lat: float) -> tuple[float, float]:
        """Column and row as real numbers: cell (r, c) covers c..c+1 and r..r+1. Cell centres are whole arcseconds."""
        return lon * 3600 - self.west + 0.5, self.north - lat * 3600 + 0.5


def coordinates(wkt: str) -> list[tuple[float, float]]:
    kind, _, body = wkt.partition("(")
    if kind.strip() != "LINESTRING":
        raise SystemExit(f"a street is a {kind.strip()}")
    return [(float(x), float(y)) for x, y, *_ in (p.split() for p in body.rstrip(")").split(","))]


def length_m(line: list[tuple[float, float]]) -> float:
    """To about 0.5%, on a sphere, with the longitude scale of the first point: enough to recognise a piece."""
    scale = math.cos(math.radians(line[0][1]))
    return 111195 * sum(math.hypot((b[0] - a[0]) * scale, b[1] - a[1]) for a, b in zip(line, line[1:]))


def off_ground(segment: dict) -> list[tuple[float, float, str]]:
    """The stretches of a source segment on a bridge or in a tunnel, as fractions of its length."""
    found = []
    for flag in segment["road_flags"] or []:
        for name, reason in (("is_bridge", "bridge"), ("is_tunnel", "tunnel")):
            if name in flag["values"]:
                found.append((*(flag["between"] or (0.0, 1.0)), reason))
    return found


def sample(grid: Grid, line: list[tuple[float, float]], start: float, end: float, raised: list[tuple[float, float, str]]) -> tuple[list[int], list[int], list[str]]:
    """Cells under a line, their heights, and why parts have none. `start` and `end` are the line's place on its source segment."""
    scale = math.cos(math.radians(line[0][1]))
    steps = [math.hypot((b[0] - a[0]) * scale, b[1] - a[1]) for a, b in zip(line, line[1:])]
    total, done = sum(steps), 0.0
    cells: dict[int, int] = {}
    missing: set[str] = set()
    rows, cols = grid.centimetres.shape
    for a, b, length in zip(line, line[1:], steps):
        if length == 0:
            continue
        (x0, y0), (x1, y1) = grid.position(*a), grid.position(*b)
        here = lambda t: start + (end - start) * (done + t * length) / total  # noqa: E731, B023
        stops = {0.0, 1.0}
        for p, q in ((x0, x1), (y0, y1)):
            if p != q:
                stops.update((k - p) / (q - p) for k in range(math.ceil(min(p, q)), math.floor(max(p, q)) + 1))
        for low, high, _ in raised:
            stops.update((edge - here(0)) / (here(1) - here(0)) for edge in (low, high))
        ordered = sorted(t for t in stops if 0 <= t <= 1)
        for t0, t1 in zip(ordered, ordered[1:]):
            if t1 - t0 < 1e-12:
                continue
            t = (t0 + t1) / 2
            reasons = [reason for low, high, reason in raised if low <= here(t) <= high]
            col, row = math.floor(x0 + t * (x1 - x0)), math.floor(y0 + t * (y1 - y0))
            if reasons:
                missing.update(reasons)
            elif not (0 <= row < rows and 0 <= col < cols):
                missing.add("outside")
            elif grid.centimetres[row, col] == grid.no_ground:
                missing.add("water")
            else:
                cells.setdefault(row * cols + col, int(grid.centimetres[row, col]))
        done += length
    return list(cells), list(cells.values()), sorted(missing)


def heights(grid: Grid, arcs: list[dict], segments: dict[str, dict]) -> list[dict]:
    out = []
    for arc in arcs:
        source, piece, direction = arc["key"].rsplit("/", 2)
        segment = segments[source]
        at = [c["at"] for c in segment["connectors"]]
        start, end = at[int(piece)], at[int(piece) + 1]
        line = coordinates(arc["geom"])
        expected = (end - start) * length_m(coordinates(segment["line"]))
        # The piece must be the stretch of the source that its number says, or a bridge would be put in the wrong place.
        if abs(expected - arc["lengthM"]) > 1 + 0.01 * arc["lengthM"]:
            raise SystemExit(f"{arc['key']}: {arc['lengthM']} m long, {expected:.1f} m expected")
        if direction == "r":
            line.reverse()
        cells, centimetres, missing = sample(grid, line, start, end, off_ground(segment))
        if not cells and not missing:
            raise SystemExit(f"{arc['key']}: neither heights nor a reason")
        if direction == "r":
            cells.reverse()
            centimetres.reverse()
        out.append({"key": arc["key"], "junction": arc["junction"], "cells": cells, "cm": centimetres, "missing": missing})
    return out


# --- the store --------------------------------------------------------------


class Store:
    def __init__(self, binary: str, path: Path):
        self.binary, self.path = binary, path

    def call(self, *args: str) -> str:
        done = subprocess.run([self.binary, *args], capture_output=True, text=True, check=False)
        if done.returncode:
            raise SystemExit(f"relate {' '.join(args)[:200]}\n{done.stdout[-2000:]}{done.stderr[-2000:]}")
        return done.stdout

    def query(self, statement: str, *options: str) -> list[dict]:
        text = self.call("query", "--database", str(self.path), "--mode", "jsonl", *options, statement)
        return [json.loads(line) for line in text.splitlines() if line.startswith("{")]

    def counts(self) -> dict[str, dict[str, int]]:
        labels = self.query("MATCH (n) UNWIND labels(n) AS name RETURN name, count(*) AS n ORDER BY name", "--read-only")
        types = self.query("MATCH ()-[r]->() RETURN type(r) AS name, count(*) AS n ORDER BY name", "--read-only")
        totals = self.query("MATCH (n) RETURN count(n) AS nodes", "--read-only")[0] | self.query("MATCH ()-[r]->() RETURN count(r) AS relationships", "--read-only")[0]
        return {"labels": {r["name"]: r["n"] for r in labels}, "relationship_types": {r["name"]: r["n"] for r in types}, **totals}


def tools() -> tuple[str, str]:
    """The Relate CLI, and the commit its extension was built from, once it is sure that it was."""
    binary = os.environ.get("RELATE_BIN", "relate")
    os.environ |= {"RELATE_TELEMETRY": "0", "RELATE_MAX_ROWS": "0", "RELATE_MAX_OUTPUT_BYTES": "0"}
    if "SPATIAL_CONFIG_HOME" in os.environ:
        os.environ["XDG_CONFIG_HOME"] = os.environ["SPATIAL_CONFIG_HOME"]
    version = subprocess.run([binary, "--version"], capture_output=True, text=True, check=True).stdout.splitlines()[0]
    if version != f"Relate v{ENGINE}":
        raise SystemExit(f"{version} found, the app pins {ENGINE}")
    repo = Path(os.environ.get("SPATIAL_REPO") or sys.exit("set SPATIAL_REPO to the spatially-relate checkout the extension was built from"))
    config = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    name = "overture-to-graph"
    installed = config / "relate/extensions" / name / name
    if not installed.exists() or installed.read_bytes() != (repo / "target/release" / name).read_bytes():
        raise SystemExit(f"the installed {name} is not the one built in {repo}")
    git = lambda *args: subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
    if git("status", "--porcelain", "--untracked-files=no"):
        raise SystemExit(f"{repo} has uncommitted changes")
    return binary, git("rev-parse", "HEAD")


def build(place: dict, pack: Path, out: Path, cache: Path, work: Path, pin: bool) -> dict:
    binary, commit = tools()
    directory = cache / extract_id(place)
    hashes = extract(place, directory)
    check_pins(place, hashes, pin)
    grid = Grid(pack)
    if grid.manifest["place"] != {key: place[key] for key in ("id", "name", "box")}:
        raise SystemExit(f"{pack} was built for another box; build it again first")

    store = Store(binary, work / "store")
    run = lambda *args: json.loads(store.call("run", "overture-to-graph", *args, "--json", "-d", str(store.path)))  # noqa: E731
    runs = [
        run("--theme", "transportation", "--segments", str(directory / "segment.parquet"), "--connectors", str(directory / "connector.parquet")),
        run("--theme", "places", str(directory / "place.parquet")),
    ]

    found = {row["key"]: row["name"] for row in store.query("MATCH (p:Place) RETURN p.key AS key, p.name AS name")}
    wanted = {h["key"]: h["name"] for h in place["hospitals"]}
    if found != wanted:
        raise SystemExit(f"hospitals in the release: {found}; in places.json: {wanted}")
    extra = {k for row in store.query("MATCH (p:Place) RETURN keys(p) AS keys") for k in row["keys"]} - set(HOSPITAL_PROPERTIES)
    store.query("MATCH (p:Place) SET p:Hospital" + "".join(f" REMOVE p.`{key}`" for key in sorted(extra)))

    table = duckdb.execute(f"SELECT id, connectors, road_flags, access_restrictions, geometry::VARCHAR AS line FROM read_parquet('{directory / 'segment.parquet'}')")
    names = [d[0] for d in table.description]
    segments = {row[0]: dict(zip(names, row)) for row in table.fetchall()}
    arcs = store.query("""MATCH (a:Junction)-[s:SEGMENT]->()
        RETURN a.key AS junction, s.key AS key, s.geom AS geom, s.lengthM AS lengthM,
               s.roadFlags AS flags ORDER BY key""")
    # The importer makes no arc of a street that may be used only on a condition, such as a private road.
    dropped = [segments[key] for key in segments.keys() - {arc["key"].rsplit("/", 2)[0] for arc in arcs}]
    if not all(segment["access_restrictions"] for segment in dropped):
        raise SystemExit("a street without access restrictions was not imported")

    # The importer cuts a street into directed pieces. Keep the unaffected
    # pieces even if a different part of their source street is being built.
    usable = [arc for arc in arcs if "is_under_construction" not in (arc["flags"] or [])]
    construction = len(arcs) - len(usable)
    isolated = 0
    if construction:
        store.query("MATCH ()-[s:SEGMENT]->() WHERE 'is_under_construction' IN s.roadFlags DELETE s")
        orphan = "MATCH (j:Junction) WHERE NOT (j)-[:SEGMENT]-()"
        isolated = store.query(f"{orphan} RETURN count(j) AS n")[0]["n"]
        if isolated:
            store.query(f"{orphan} DELETE j")
    sampled = heights(grid, usable, segments)
    for first in range(0, len(sampled), 5000):
        rows = work / "rows.json"
        rows.write_text(json.dumps(sampled[first : first + 5000]), "utf-8")
        store.query(
            """UNWIND $rows AS row MATCH (:Junction {key: row.junction})-[s:SEGMENT {key: row.key}]->()
            SET s.sampleCells = CASE WHEN size(row.cells) > 0 THEN row.cells END,
                s.sampleCm = CASE WHEN size(row.cells) > 0 THEN row.cm END,
                s.unsampled = CASE WHEN size(row.missing) > 0 THEN row.missing END""",
            "--fetch-params",
            f"rows={rows}",
        )
    # Run records carry an id and the time, so a bundle that kept them would differ on every build.
    store.query("MATCH (n) WHERE any(l IN labels(n) WHERE l ENDS WITH 'ImportRun') DETACH DELETE n")

    counts = store.counts()
    if counts["relationship_types"].get("SEGMENT", 0) != len(sampled):
        raise SystemExit("the store and the sampled streets differ in size")
    file = work / out.name
    store.call("clone", "--to-snapshot-format", "json", str(store.path), str(file))
    if Store(binary, file).counts() != counts:
        raise SystemExit("the bundle's counts differ from the store's")
    data = file.read_bytes()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)

    none = [row for row in sampled if not row["cells"]]
    reasons: dict[str, int] = {}
    for row in none:
        reasons[", ".join(row["missing"])] = reasons.get(", ".join(row["missing"]), 0) + 1
    report = {
        "bundle": out.name,
        "bytes": len(data),
        "gzip_bytes": len(gzip.compress(data, 9, mtime=0)),
        "sha256": hashlib.sha256(data).hexdigest(),
        "nodes": counts["nodes"],
        "relationships": counts["relationships"],
        "snapshot_format": "json",
        "engine": ENGINE,
        "labels": counts["labels"],
        "relationship_types": counts["relationship_types"],
        "build": {
            "name": f"coast-{place['id']}",
            "builder": "pipeline/build_coast_bundle.py",
            "built": RETRIEVED,
            "place": {key: place[key] for key in ("id", "name", "box")},
            "licence": "ODbL-1.0 AND CDLA-Permissive-2.0 AND CC-BY-4.0",
            "licence_note": "The streets are a database derived from OpenStreetMap, under ODbL 1.0: share-alike. The hospitals are under CDLA Permissive 2.0 and the heights under CC BY 4.0.",
            "attribution": "© OpenStreetMap contributors, Overture Maps Foundation. Heights: DeltaDTM, see the pack's manifest.",
            "sources": [
                {
                    "name": "Overture Maps, transportation theme",
                    "url": f"s3://overturemaps-us-west-2/release/{RELEASE}/theme=transportation/",
                    "version": RELEASE,
                    "licence": "ODbL-1.0",
                    "licence_url": "https://opendatacommons.org/licenses/odbl/1-0/",
                    "attribution": "© OpenStreetMap contributors. Available under the Open Database License. Some speed and access attributes from TomTom, by way of Overture Maps Foundation, overturemaps.org.",
                    "row_sha256": {"segment": hashes["segment"], "connector": hashes["connector"]},
                    "selection": {"classes": STREETS, "connectors": "ends of a segment, and those shared with another kept street"},
                    "retrieved": RETRIEVED,
                },
                {
                    "name": "Overture Maps, places theme",
                    "url": f"s3://overturemaps-us-west-2/release/{RELEASE}/theme=places/",
                    "version": RELEASE,
                    "licence": "CDLA-Permissive-2.0",
                    "licence_url": "https://cdla.dev/permissive-2-0/",
                    "attribution": "Overture Maps Foundation, overturemaps.org. Data from Meta.",
                    "row_sha256": {"place": hashes["place"]},
                    "selection": "the hospitals named in pipeline/places.json",
                    "retrieved": RETRIEVED,
                },
                {
                    "name": f"The pack {grid.manifest['name']}: DeltaDTM v1.1.1",
                    "url": grid.manifest["sources"][0]["url"],
                    "version": grid.manifest["sources"][0]["version"],
                    "doi": grid.manifest["sources"][0]["doi"],
                    "licence": "CC-BY-4.0",
                    "licence_url": "https://creativecommons.org/licenses/by/4.0/",
                    "attribution": grid.manifest["sources"][0]["attribution"],
                    "sha256": next(f["sha256"] for f in grid.manifest["files"] if f["file"] == "grid.zarr/elevation/c/0/0"),
                },
            ],
            "tools": {"relate": ENGINE, "spatially-relate": {"commit": commit, **{r["tool"]: r["toolVersion"] for r in runs}}, "duckdb": duckdb.__version__},
            "runs": [{key: r[key] for key in ("tool", "status", "nodesCreated", "relationshipsCreated", "skipped", "warnings")} for r in runs],
            "streets": {
                "in_extract": len(segments),
                "restricted_and_not_imported": len(dropped),
                "directed_pieces_under_construction_removed": construction,
                "isolated_junctions_removed": isolated,
                "note": "The importer leaves out streets whose access depends on a condition, here private roads. They have no arcs and so no heights.",
            },
            "heights": {
                "properties": {
                    "sampleCells": "row * nlon + column of the pack's grid, in order of travel",
                    "sampleCm": "ground height of each cell, centimetres above EGM2008, as in the pack",
                    "unsampled": "why part or all of the street has no height: bridge, tunnel, water, outside",
                },
                "segments": len(sampled),
                "with_heights": len(sampled) - len(none),
                "without_heights_by_reason": dict(sorted(reasons.items())),
            },
            "placeholder": False,
        },
    }
    out.with_suffix(".json").write_text(json.dumps(report, indent="\t", ensure_ascii=False) + "\n", "utf-8")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Build app/static/bundles/coast-<place>.rl.")
    parser.add_argument("place", help="id of an entry in pipeline/places.json")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--cache", type=Path, help="keep the extract here")
    parser.add_argument("--pin", action="store_true", help="add the hashes of an extract that has none yet")
    args = parser.parse_args()
    place = next((p for p in json.loads((HERE / "places.json").read_text("utf-8"))["places"] if p["id"] == args.place), None)
    if place is None:
        sys.exit(f"{args.place} is not in pipeline/places.json")
    name = f"coast-{place['id']}"
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        cache = (args.cache or work / "cache").resolve()
        report = build(place, HERE.parent / "packs" / name, args.out or APP / f"static/bundles/{name}.rl", cache, work, args.pin)
    print(json.dumps({key: report[key] for key in ("bundle", "bytes", "gzip_bytes", "sha256", "nodes", "relationships")} | {"heights": report["build"]["heights"]["without_heights_by_reason"]}))


if __name__ == "__main__":
    main()
